import { isBotItemSnoozed, type BotItemStatus } from '#shared/bots/items/bot-items'
import {
  PLUGIN_WORKFLOW_GIST_MAX,
  PLUGIN_WORKFLOW_ID_MAX,
  PLUGIN_WORKFLOW_ITEM_LINKS_LIMIT,
  PLUGIN_WORKFLOW_ITEMS_LIMIT,
  PLUGIN_WORKFLOW_LABEL_MAX,
  PLUGIN_WORKFLOW_PATTERN_MAX,
  PLUGIN_WORKFLOW_SNAPSHOT_VERSION,
  PLUGIN_WORKFLOW_STAGE_KEYWORDS_LIMIT,
  PLUGIN_WORKFLOW_STAGES_LIMIT,
  PLUGIN_WORKFLOW_TICKET_PATTERNS_LIMIT,
  PLUGIN_WORKFLOW_TITLE_MAX,
  PLUGIN_WORKFLOW_UNAVAILABLE_SOURCES_LIMIT,
  PLUGIN_WORKFLOW_WORKERS_LIMIT,
  type PluginWorkflowItemLink,
  type PluginWorkflowSnapshot,
  type PluginWorkflowSnapshotItem,
  type PluginWorkflowSnapshotWorker,
  type PluginWorkflowStageSummary,
  type PluginWorkflowSummary,
  type PluginWorkflowUnavailableSource
} from '#shared/plugins/workers/plugin-host-api-workflow-methods'
import {
  DEFAULT_WORKFLOW_CONFIG,
  resolveEffectiveWorkflow,
  type WorkflowConfig,
  type WorkflowConfigReadResult
} from '#shared/workflow-config/workflow-config-contract'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { readWorkflowConfig } from '../../../workflow-config/workflow-config-store'

const OPEN_ITEM_STATUSES: readonly BotItemStatus[] = ['needs_you', 'working', 'waiting', 'planned']
const ITEM_PAGE_SIZE = 100
const MAX_ITEM_PAGES_PER_BOT = 5
const LIVE_WORKER_STATES = new Set(['working', 'unverifiable'])

type OpenStatus = PluginWorkflowSnapshotItem['status']

export type WorkflowSnapshotBotRecord = {
  id: string
  name: string
  chatSessionId?: string | null
}

export type WorkflowSnapshotItemRecord = {
  uid: string
  number: number
  status: BotItemStatus
  lastActivityAt: number
  snoozedUntil: number | null
}

export type WorkflowSnapshotItemLinkView = {
  kind: PluginWorkflowItemLink['kind']
  ref: string
  latest?: string | null
  settledAt?: number | null
}

export type WorkflowSnapshotItemView = {
  uid: string
  number: number
  title: string
  status: BotItemStatus
  chat?: { id: string; title: string | null } | null
  question?: { gist?: string | null; decisions?: readonly { question: string }[] } | null
  wait?: { text: string } | null
  links: readonly WorkflowSnapshotItemLinkView[]
  lastActivityAt: number
  snoozedUntil: number | null
}

export type WorkflowSnapshotWorkerRecord = {
  dispatchId: string
  taskId?: string | null
  botId?: string | null
  title: string
  state?: string | null
  agent?: string | null
  model?: string | null
  workspace?: string | null
  startedAt?: number | null
  settledAt?: number | null
  progressNote?: string | null
}

export type WorkflowSnapshotSource<
  TRecord extends WorkflowSnapshotItemRecord = WorkflowSnapshotItemRecord
> = {
  readConfig(): Promise<Pick<WorkflowConfigReadResult, 'config' | 'error'>>
  listBots(): readonly WorkflowSnapshotBotRecord[]
  listBotItemRecords(query: {
    botId: string
    statuses: readonly BotItemStatus[]
    limit: number
    activeAtMost: number
    cursor?: { at: number; number: number }
  }): Promise<{ items: readonly TRecord[] }>
  hydrateItemViews(records: readonly TRecord[]): Promise<readonly WorkflowSnapshotItemView[]>
  listBotWorkers(botId: string): Promise<readonly WorkflowSnapshotWorkerRecord[]>
}

export type ProjectWorkflowSnapshotOptions = {
  now?: number
  itemLimit?: number
  workerLimit?: number
  pageSize?: number
  maxPagesPerBot?: number
}

function isOpenStatus(status: BotItemStatus): status is OpenStatus {
  return (
    status === 'needs_you' || status === 'working' || status === 'waiting' || status === 'planned'
  )
}

function normalizeWorkerState(
  raw: string | null | undefined
): PluginWorkflowSnapshotWorker['state'] {
  if (!raw) {
    return 'unknown'
  }
  switch (raw) {
    case 'working':
    case 'completed':
    case 'failed':
    case 'stopped':
    case 'unverifiable':
      return raw
    default:
      return 'unknown'
  }
}

class TruncationTracker {
  truncated = false

  text(raw: string, max: number): string {
    if (raw.length <= max) {
      return raw
    }
    this.truncated = true
    return raw.slice(0, max)
  }

  nullableText(raw: string | null | undefined, max: number): string | null {
    if (raw === null || raw === undefined) {
      return null
    }
    const trimmed = raw.trim()
    if (!trimmed) {
      return null
    }
    return this.text(trimmed, max)
  }

  slice<T>(items: readonly T[], max: number): T[] {
    if (items.length <= max) {
      return [...items]
    }
    this.truncated = true
    return items.slice(0, max)
  }
}

function projectWorkflowSummary(
  config: WorkflowConfig,
  tracker: TruncationTracker
): PluginWorkflowSummary {
  const effective = resolveEffectiveWorkflow(config)
  const isCustom = effective === config.workflow
  const stages: PluginWorkflowStageSummary[] = tracker
    .slice(effective.stages, PLUGIN_WORKFLOW_STAGES_LIMIT)
    .map((stage) => ({
      id: tracker.text(stage.id, PLUGIN_WORKFLOW_LABEL_MAX),
      label: tracker.text(stage.label, PLUGIN_WORKFLOW_LABEL_MAX),
      description: tracker.nullableText(stage.description, PLUGIN_WORKFLOW_GIST_MAX),
      modelRole: stage.modelRole ?? 'default',
      requiresHumanGate: Boolean(stage.requiresHumanGate),
      checklistCount: stage.checklist?.length ?? 0,
      matchKeywords: tracker
        .slice(stage.matchKeywords ?? [], PLUGIN_WORKFLOW_STAGE_KEYWORDS_LIMIT)
        .map((keyword) => tracker.text(keyword, PLUGIN_WORKFLOW_LABEL_MAX))
    }))
  const ticketPatterns = tracker
    .slice(config.ticketPatterns ?? [], PLUGIN_WORKFLOW_TICKET_PATTERNS_LIMIT)
    .map((pattern) => tracker.text(pattern, PLUGIN_WORKFLOW_PATTERN_MAX))

  return {
    name: tracker.text(effective.name, PLUGIN_WORKFLOW_LABEL_MAX),
    isCustom,
    stages,
    ticketPatterns
  }
}

function itemActivityAt(
  row: Pick<WorkflowSnapshotItemRecord, 'lastActivityAt' | 'snoozedUntil'>
): number {
  return row.snoozedUntil !== null && row.snoozedUntil > row.lastActivityAt
    ? row.snoozedUntil
    : row.lastActivityAt
}

async function collectUnsnoozedBotItemRecords<TRecord extends WorkflowSnapshotItemRecord>(
  source: WorkflowSnapshotSource<TRecord>,
  botId: string,
  now: number,
  pageSize: number,
  maxPages: number,
  tracker: TruncationTracker
): Promise<TRecord[]> {
  const unsnoozed: TRecord[] = []
  let cursor: { at: number; number: number } | undefined
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const isLastPage = pageIndex === maxPages - 1
    // Probe 1 extra row on the final page to detect true overflow without false positives on exact multiples.
    const requestLimit = isLastPage ? pageSize + 1 : pageSize
    const page = await source.listBotItemRecords({
      botId,
      statuses: OPEN_ITEM_STATUSES,
      limit: requestLimit,
      activeAtMost: now,
      ...(cursor ? { cursor } : {})
    })
    const rows = page.items
    const keptRows = isLastPage && rows.length > pageSize ? rows.slice(0, pageSize) : rows
    for (const row of keptRows) {
      if (!isBotItemSnoozed(row, now)) {
        unsnoozed.push(row)
      }
    }
    if (isLastPage) {
      if (
        rows.length > pageSize &&
        rows.slice(pageSize).some((row) => !isBotItemSnoozed(row, now))
      ) {
        tracker.truncated = true
      }
      return unsnoozed
    }
    if (rows.length < pageSize) {
      return unsnoozed
    }
    const last = keptRows.at(-1)
    if (!last) {
      return unsnoozed
    }
    cursor = { at: itemActivityAt(last), number: last.number }
  }
  return unsnoozed
}

function itemUrgencyRank(status: OpenStatus): number {
  switch (status) {
    case 'needs_you':
      return 0
    case 'working':
      return 1
    case 'waiting':
      return 2
    case 'planned':
      return 3
  }
}

function projectItemView(
  bot: WorkflowSnapshotBotRecord,
  view: WorkflowSnapshotItemView,
  status: OpenStatus,
  tracker: TruncationTracker
): PluginWorkflowSnapshotItem {
  const rawGist =
    view.question?.decisions?.[0]?.question ?? view.question?.gist ?? view.wait?.text ?? null
  const links: PluginWorkflowItemLink[] = tracker
    .slice(view.links, PLUGIN_WORKFLOW_ITEM_LINKS_LIMIT)
    .filter((link) => link.ref.trim().length > 0)
    .map((link) => ({
      kind: link.kind,
      ref: tracker.text(link.ref.trim(), PLUGIN_WORKFLOW_ID_MAX),
      ...(link.kind === 'dispatch'
        ? { latest: tracker.nullableText(link.latest, PLUGIN_WORKFLOW_ID_MAX) }
        : {})
    }))
  return {
    uid: tracker.text(view.uid, PLUGIN_WORKFLOW_ID_MAX),
    number: Math.max(0, Math.trunc(view.number)),
    title: tracker.text(view.title, PLUGIN_WORKFLOW_TITLE_MAX),
    status,
    botId: tracker.text(bot.id, PLUGIN_WORKFLOW_ID_MAX),
    botName: tracker.text(bot.name, PLUGIN_WORKFLOW_LABEL_MAX),
    chatId: tracker.text(view.chat?.id ?? bot.chatSessionId ?? '', PLUGIN_WORKFLOW_ID_MAX),
    chatTitle: tracker.nullableText(view.chat?.title, PLUGIN_WORKFLOW_TITLE_MAX),
    questionGist: tracker.nullableText(rawGist, PLUGIN_WORKFLOW_GIST_MAX),
    updatedAt: Number.isFinite(view.lastActivityAt) ? view.lastActivityAt : 0,
    links
  }
}

function projectWorkers(
  workersByDispatch: ReadonlyMap<
    string,
    { worker: WorkflowSnapshotWorkerRecord; botId: string | null }
  >,
  itemByBotAndDispatch: ReadonlyMap<string, { number: number; settledAt: number | null }>,
  itemByDispatch: ReadonlyMap<string, { number: number; settledAt: number | null }>,
  workerLimit: number,
  tracker: TruncationTracker
): PluginWorkflowSnapshotWorker[] {
  const allWorkers: PluginWorkflowSnapshotWorker[] = [...workersByDispatch.values()].map(
    ({ worker, botId }) => {
      const state = normalizeWorkerState(worker.state)
      const resolvedBotId = tracker.nullableText(worker.botId ?? botId, PLUGIN_WORKFLOW_ID_MAX)
      const linked =
        (resolvedBotId
          ? itemByBotAndDispatch.get(`${resolvedBotId}:${worker.dispatchId}`)
          : undefined) ?? itemByDispatch.get(worker.dispatchId)
      const startedAt =
        worker.startedAt !== null &&
        worker.startedAt !== undefined &&
        Number.isFinite(worker.startedAt)
          ? worker.startedAt
          : null
      const rawSettled = worker.settledAt ?? linked?.settledAt ?? null
      const settledAt = rawSettled !== null && Number.isFinite(rawSettled) ? rawSettled : null
      return {
        dispatchId: tracker.text(worker.dispatchId, PLUGIN_WORKFLOW_ID_MAX),
        taskId: tracker.nullableText(worker.taskId, PLUGIN_WORKFLOW_ID_MAX),
        botId: resolvedBotId,
        title: tracker.text(worker.title, PLUGIN_WORKFLOW_TITLE_MAX),
        state,
        agent: tracker.nullableText(worker.agent, PLUGIN_WORKFLOW_LABEL_MAX),
        model: tracker.nullableText(worker.model, PLUGIN_WORKFLOW_LABEL_MAX),
        workspace: tracker.nullableText(worker.workspace, PLUGIN_WORKFLOW_TITLE_MAX),
        linkedItemNumber: linked ? Math.max(0, Math.trunc(linked.number)) : null,
        startedAt,
        settledAt,
        progressNote: tracker.nullableText(worker.progressNote, PLUGIN_WORKFLOW_GIST_MAX)
      }
    }
  )
  allWorkers.sort((a, b) => {
    const aLive = LIVE_WORKER_STATES.has(a.state)
    const bLive = LIVE_WORKER_STATES.has(b.state)
    if (aLive !== bLive) {
      return aLive ? -1 : 1
    }
    return (b.startedAt ?? 0) - (a.startedAt ?? 0) || a.dispatchId.localeCompare(b.dispatchId)
  })
  return tracker.slice(allWorkers, workerLimit)
}

/** Build a strictly bounded, read-only workflow snapshot projection for panel plugins (`workflow:read`). */
export async function projectPluginWorkflowSnapshot<
  TRecord extends WorkflowSnapshotItemRecord = WorkflowSnapshotItemRecord
>(
  source: WorkflowSnapshotSource<TRecord>,
  options: ProjectWorkflowSnapshotOptions = {}
): Promise<PluginWorkflowSnapshot> {
  const now = options.now ?? Date.now()
  const itemLimit = Math.min(
    options.itemLimit ?? PLUGIN_WORKFLOW_ITEMS_LIMIT,
    PLUGIN_WORKFLOW_ITEMS_LIMIT
  )
  const workerLimit = Math.min(
    options.workerLimit ?? PLUGIN_WORKFLOW_WORKERS_LIMIT,
    PLUGIN_WORKFLOW_WORKERS_LIMIT
  )
  const pageSize = Math.max(1, options.pageSize ?? ITEM_PAGE_SIZE)
  const maxPages = Math.max(1, options.maxPagesPerBot ?? MAX_ITEM_PAGES_PER_BOT)

  const tracker = new TruncationTracker()
  const unavailableSources: PluginWorkflowUnavailableSource[] = []
  const recordUnavailable = (
    src: PluginWorkflowUnavailableSource['source'],
    targetId: string | null,
    reason: string
  ): void => {
    if (unavailableSources.length >= PLUGIN_WORKFLOW_UNAVAILABLE_SOURCES_LIMIT) {
      tracker.truncated = true
      return
    }
    unavailableSources.push({
      source: src,
      targetId: targetId ? tracker.text(targetId, PLUGIN_WORKFLOW_ID_MAX) : null,
      reason: tracker.text(reason, PLUGIN_WORKFLOW_LABEL_MAX)
    })
  }

  let config: WorkflowConfig = DEFAULT_WORKFLOW_CONFIG
  try {
    const configResult = await source.readConfig()
    config = configResult.config
    if (configResult.error) {
      recordUnavailable('workflow-config', null, 'invalid_config')
    }
  } catch {
    recordUnavailable('workflow-config', null, 'read_failed')
  }

  const workflowSummary = projectWorkflowSummary(config, tracker)
  const projectedItems: PluginWorkflowSnapshotItem[] = []
  const itemByBotAndDispatch = new Map<string, { number: number; settledAt: number | null }>()
  const itemByDispatch = new Map<string, { number: number; settledAt: number | null }>()
  const workersByDispatch = new Map<
    string,
    { worker: WorkflowSnapshotWorkerRecord; botId: string | null }
  >()

  let bots: readonly WorkflowSnapshotBotRecord[] = []
  try {
    bots = source.listBots()
  } catch {
    recordUnavailable('bot-records', null, 'read_failed')
  }

  await Promise.all(
    bots.map(async (bot) => {
      const readItems = async (): Promise<void> => {
        try {
          const unsnoozed = await collectUnsnoozedBotItemRecords(
            source,
            bot.id,
            now,
            pageSize,
            maxPages,
            tracker
          )
          if (unsnoozed.length === 0) {
            return
          }
          const views = await source.hydrateItemViews(unsnoozed)
          for (const view of views) {
            if (isBotItemSnoozed(view, now) || !isOpenStatus(view.status)) {
              continue
            }
            for (const link of view.links) {
              if (link.kind === 'dispatch') {
                const info = { number: view.number, settledAt: link.settledAt ?? null }
                itemByBotAndDispatch.set(`${bot.id}:${link.ref}`, info)
                itemByDispatch.set(link.ref, info)
                if (link.latest) {
                  itemByBotAndDispatch.set(`${bot.id}:${link.latest}`, info)
                  itemByDispatch.set(link.latest, info)
                }
              }
            }
            projectedItems.push(projectItemView(bot, view, view.status, tracker))
          }
        } catch {
          recordUnavailable('bot-items', bot.id, 'read_failed')
        }
      }

      const readWorkers = async (): Promise<void> => {
        try {
          const workers = await source.listBotWorkers(bot.id)
          for (const worker of workers) {
            if (worker.dispatchId.trim()) {
              workersByDispatch.set(worker.dispatchId, { worker, botId: bot.id })
            }
          }
        } catch {
          recordUnavailable('bot-workers', bot.id, 'read_failed')
        }
      }

      await Promise.all([readItems(), readWorkers()])
    })
  )

  projectedItems.sort((a, b) => {
    const rankDiff = itemUrgencyRank(a.status) - itemUrgencyRank(b.status)
    if (rankDiff !== 0) {
      return rankDiff
    }
    return a.status === 'needs_you'
      ? a.updatedAt - b.updatedAt || a.number - b.number
      : b.updatedAt - a.updatedAt || a.number - b.number
  })

  const items = tracker.slice(projectedItems, itemLimit)
  const workers = projectWorkers(
    workersByDispatch,
    itemByBotAndDispatch,
    itemByDispatch,
    workerLimit,
    tracker
  )
  const partial = unavailableSources.length > 0

  return {
    version: PLUGIN_WORKFLOW_SNAPSHOT_VERSION,
    generatedAt: now,
    scope: 'local-host',
    workflowSummary,
    items,
    workers,
    partial,
    truncated: tracker.truncated,
    ...(partial ? { unavailableSources } : {})
  }
}

export type RuntimeWorkflowSource = Pick<OrcaRuntimeService['parts'], 'bots'>

/** Adapter from Orca's live runtime `bots` part to `projectPluginWorkflowSnapshot`. */
export function projectPluginWorkflowSnapshotFromRuntime(
  parts: RuntimeWorkflowSource,
  options?: ProjectWorkflowSnapshotOptions
): Promise<PluginWorkflowSnapshot> {
  const openStore = () => parts.bots.botItems.openedStore() ?? parts.bots.botItems.store(false)
  return projectPluginWorkflowSnapshot(
    {
      readConfig: () => readWorkflowConfig(),
      listBots: () => parts.bots.records.list(),
      listBotItemRecords: async (query) =>
        openStore().list({
          botId: query.botId,
          statuses: [...query.statuses],
          limit: query.limit,
          activeAtMost: query.activeAtMost,
          ...(query.cursor ? { cursor: query.cursor } : {}),
          skipCounts: true
        }),
      hydrateItemViews: (records) => parts.bots.botItems.views([...records]),
      listBotWorkers: (botId) => parts.bots.botWork.list(botId)
    },
    options
  )
}
