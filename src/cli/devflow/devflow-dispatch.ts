import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  botItemLinksOnePerChain,
  isLiveBotItemWorker,
  type BotItemStatus,
  type BotItemWorkerState
} from '#shared/bots/items/bot-items'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type {
  OrchestrationSendResult,
  OrchestrationUnsentResult
} from '#shared/orchestration/mailbox/orchestration-send-result'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots, findBot } from '../bots/bot-client'
import type { HandlerContext } from '../dispatch/dispatch'
import {
  resolveCoordinatorTerminalHandle,
  resolveOrchestrationTerminalHandle
} from '../orchestration/identity/terminal-identity'
import { isDevCliInvocation } from '../orchestration/recovery/runtime-compatibility'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export type DevflowDispatchMode = 'auto' | 'continue' | 'new'

export type DevflowDispatchWorker = {
  dispatchId: string
  initialDispatchId: string
  state: BotItemWorkerState
  live: boolean
  idle: boolean
  title: string | null
  agent: string | null
  host: string | null
  startedAt: number | null
  settledAt: number | null
  report: { subject: string; body: string | null } | null
  pr: { number: number; url: string; state: string } | null
}

export type DevflowInspectResult = {
  ok: true
  item: {
    number: number
    uid: string
    title: string
    status: BotItemStatus
    ownerBotId: string
    ownerBotName: string | null
  }
  workers: DevflowDispatchWorker[]
  liveWorkers: DevflowDispatchWorker[]
  finishedWorkers: DevflowDispatchWorker[]
  counts: {
    total: number
    live: number
    finished: number
  }
}

export type DevflowEnsureInput = {
  item: string
  requestId: string
  mode: DevflowDispatchMode
  body: string
  subject?: string
  worktree?: string
  repo?: string
  agent?: string
  model?: string
  effort?: string
}

export type DevflowEnsureResult = {
  ok: true
  action: 'continued' | 'started'
  mode: DevflowDispatchMode
  requestId: string
  replayed: boolean
  item: number
  dispatchId: string
  taskId?: string | null
  previousDispatchId?: string | null
  messageId?: string | null
  state?: string | null
}

type CachedReceiptRecord = {
  requestId: string
  inputHash: string
  createdAt: string
  receipt: DevflowEnsureResult
}

export function parseDispatchMode(raw: string | undefined): DevflowDispatchMode {
  if (raw === undefined || raw === 'auto') {
    return 'auto'
  }
  if (raw === 'continue' || raw === 'new') {
    return raw
  }
  throw new RuntimeClientError('invalid_argument', '--mode must be one of: auto, continue, new')
}

export function defaultDispatchCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.ORCA_DEVFLOW_CACHE_DIR?.trim()
  if (override) {
    return override
  }
  return join(homedir(), '.orca', 'cache', 'devflow-dispatch')
}

export function hashEnsureInput(input: DevflowEnsureInput): string {
  const canonical = JSON.stringify({
    item: input.item.trim(),
    mode: input.mode,
    body: input.body,
    subject: input.subject ?? null,
    worktree: input.worktree ?? null,
    repo: input.repo ?? null,
    agent: input.agent ?? null,
    model: input.model ?? null,
    effort: input.effort ?? null
  })
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

function receiptPath(cacheDir: string, requestId: string): string {
  const digest = createHash('sha256').update(requestId, 'utf8').digest('hex').slice(0, 32)
  return join(cacheDir, `${digest}.json`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isDevflowEnsureReceipt(value: unknown): value is DevflowEnsureResult {
  return (
    isRecord(value) &&
    value.ok === true &&
    (value.action === 'continued' || value.action === 'started') &&
    (value.mode === 'auto' || value.mode === 'continue' || value.mode === 'new') &&
    typeof value.requestId === 'string' &&
    typeof value.replayed === 'boolean' &&
    typeof value.item === 'number' &&
    typeof value.dispatchId === 'string'
  )
}

function readCachedReceipt(cacheDir: string, requestId: string): CachedReceiptRecord | null {
  const file = receiptPath(cacheDir, requestId)
  if (!existsSync(file)) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (
      isRecord(parsed) &&
      parsed.requestId === requestId &&
      typeof parsed.inputHash === 'string' &&
      typeof parsed.createdAt === 'string' &&
      isDevflowEnsureReceipt(parsed.receipt)
    ) {
      return {
        requestId: parsed.requestId,
        inputHash: parsed.inputHash,
        createdAt: parsed.createdAt,
        receipt: parsed.receipt
      }
    }
  } catch {
    // Ignore corrupted cache files rather than blocking dispatch.
  }
  return null
}

function writeCachedReceipt(cacheDir: string, record: CachedReceiptRecord): void {
  mkdirSync(cacheDir, { recursive: true })
  const target = receiptPath(cacheDir, record.requestId)
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temp, `${JSON.stringify(record)}\n`, 'utf8')
  renameSync(temp, target)
}

export async function inspectItemDispatches(
  client: RuntimeClient,
  options: { item: string; bot?: string }
): Promise<DevflowInspectResult> {
  const shown = await callBots(client, 'bots.items.show', {
    ...callerChat(),
    item: options.item
  })
  const { item } = shown.result
  if (options.bot) {
    const expected = await findBot(client, options.bot)
    if (item.owner.botId !== expected.id) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Item #${item.number} belongs to bot ${item.owner.name ?? item.owner.botId}, not ${expected.name}.`
      )
    }
  }
  const workers: DevflowDispatchWorker[] = botItemLinksOnePerChain(item.links).flatMap((link) => {
    if (link.kind !== 'dispatch') {
      return []
    }
    return [
      {
        dispatchId: link.latest ?? link.ref,
        initialDispatchId: link.ref,
        state: link.state,
        live: isLiveBotItemWorker(link.state),
        idle: link.idle === true,
        title: link.title,
        agent: link.agent ?? null,
        host: link.host,
        startedAt: link.startedAt,
        settledAt: link.settledAt,
        report: link.report,
        pr: link.pr?.shown
          ? { number: link.pr.number, url: link.pr.url, state: link.pr.state }
          : null
      }
    ]
  })
  const liveWorkers = workers.filter((worker) => worker.live)
  const finishedWorkers = workers.filter((worker) => !worker.live)
  return {
    ok: true,
    item: {
      number: item.number,
      uid: item.uid,
      title: item.title,
      status: item.status,
      ownerBotId: item.owner.botId,
      ownerBotName: item.owner.name
    },
    workers,
    liveWorkers,
    finishedWorkers,
    counts: {
      total: workers.length,
      live: liveWorkers.length,
      finished: finishedWorkers.length
    }
  }
}

type EnsurePlan =
  | { kind: 'start_new' }
  | { kind: 'continue'; worker: DevflowDispatchWorker }
  | { kind: 'ambiguous'; reason: string; candidates: DevflowDispatchWorker[] }
  | { kind: 'missing_worker' }

function planEnsureAction(mode: DevflowDispatchMode, inspection: DevflowInspectResult): EnsurePlan {
  if (mode === 'new') {
    return { kind: 'start_new' }
  }
  const { workers, liveWorkers } = inspection
  if (mode === 'auto') {
    if (workers.length === 0) {
      return { kind: 'start_new' }
    }
    if (workers.length === 1) {
      return { kind: 'continue', worker: workers[0]! }
    }
    if (liveWorkers.length > 1) {
      return { kind: 'ambiguous', reason: 'multiple_live_workers', candidates: liveWorkers }
    }
    if (liveWorkers.length === 1) {
      return { kind: 'continue', worker: liveWorkers[0]! }
    }
    return { kind: 'ambiguous', reason: 'multiple_finished_workers', candidates: workers }
  }
  // mode === 'continue'
  if (workers.length === 0) {
    return { kind: 'missing_worker' }
  }
  if (workers.length === 1) {
    return { kind: 'continue', worker: workers[0]! }
  }
  if (liveWorkers.length === 1) {
    return { kind: 'continue', worker: liveWorkers[0]! }
  }
  return {
    kind: 'ambiguous',
    reason: liveWorkers.length > 1 ? 'multiple_live_workers' : 'multiple_finished_workers',
    candidates: liveWorkers.length > 1 ? liveWorkers : workers
  }
}

function extractSendReceipt(
  response: OrchestrationSendResult | OrchestrationUnsentResult,
  fallbackDispatchId: string
): { dispatchId: string; taskId: string | null; messageId: string | null; state: string | null } {
  if ('dispatchId' in response && typeof response.dispatchId === 'string') {
    return {
      dispatchId: response.dispatchId,
      taskId: 'taskId' in response && typeof response.taskId === 'string' ? response.taskId : null,
      messageId: null,
      state: 'state' in response && typeof response.state === 'string' ? response.state : null
    }
  }
  if ('relay' in response && response.relay) {
    return {
      dispatchId: response.relay.dispatchId,
      taskId: null,
      messageId: response.relay.messageId,
      state: null
    }
  }
  if ('message' in response && response.message) {
    return {
      dispatchId: fallbackDispatchId,
      taskId: null,
      messageId: response.message.id,
      state: null
    }
  }
  return { dispatchId: fallbackDispatchId, taskId: null, messageId: null, state: null }
}

export async function ensureItemDispatch(
  ctx: Pick<HandlerContext, 'client' | 'flags'>,
  input: DevflowEnsureInput,
  options: { cacheDir?: string } = {}
): Promise<DevflowEnsureResult> {
  const requestId = input.requestId.trim()
  if (!requestId) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --request-id')
  }
  if (!input.body.trim()) {
    throw new RuntimeClientError('invalid_argument', '--body requires non-blank text')
  }
  const cacheDir = options.cacheDir ?? defaultDispatchCacheDir()
  const inputHash = hashEnsureInput(input)
  const cached = readCachedReceipt(cacheDir, requestId)
  if (cached) {
    if (cached.inputHash !== inputHash) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--request-id "${requestId}" was already used with different inputs.`,
        { requestId }
      )
    }
    return { ...cached.receipt, replayed: true }
  }

  const inspection = await inspectItemDispatches(ctx.client, { item: input.item })
  const plan = planEnsureAction(input.mode, inspection)
  if (plan.kind === 'missing_worker') {
    throw new RuntimeClientError(
      'not_found',
      `Item #${inspection.item.number} has no associated worker to continue. Use --mode new or --mode auto.`,
      { item: inspection.item.number, mode: input.mode }
    )
  }
  if (plan.kind === 'ambiguous') {
    const ids = plan.candidates.map((w) => `${w.dispatchId} [${w.state}]`).join(', ')
    throw new RuntimeClientError(
      'invalid_argument',
      `Item #${inspection.item.number} has ambiguous workers (${plan.reason}): ${ids}`,
      {
        item: inspection.item.number,
        mode: input.mode,
        reason: plan.reason,
        ambiguousWorkers: plan.candidates
      }
    )
  }

  let receipt: DevflowEnsureResult
  if (plan.kind === 'continue') {
    const from = await resolveOrchestrationTerminalHandle(ctx.flags, ctx.client, 'from')
    const sent = await ctx.client.call<RpcResultByMethod['orchestration.send']>(
      'orchestration.send',
      {
        from,
        to: `dispatch:${plan.worker.dispatchId}`,
        type: 'handoff',
        subject: input.subject ?? inspection.item.title,
        body: input.body,
        item: String(inspection.item.number),
        devMode: isDevCliInvocation()
      },
      { orchestrationRequestId: requestId }
    )
    const extracted = extractSendReceipt(sent.result, plan.worker.dispatchId)
    receipt = {
      ok: true,
      action: 'continued',
      mode: input.mode,
      requestId,
      replayed: false,
      item: inspection.item.number,
      dispatchId: extracted.dispatchId,
      taskId: extracted.taskId,
      previousDispatchId: plan.worker.dispatchId,
      messageId: extracted.messageId,
      state: extracted.state
    }
  } else {
    if (input.model || input.effort) {
      const status = await ctx.client.call('status.get')
      if (
        !status.result.capabilities?.includes(
          ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
        )
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The connected Orca runtime does not support worker model or effort overrides.'
        )
      }
    }
    const from = await resolveCoordinatorTerminalHandle(ctx.flags, ctx.client)
    const started = await ctx.client.call<RpcResultByMethod['orchestration.workerStart']>(
      'orchestration.workerStart',
      {
        origin: `bot-item:${inspection.item.number}`,
        spec: input.body,
        ...(input.subject ? { taskTitle: input.subject } : {}),
        ...(input.worktree ? { worktree: input.worktree } : {}),
        ...(input.repo ? { repo: input.repo } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        from,
        devMode: isDevCliInvocation()
      },
      { orchestrationRequestId: requestId }
    )
    receipt = {
      ok: true,
      action: 'started',
      mode: input.mode,
      requestId,
      replayed: false,
      item: inspection.item.number,
      dispatchId: started.result.dispatchId,
      taskId: started.result.taskId,
      state: started.result.state
    }
  }

  writeCachedReceipt(cacheDir, {
    requestId,
    inputHash,
    createdAt: new Date().toISOString(),
    receipt
  })
  return receipt
}
