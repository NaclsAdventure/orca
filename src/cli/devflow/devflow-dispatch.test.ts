import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotItemLinkView } from '#shared/bots/items/bot-items'
import type { RuntimeClient } from '../runtime/client'
import { ensureItemDispatch, inspectItemDispatches } from './devflow-dispatch'

let cacheDir = ''
const ORIGINAL_SESSION = process.env.ORCA_AGENT_SESSION_ID

beforeEach(() => {
  cacheDir = mkdtempSync(join(tmpdir(), 'orca-devflow-dispatch-'))
  process.env.ORCA_AGENT_SESSION_ID = '11111111-1111-4111-8111-111111111111'
})

afterEach(() => {
  rmSync(cacheDir, { recursive: true, force: true })
  if (ORIGINAL_SESSION === undefined) {
    delete process.env.ORCA_AGENT_SESSION_ID
  } else {
    process.env.ORCA_AGENT_SESSION_ID = ORIGINAL_SESSION
  }
})

type RpcCall = { method: string; params: unknown; options: unknown }

function makeDispatchLink(
  ref: string,
  state: Extract<BotItemLinkView, { kind: 'dispatch' }>['state'],
  latest: string | null = null
): BotItemLinkView {
  return {
    kind: 'dispatch',
    ref,
    latest,
    title: `Worker ${ref}`,
    state,
    host: null,
    startedAt: 1_000,
    settledAt: state === 'working' ? null : 2_000,
    report: null,
    pr: null
  }
}

function makeFakeClient(
  links: BotItemLinkView[],
  overrides: {
    uid?: string
    ownerBotId?: string
    ownerBotName?: string
    runtimeId?: string
    startedDispatchId?: string
  } = {}
) {
  const calls: RpcCall[] = []
  const uid = overrides.uid ?? 'item-uid-42'
  const ownerBotId = overrides.ownerBotId ?? 'bot-1'
  const ownerBotName = overrides.ownerBotName ?? 'Builder'
  const runtimeId = overrides.runtimeId ?? 'rt-default'
  const startedDispatchId = overrides.startedDispatchId ?? 'ctx_started_new'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake client implements only the RPC call method exercised by dispatch helpers
  const client = {
    call: async (method: string, params?: unknown, options?: unknown) => {
      calls.push({ method, params, options })
      if (method === 'bots.items.show') {
        return {
          ok: true,
          _meta: { runtimeId },
          result: {
            item: {
              uid,
              number: 42,
              title: 'Implement feature',
              status: 'working',
              owner: { botId: ownerBotId, name: ownerBotName },
              links
            },
            events: []
          }
        }
      }
      if (method === 'bots.list') {
        return {
          ok: true,
          result: {
            bots: [{ id: ownerBotId, name: ownerBotName }],
            webhooks: false,
            threadReplies: false,
            connectorStatus: {}
          }
        }
      }
      if (method === 'orchestration.send') {
        return {
          ok: true,
          result: {
            dispatchId: 'ctx_continued_next',
            taskId: 'task_2',
            state: 'ready',
            delivery: 'follow_up',
            followUpOf: 'ctx_1'
          }
        }
      }
      if (method === 'orchestration.workerStart') {
        return {
          ok: true,
          result: {
            dispatchId: startedDispatchId,
            taskId: 'task_new',
            state: 'ready'
          }
        }
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    }
  } as unknown as RuntimeClient
  return { client, calls }
}

describe('devflow dispatch inspect & ensure', () => {
  it('inspects item workers, deduplicates follow-up chains, and partitions live vs finished', async () => {
    const { client } = makeFakeClient([
      makeDispatchLink('ctx_1', 'working', 'ctx_1b'),
      makeDispatchLink('ctx_1b', 'working', 'ctx_1b'),
      makeDispatchLink('ctx_done', 'completed')
    ])
    const res = await inspectItemDispatches(client, { item: '42', bot: 'Builder' })
    expect(res.ok).toBe(true)
    expect(res.item.number).toBe(42)
    expect(res.counts).toEqual({ total: 2, live: 1, finished: 1 })
    expect(res.liveWorkers.map((w) => w.dispatchId)).toEqual(['ctx_1b'])
    expect(res.finishedWorkers.map((w) => w.dispatchId)).toEqual(['ctx_done'])
  })

  it('auto mode continues the single associated worker and replays idempotently by request-id', async () => {
    const { client, calls } = makeFakeClient([makeDispatchLink('ctx_1', 'working')])
    const input = {
      item: '42',
      requestId: 'req-continue-1',
      mode: 'auto' as const,
      body: 'Please address review feedback'
    }
    const first = await ensureItemDispatch({ client, flags: new Map() }, input, { cacheDir })
    expect(first).toMatchObject({
      ok: true,
      action: 'continued',
      replayed: false,
      dispatchId: 'ctx_continued_next',
      previousDispatchId: 'ctx_1'
    })
    expect(calls.filter((c) => c.method === 'orchestration.send')).toHaveLength(1)

    const replay = await ensureItemDispatch({ client, flags: new Map() }, input, { cacheDir })
    expect(replay).toMatchObject({
      ok: true,
      action: 'continued',
      replayed: true,
      dispatchId: 'ctx_continued_next'
    })
    expect(calls.filter((c) => c.method === 'orchestration.send')).toHaveLength(1)

    await expect(
      ensureItemDispatch(
        { client, flags: new Map() },
        { ...input, body: 'Different payload with same request-id' },
        { cacheDir }
      )
    ).rejects.toThrow(/already used with different inputs/i)
  })

  it('auto mode refuses ambiguity when multiple live workers are attached to an item', async () => {
    const { client, calls } = makeFakeClient([
      makeDispatchLink('ctx_a', 'working'),
      makeDispatchLink('ctx_b', 'working')
    ])
    await expect(
      ensureItemDispatch(
        { client, flags: new Map() },
        { item: '42', requestId: 'req-ambig', mode: 'auto', body: 'Continue' },
        { cacheDir }
      )
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      data: {
        reason: 'multiple_live_workers',
        ambiguousWorkers: [
          expect.objectContaining({ dispatchId: 'ctx_a' }),
          expect.objectContaining({ dispatchId: 'ctx_b' })
        ]
      }
    })
    expect(calls.filter((c) => c.method !== 'bots.items.show')).toHaveLength(0)
  })

  it('auto mode starts a new item-bound worker when none exist, and explicit modes enforce strategy', async () => {
    const empty = makeFakeClient([])
    const started = await ensureItemDispatch(
      { client: empty.client, flags: new Map() },
      {
        item: '42',
        requestId: 'req-start-1',
        mode: 'auto',
        worktree: 'new-child',
        repo: 'demo',
        agent: 'codex',
        subject: 'Build feature',
        body: 'Implement the endpoint'
      },
      { cacheDir }
    )
    expect(started).toMatchObject({
      ok: true,
      action: 'started',
      replayed: false,
      dispatchId: 'ctx_started_new'
    })
    const startCall = empty.calls.find((c) => c.method === 'orchestration.workerStart')
    expect(startCall?.params).toMatchObject({
      origin: 'bot-item:42',
      spec: 'Implement the endpoint',
      taskTitle: 'Build feature',
      worktree: 'new-child',
      repo: 'demo',
      agent: 'codex'
    })

    await expect(
      ensureItemDispatch(
        { client: empty.client, flags: new Map() },
        { item: '42', requestId: 'req-cont-none', mode: 'continue', body: 'Continue' },
        { cacheDir }
      )
    ).rejects.toMatchObject({ code: 'not_found' })

    const withExisting = makeFakeClient([makeDispatchLink('ctx_old', 'working')])
    const forcedNew = await ensureItemDispatch(
      { client: withExisting.client, flags: new Map() },
      { item: '42', requestId: 'req-force-new', mode: 'new', body: 'Fresh review worker' },
      { cacheDir }
    )
    expect(forcedNew.action).toBe('started')
  })

  it('isolates idempotent receipts by runtime, owner bot, and item uid for colliding request-ids', async () => {
    const botA = makeFakeClient([], {
      uid: 'item-uid-bot-a',
      ownerBotId: 'bot-a',
      ownerBotName: 'BotA',
      runtimeId: 'rt-1',
      startedDispatchId: 'ctx_bot_a'
    })
    const botB = makeFakeClient([], {
      uid: 'item-uid-bot-b',
      ownerBotId: 'bot-b',
      ownerBotName: 'BotB',
      runtimeId: 'rt-1',
      startedDispatchId: 'ctx_bot_b'
    })
    const botAOtherRuntime = makeFakeClient([], {
      uid: 'item-uid-bot-a',
      ownerBotId: 'bot-a',
      ownerBotName: 'BotA',
      runtimeId: 'rt-2',
      startedDispatchId: 'ctx_bot_a_rt2'
    })
    const sharedInput = {
      item: '42',
      requestId: 'req-shared-1',
      mode: 'auto' as const,
      body: 'Start work'
    }

    const resA = await ensureItemDispatch({ client: botA.client, flags: new Map() }, sharedInput, {
      cacheDir
    })
    const resB = await ensureItemDispatch({ client: botB.client, flags: new Map() }, sharedInput, {
      cacheDir
    })
    const resARt2 = await ensureItemDispatch(
      { client: botAOtherRuntime.client, flags: new Map() },
      sharedInput,
      { cacheDir }
    )

    expect(resA).toMatchObject({ dispatchId: 'ctx_bot_a', replayed: false })
    expect(resB).toMatchObject({ dispatchId: 'ctx_bot_b', replayed: false })
    expect(resARt2).toMatchObject({ dispatchId: 'ctx_bot_a_rt2', replayed: false })

    const replayA = await ensureItemDispatch(
      { client: botA.client, flags: new Map() },
      sharedInput,
      { cacheDir }
    )
    expect(replayA).toMatchObject({ dispatchId: 'ctx_bot_a', replayed: true })
  })
})
