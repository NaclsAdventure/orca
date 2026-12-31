import type { WorkflowConfig } from '#shared/workflow-config/workflow-config-contract'
import { readWorkflowConfig } from '../workflow-config/workflow-config-store'

const MAX_DEDUPE_ENTRIES = 256
const NEEDS_YOU_COOLDOWN_MS = 30_000
const WORKER_DONE_COOLDOWN_MS = 60_000
const WORKER_ALERT_COOLDOWN_MS = 60_000

export type WorkflowNotificationClickTarget =
  | { kind: 'bot-item'; botId: string; homeWorkspaceKey: string; itemUid: string }
  | { kind: 'bot-chat'; botId: string; homeWorkspaceKey: string; sessionId: string }
  | { kind: 'dispatch-session'; dispatchId: string; sessionId?: string }
  | { kind: 'workflow-board' }

export type ResolvedWorkflowClickAction =
  | { kind: 'bot-item'; botId: string; homeWorkspaceKey: string; itemUid: string }
  | { kind: 'bot-chat'; botId: string; homeWorkspaceKey: string; sessionId: string }
  | { kind: 'workflow-board' }

export type WorkflowClickLookup = {
  findLinkedBotItem: (
    dispatchId: string
  ) => Promise<{ botId: string; homeWorkspaceKey: string; itemUid: string } | null>
  findBotForSession: (sessionId: string) => { botId: string; homeWorkspaceKey: string } | null
}

export type WorkflowNotificationPayload = {
  kind: 'needs_you' | 'worker_done' | 'worker_failed' | 'worker_alert'
  title: string
  body: string
  dedupeKey: string
  target: WorkflowNotificationClickTarget
}

export type WorkflowNotificationSink = (
  payload: WorkflowNotificationPayload
) => void | Promise<void>

export type WorkflowNotifierDeps = {
  readConfig?: () => Promise<WorkflowConfig>
  now?: () => number
  sink?: WorkflowNotificationSink | null
}

let activeSink: WorkflowNotificationSink | null = null
const recentByDedupeKey = new Map<string, number>()

export function registerWorkflowNotificationSink(sink: WorkflowNotificationSink | null): void {
  activeSink = sink
}

export function resetWorkflowNotificationDedupeForTests(): void {
  recentByDedupeKey.clear()
}

export function buildDispatchSessionClickTarget(
  dispatchId: string,
  sessionId?: string | null
): WorkflowNotificationClickTarget {
  return {
    kind: 'dispatch-session',
    dispatchId,
    ...(sessionId ? { sessionId } : {})
  }
}

/** Resolve a notification click target to a concrete Bot Item, Bot Chat, or fallback Workflow Board view. */
export async function resolveWorkflowClickAction(
  target: WorkflowNotificationClickTarget,
  lookup: WorkflowClickLookup
): Promise<ResolvedWorkflowClickAction> {
  if (
    target.kind === 'bot-item' ||
    target.kind === 'bot-chat' ||
    target.kind === 'workflow-board'
  ) {
    return target
  }
  const linked = await lookup.findLinkedBotItem(target.dispatchId).catch(() => null)
  if (linked) {
    return { kind: 'bot-item', ...linked }
  }
  if (target.sessionId) {
    const bot = lookup.findBotForSession(target.sessionId)
    if (bot) {
      return { kind: 'bot-chat', ...bot, sessionId: target.sessionId }
    }
  }
  return { kind: 'workflow-board' }
}

function clipText(raw: string | null | undefined, maxChars: number): string {
  const clean = (raw ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) {
    return clean
  }
  return `${clean.slice(0, maxChars - 1)}…`
}

function reserveDedupeSlot(dedupeKey: string, cooldownMs: number, now: number): boolean {
  const lastAt = recentByDedupeKey.get(dedupeKey)
  if (lastAt !== undefined && now - lastAt < cooldownMs) {
    return false
  }
  recentByDedupeKey.delete(dedupeKey)
  recentByDedupeKey.set(dedupeKey, now)
  if (recentByDedupeKey.size > MAX_DEDUPE_ENTRIES) {
    const oldest = recentByDedupeKey.keys().next().value
    if (oldest !== undefined) {
      recentByDedupeKey.delete(oldest)
    }
  }
  return true
}

function notificationEnabledForKind(
  config: WorkflowConfig,
  kind: WorkflowNotificationPayload['kind']
): boolean {
  if (!config.notifications.enabled) {
    return false
  }
  switch (kind) {
    case 'needs_you':
      return config.notifications.onNeedsYou
    case 'worker_done':
      return config.notifications.onWorkerDone
    case 'worker_failed':
    case 'worker_alert':
      return config.notifications.onWorkerFailed
  }
}

async function emitWorkflowNotification(
  payload: WorkflowNotificationPayload,
  cooldownMs: number,
  deps: WorkflowNotifierDeps = {}
): Promise<boolean> {
  const sink = deps.sink !== undefined ? deps.sink : activeSink
  if (!sink) {
    return false
  }
  const config = deps.readConfig ? await deps.readConfig() : (await readWorkflowConfig()).config
  if (!notificationEnabledForKind(config, payload.kind)) {
    return false
  }
  const now = deps.now ? deps.now() : Date.now()
  if (!reserveDedupeSlot(payload.dedupeKey, cooldownMs, now)) {
    return false
  }
  await sink(payload)
  return true
}

export function notifyWorkflowNeedsYou(
  input: {
    botId: string
    botName: string
    homeWorkspaceKey: string
    itemUid: string
    itemNumber: number
    itemTitle: string
    questionSummary?: string | null
    eventKey?: string
  },
  deps?: WorkflowNotifierDeps
): Promise<boolean> {
  const title = `${input.botName} needs you (#${input.itemNumber})`
  const body =
    clipText(input.questionSummary, 140) ||
    clipText(input.itemTitle, 140) ||
    `Item #${input.itemNumber} is waiting for your decision.`
  return emitWorkflowNotification(
    {
      kind: 'needs_you',
      title,
      body,
      dedupeKey: `needs_you:${input.botId}:${input.itemUid}:${input.eventKey ?? ''}`,
      target: {
        kind: 'bot-item',
        botId: input.botId,
        homeWorkspaceKey: input.homeWorkspaceKey,
        itemUid: input.itemUid
      }
    },
    NEEDS_YOU_COOLDOWN_MS,
    deps
  )
}

export function notifyWorkflowWorkerDone(
  input: {
    dispatchId: string
    taskId: string
    title: string
    outcome: 'succeeded' | 'failed'
    eventId?: string
    summary?: string | null
    target?: WorkflowNotificationClickTarget
  },
  deps?: WorkflowNotifierDeps
): Promise<boolean> {
  const kind = input.outcome === 'succeeded' ? 'worker_done' : 'worker_failed'
  const verb = input.outcome === 'succeeded' ? 'completed' : 'failed'
  const title = `Worker ${verb}: ${clipText(input.title || input.taskId, 80)}`
  const body = clipText(input.summary, 160) || `Task ${input.taskId} ${verb}.`
  return emitWorkflowNotification(
    {
      kind,
      title,
      body,
      dedupeKey: `worker_done:${input.dispatchId}:${input.outcome}:${input.eventId ?? ''}`,
      target: input.target ?? { kind: 'dispatch-session', dispatchId: input.dispatchId }
    },
    WORKER_DONE_COOLDOWN_MS,
    deps
  )
}

export function notifyWorkflowWorkerAlert(
  input: {
    dispatchId: string
    alertKind: string
    subject: string
    eventId?: string
    summary?: string | null
    target?: WorkflowNotificationClickTarget
  },
  deps?: WorkflowNotifierDeps
): Promise<boolean> {
  const title = `Worker alert: ${clipText(input.subject, 80)}`
  const body = clipText(input.summary, 160) || input.subject
  return emitWorkflowNotification(
    {
      kind: 'worker_alert',
      title,
      body,
      dedupeKey: `worker_alert:${input.dispatchId}:${input.alertKind}:${input.eventId ?? ''}`,
      target: input.target ?? { kind: 'dispatch-session', dispatchId: input.dispatchId }
    },
    WORKER_ALERT_COOLDOWN_MS,
    deps
  )
}
