import { describe, expect, it } from 'vitest'
import { PLUGIN_HOST_API, PLUGIN_HOST_API_MINOR } from '#shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_WORKFLOW_GIST_MAX,
  PLUGIN_WORKFLOW_TITLE_MAX
} from '#shared/plugins/workers/plugin-host-api-workflow-methods'
import { DEFAULT_WORKFLOW_CONFIG } from '#shared/workflow-config/workflow-config-contract'
import { executePluginHostCall } from './plugin-host-methods'
import type { PluginHostServices } from './plugin-host-method-bindings'
import {
  projectPluginWorkflowSnapshot,
  type WorkflowSnapshotItemRecord,
  type WorkflowSnapshotItemView,
  type WorkflowSnapshotSource
} from './workflow-snapshot-projection'

const NOW = 1_800_000_000_000

function makeServices(
  readWorkflowSnapshot?: PluginHostServices['readWorkflowSnapshot']
): PluginHostServices {
  return {
    resolveActiveWorktreeContext: async () => null,
    listWorktreeTerminals: async () => [],
    listAgentStatuses: () => [],
    sendTerminalText: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false }),
    storage: {
      get: () => undefined,
      set: () => ({ ok: true }),
      delete: () => {},
      keys: () => []
    },
    secrets: {
      get: () => ({ ok: true, value: null }),
      set: () => ({ ok: true }),
      delete: () => {},
      protection: () => 'unavailable'
    },
    settings: { getAll: () => ({}), set: () => ({ ok: true }) },
    ...(readWorkflowSnapshot ? { readWorkflowSnapshot } : {})
  }
}

describe('workflow.readSnapshot capability & surface gate', () => {
  const validSnapshot = () =>
    projectPluginWorkflowSnapshot(
      {
        readConfig: async () => ({ config: DEFAULT_WORKFLOW_CONFIG }),
        listBots: () => [],
        listBotItemRecords: async () => ({ items: [] }),
        hydrateItemViews: async () => [],
        listBotWorkers: async () => []
      },
      { now: NOW }
    )

  it('denies calls missing the workflow:read capability', async () => {
    const outcome = await executePluginHostCall({
      pluginId: 'acme.board',
      method: 'workflow.readSnapshot',
      params: {},
      surface: 'panel',
      grantedCapabilities: ['workspace:read'],
      services: makeServices(validSnapshot)
    })
    expect(outcome).toEqual({
      ok: false,
      code: 'capability_denied',
      error: expect.stringContaining('workflow:read')
    })
  })

  it('restricts workflow.readSnapshot to the panel surface and rejects unknown scope params', async () => {
    for (const surface of ['worker', 'editor'] as const) {
      const denied = await executePluginHostCall({
        pluginId: 'acme.board',
        method: 'workflow.readSnapshot',
        params: {},
        surface,
        grantedCapabilities: ['workflow:read'],
        services: makeServices(validSnapshot)
      })
      expect(denied.ok).toBe(false)
      if (!denied.ok) {
        expect(denied.code).toBe('not_permitted')
      }
    }

    const badParams = await executePluginHostCall({
      pluginId: 'acme.board',
      method: 'workflow.readSnapshot',
      params: { scope: 'all-hosts' },
      surface: 'panel',
      grantedCapabilities: ['workflow:read'],
      services: makeServices(validSnapshot)
    })
    expect(badParams.ok).toBe(false)
    if (!badParams.ok) {
      expect(badParams.code).toBe('invalid_params')
    }

    const ok = await executePluginHostCall({
      pluginId: 'acme.board',
      method: 'workflow.readSnapshot',
      params: {},
      surface: 'panel',
      grantedCapabilities: ['workflow:read'],
      services: makeServices(validSnapshot)
    })
    expect(ok).toEqual({
      ok: true,
      value: expect.objectContaining({
        version: 1,
        generatedAt: NOW,
        scope: 'local-host',
        partial: false,
        truncated: false
      })
    })
    expect(PLUGIN_HOST_API_MINOR).toBe(10)
    expect(PLUGIN_HOST_API['workflow.readSnapshot'].since).toBe(10)
  })
})

describe('projectPluginWorkflowSnapshot', () => {
  it('filters snoozed items before applying itemLimit, keeps expired snoozes, and flags truncation', async () => {
    // Ordered newest-first like store.list: first 3 are actively snoozed, followed by 3 active (1 expired snooze + 2 unsnoozed).
    const records: WorkflowSnapshotItemRecord[] = [
      {
        uid: 'snoozed-1',
        number: 6,
        status: 'needs_you',
        lastActivityAt: NOW - 1_000,
        snoozedUntil: NOW + 60_000
      },
      {
        uid: 'snoozed-2',
        number: 5,
        status: 'working',
        lastActivityAt: NOW - 2_000,
        snoozedUntil: NOW + 120_000
      },
      {
        uid: 'snoozed-3',
        number: 4,
        status: 'waiting',
        lastActivityAt: NOW - 3_000,
        snoozedUntil: NOW + 180_000
      },
      {
        uid: 'expired-snooze',
        number: 3,
        status: 'needs_you',
        lastActivityAt: NOW - 4_000,
        snoozedUntil: NOW - 500
      },
      {
        uid: 'active-1',
        number: 2,
        status: 'working',
        lastActivityAt: NOW - 5_000,
        snoozedUntil: null
      },
      {
        uid: 'active-2',
        number: 1,
        status: 'planned',
        lastActivityAt: NOW - 6_000,
        snoozedUntil: null
      }
    ]

    const viewsByUid = new Map<string, WorkflowSnapshotItemView>([
      [
        'expired-snooze',
        {
          uid: 'expired-snooze',
          number: 3,
          title: 'PROJ-3 Expired snooze item',
          status: 'needs_you',
          chat: { id: 'c3', title: 'Chat 3' },
          question: { gist: 'Ready now?' },
          links: [],
          lastActivityAt: NOW - 4_000,
          snoozedUntil: NOW - 500
        }
      ],
      [
        'active-1',
        {
          uid: 'active-1',
          number: 2,
          title: 'A'.repeat(PLUGIN_WORKFLOW_TITLE_MAX + 50),
          status: 'working',
          chat: { id: 'c2', title: 'Chat 2' },
          wait: { text: 'W'.repeat(PLUGIN_WORKFLOW_GIST_MAX + 40) },
          links: [
            { kind: 'dispatch', ref: 'ctx_0', latest: 'ctx_1', settledAt: NOW - 500 },
            { kind: 'pr', ref: 'https://github.com/org/repo/pull/42' }
          ],
          lastActivityAt: NOW - 5_000,
          snoozedUntil: null
        }
      ],
      [
        'active-2',
        {
          uid: 'active-2',
          number: 1,
          title: 'PROJ-1 Overflow item',
          status: 'planned',
          chat: { id: 'c1', title: 'Chat 1' },
          links: [],
          lastActivityAt: NOW - 6_000,
          snoozedUntil: null
        }
      ]
    ])

    const source: WorkflowSnapshotSource = {
      readConfig: async () => ({ config: DEFAULT_WORKFLOW_CONFIG }),
      listBots: () => [{ id: 'b1', name: 'Architect' }],
      listBotItemRecords: async ({ limit, activeAtMost, cursor }) => {
        const activity = (r: WorkflowSnapshotItemRecord) =>
          Math.max(r.lastActivityAt, r.snoozedUntil ?? r.lastActivityAt)
        const eligible = records
          .filter((r) => activity(r) <= activeAtMost)
          .sort((a, b) => activity(b) - activity(a) || b.number - a.number)
        const filtered = cursor
          ? eligible.filter(
              (r) =>
                activity(r) < cursor.at || (activity(r) === cursor.at && r.number < cursor.number)
            )
          : eligible
        return { items: filtered.slice(0, limit) }
      },
      hydrateItemViews: async (kept) =>
        kept.flatMap((row) => {
          const view = viewsByUid.get(row.uid)
          return view ? [view] : []
        }),
      listBotWorkers: async () => [
        {
          dispatchId: 'ctx_1',
          taskId: 'task_1',
          title: 'Run tests',
          state: 'completed',
          agent: 'codex',
          model: 'gpt-5',
          workspace: 'wt-1',
          startedAt: NOW - 20_000,
          progressNote: 'Done'
        }
      ]
    }

    const snap = await projectPluginWorkflowSnapshot(source, {
      now: NOW,
      pageSize: 2,
      maxPagesPerBot: 5,
      itemLimit: 2
    })

    // None of the 3 actively snoozed items leak in or consume itemLimit; expired-snooze + active-1 win, active-2 truncates.
    expect(snap.items.map((item) => item.uid)).toEqual(['expired-snooze', 'active-1'])
    expect(snap.truncated).toBe(true)
    expect(snap.partial).toBe(false)
    expect(snap.unavailableSources).toBeUndefined()
    expect(snap.items[1]?.title.length).toBe(PLUGIN_WORKFLOW_TITLE_MAX)
    expect(snap.items[1]?.questionGist?.length).toBe(PLUGIN_WORKFLOW_GIST_MAX)
    expect(snap.items[1]?.links).toEqual([
      { kind: 'dispatch', ref: 'ctx_0', latest: 'ctx_1' },
      { kind: 'pr', ref: 'https://github.com/org/repo/pull/42' }
    ])
    expect(snap.workers[0]).toMatchObject({
      dispatchId: 'ctx_1',
      botId: 'b1',
      linkedItemNumber: 2,
      settledAt: NOW - 500
    })
  })

  it('excludes large snooze volumes via activeAtMost, advances cursor by max(lastActivityAt, snoozedUntil), and detects exact overflow via limit+1', async () => {
    const activity = (r: WorkflowSnapshotItemRecord) =>
      Math.max(r.lastActivityAt, r.snoozedUntil ?? r.lastActivityAt)

    const snoozedMany: WorkflowSnapshotItemRecord[] = Array.from({ length: 600 }, (_, i) => ({
      uid: `snoozed-${i}`,
      number: 1_000 + i,
      status: 'needs_you',
      lastActivityAt: NOW - 100,
      snoozedUntil: NOW + 60_000 + i
    }))

    // Expired snooze has snoozedUntil > lastActivityAt to verify cursor advances by max(lastActivityAt, snoozedUntil).
    const activeExactFour: WorkflowSnapshotItemRecord[] = [
      {
        uid: 'a4',
        number: 4,
        status: 'working',
        lastActivityAt: NOW - 9_000,
        snoozedUntil: NOW - 1_000
      },
      {
        uid: 'a3',
        number: 3,
        status: 'working',
        lastActivityAt: NOW - 8_000,
        snoozedUntil: NOW - 2_000
      },
      { uid: 'a2', number: 2, status: 'working', lastActivityAt: NOW - 3_000, snoozedUntil: null },
      { uid: 'a1', number: 1, status: 'working', lastActivityAt: NOW - 4_000, snoozedUntil: null }
    ]

    const makeSource = (
      activeRows: readonly WorkflowSnapshotItemRecord[]
    ): WorkflowSnapshotSource => {
      const all = [...snoozedMany, ...activeRows]
      return {
        readConfig: async () => ({ config: DEFAULT_WORKFLOW_CONFIG }),
        listBots: () => [{ id: 'b1', name: 'Ops' }],
        listBotItemRecords: async ({ limit, activeAtMost, cursor }) => {
          const eligible = all
            .filter((r) => activity(r) <= activeAtMost)
            .sort((a, b) => activity(b) - activity(a) || b.number - a.number)
          const filtered = cursor
            ? eligible.filter(
                (r) =>
                  activity(r) < cursor.at || (activity(r) === cursor.at && r.number < cursor.number)
              )
            : eligible
          return { items: filtered.slice(0, limit) }
        },
        hydrateItemViews: async (rows) =>
          rows.map((r) => ({
            uid: r.uid,
            number: r.number,
            title: `PROJ-${r.number}`,
            status: r.status,
            links: [],
            lastActivityAt: r.lastActivityAt,
            snoozedUntil: r.snoozedUntil
          })),
        listBotWorkers: async () => []
      }
    }

    // 600 snoozed + exactly 4 active with pageSize=2, maxPagesPerBot=2 -> all 4 returned, truncated=false.
    const exactSnap = await projectPluginWorkflowSnapshot(makeSource(activeExactFour), {
      now: NOW,
      pageSize: 2,
      maxPagesPerBot: 2,
      itemLimit: 10
    })
    expect(exactSnap.items.map((item) => item.uid)).toEqual(['a2', 'a1', 'a3', 'a4'])
    expect(exactSnap.truncated).toBe(false)

    // Adding a 5th active item crosses scan budget -> final page limit+1 probe catches exact overflow.
    const overflowSnap = await projectPluginWorkflowSnapshot(
      makeSource([
        ...activeExactFour,
        { uid: 'a0', number: 0, status: 'working', lastActivityAt: NOW - 5_000, snoozedUntil: null }
      ]),
      { now: NOW, pageSize: 2, maxPagesPerBot: 2, itemLimit: 10 }
    )
    expect(overflowSnap.items).toHaveLength(4)
    expect(overflowSnap.truncated).toBe(true)
  })

  it('catches listBots errors and reports partial=true with sanitized bot-records source', async () => {
    const snap = await projectPluginWorkflowSnapshot(
      {
        readConfig: async () => ({ config: DEFAULT_WORKFLOW_CONFIG }),
        listBots: () => {
          throw new Error('corrupt registry at /private/bots.db')
        },
        listBotItemRecords: async () => ({ items: [] }),
        hydrateItemViews: async () => [],
        listBotWorkers: async () => []
      },
      { now: NOW }
    )
    expect(snap.partial).toBe(true)
    expect(snap.items).toEqual([])
    expect(snap.workers).toEqual([])
    expect(snap.unavailableSources).toEqual([
      { source: 'bot-records', targetId: null, reason: 'read_failed' }
    ])
    expect(JSON.stringify(snap)).not.toContain('/private/bots.db')
  })

  it('reports partial=true and unavailableSources on worker/item/config errors without losing healthy data', async () => {
    const source: WorkflowSnapshotSource = {
      readConfig: async () => ({
        config: DEFAULT_WORKFLOW_CONFIG,
        error: 'Invalid JSON at /Users/secret/.orca/workflow-config.json'
      }),
      listBots: () => [
        { id: 'bot-a', name: 'Bot A' },
        { id: 'bot-b', name: 'Bot B' }
      ],
      listBotItemRecords: async ({ botId }) => {
        if (botId === 'bot-b') {
          throw new Error('sqlite busy at /private/db.sqlite')
        }
        return {
          items: [
            {
              uid: 'u-a',
              number: 7,
              status: 'needs_you',
              lastActivityAt: NOW - 10_000,
              snoozedUntil: null
            }
          ]
        }
      },
      hydrateItemViews: async () => [
        {
          uid: 'u-a',
          number: 7,
          title: 'ISSUE-7 Keep healthy item',
          status: 'needs_you',
          chat: { id: 'c-a', title: 'Main chat' },
          question: { gist: 'Proceed?' },
          links: [],
          lastActivityAt: NOW - 10_000,
          snoozedUntil: null
        }
      ],
      listBotWorkers: async (botId) => {
        if (botId === 'bot-a') {
          throw new Error('remote worker unreachable')
        }
        return [
          {
            dispatchId: 'ctx_b',
            title: 'ISSUE-8 Healthy worker',
            state: 'working',
            agent: 'claude',
            startedAt: NOW - 5_000
          }
        ]
      }
    }

    const snap = await projectPluginWorkflowSnapshot(source, { now: NOW })
    expect(snap.partial).toBe(true)
    expect(snap.items.map((item) => item.uid)).toEqual(['u-a'])
    expect(snap.workers.map((worker) => worker.dispatchId)).toEqual(['ctx_b'])
    expect(snap.unavailableSources).toEqual(
      expect.arrayContaining([
        { source: 'workflow-config', targetId: null, reason: 'invalid_config' },
        { source: 'bot-workers', targetId: 'bot-a', reason: 'read_failed' },
        { source: 'bot-items', targetId: 'bot-b', reason: 'read_failed' }
      ])
    )
    const serialized = JSON.stringify(snap)
    expect(serialized).not.toContain('/Users/secret')
    expect(serialized).not.toContain('/private/db.sqlite')
  })

  it('never leaks rawText, config path, routing, or extraRules into the projected snapshot', async () => {
    const readConfigResult = {
      path: '/home/owner/.orca/workflow-config.json',
      exists: true,
      rawText: '{"extraRules":["TOP_SECRET_RULE"],"routing":{"coding":{"model":"private-model"}}}',
      config: {
        ...DEFAULT_WORKFLOW_CONFIG,
        routing: { coding: { agent: 'codex', model: 'private-model' } },
        extraRules: ['TOP_SECRET_RULE'],
        checklist: ['SECRET_GLOBAL_CHECKLIST'],
        ticketPatterns: ['\\bPROJ-\\d+\\b'],
        workflow: {
          name: 'Delivery Pipeline',
          stages: [
            {
              id: 'build',
              label: 'Build',
              description: 'Implement feature',
              modelRole: 'coding' as const,
              requiresHumanGate: false,
              checklist: ['STAGE_CHECKLIST_ITEM'],
              matchKeywords: ['build', 'implement']
            }
          ]
        }
      }
    }

    const snap = await projectPluginWorkflowSnapshot(
      {
        readConfig: async () => readConfigResult,
        listBots: () => [],
        listBotItemRecords: async () => ({ items: [] }),
        hydrateItemViews: async () => [],
        listBotWorkers: async () => []
      },
      { now: NOW }
    )

    expect(snap.workflowSummary).toEqual({
      name: 'Delivery Pipeline',
      isCustom: true,
      stages: [
        {
          id: 'build',
          label: 'Build',
          description: 'Implement feature',
          modelRole: 'coding',
          requiresHumanGate: false,
          checklistCount: 1,
          matchKeywords: ['build', 'implement']
        }
      ],
      ticketPatterns: ['\\bPROJ-\\d+\\b']
    })
    expect('config' in snap).toBe(false)
    expect('rawText' in snap).toBe(false)
    const serialized = JSON.stringify(snap)
    expect(serialized).not.toContain('rawText')
    expect(serialized).not.toContain('TOP_SECRET_RULE')
    expect(serialized).not.toContain('private-model')
    expect(serialized).not.toContain('SECRET_GLOBAL_CHECKLIST')
    expect(serialized).not.toContain('/home/owner')
  })
})
