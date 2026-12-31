import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_WORKFLOW_CONFIG } from '#shared/workflow-config/workflow-config-contract'
import {
  notifyWorkflowNeedsYou,
  notifyWorkflowWorkerAlert,
  notifyWorkflowWorkerDone,
  resetWorkflowNotificationDedupeForTests,
  type WorkflowNotificationPayload
} from './workflow-desktop-notifier'

beforeEach(() => {
  resetWorkflowNotificationDedupeForTests()
})

describe('workflow desktop notifier', () => {
  it('dispatches Needs you notifications, respects config toggles, and deduplicates bursts', async () => {
    const sent: WorkflowNotificationPayload[] = []
    let nowMs = 1_000_000
    const deps = {
      readConfig: async () => DEFAULT_WORKFLOW_CONFIG,
      now: () => nowMs,
      sink: (payload: WorkflowNotificationPayload) => {
        sent.push(payload)
      }
    }

    const first = await notifyWorkflowNeedsYou(
      {
        botId: 'bot-1',
        botName: 'Scout',
        homeWorkspaceKey: 'folder:bot-1',
        itemUid: 'item-1',
        itemNumber: 7,
        itemTitle: 'Ship release',
        questionSummary: 'Approve breaking API change?',
        eventKey: 'e10'
      },
      deps
    )
    expect(first).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      kind: 'needs_you',
      title: 'Scout needs you (#7)',
      body: 'Approve breaking API change?',
      target: {
        kind: 'bot-item',
        botId: 'bot-1',
        homeWorkspaceKey: 'folder:bot-1',
        itemUid: 'item-1'
      }
    })

    // Same dedupe key within cooldown window is suppressed.
    nowMs += 5_000
    expect(
      await notifyWorkflowNeedsYou(
        {
          botId: 'bot-1',
          botName: 'Scout',
          homeWorkspaceKey: 'folder:bot-1',
          itemUid: 'item-1',
          itemNumber: 7,
          itemTitle: 'Ship release',
          eventKey: 'e10'
        },
        deps
      )
    ).toBe(false)
    expect(sent).toHaveLength(1)

    // Disabled toggle skips cleanly.
    expect(
      await notifyWorkflowNeedsYou(
        {
          botId: 'bot-1',
          botName: 'Scout',
          homeWorkspaceKey: 'folder:bot-1',
          itemUid: 'item-2',
          itemNumber: 8,
          itemTitle: 'Another item'
        },
        {
          ...deps,
          readConfig: async () => ({
            notifications: { ...DEFAULT_WORKFLOW_CONFIG.notifications, onNeedsYou: false }
          })
        }
      )
    ).toBe(false)
  })

  it('dispatches worker_done (succeeded/failed) and worker_alert (tool-quiet / stopped) with independent toggles', async () => {
    const sent: WorkflowNotificationPayload[] = []
    const sink = (payload: WorkflowNotificationPayload): void => {
      sent.push(payload)
    }

    expect(
      await notifyWorkflowWorkerDone(
        {
          dispatchId: 'ctx_1',
          taskId: 'task_1',
          title: 'Build feature',
          outcome: 'succeeded',
          summary: 'All tests passed'
        },
        {
          readConfig: async () => ({
            notifications: { ...DEFAULT_WORKFLOW_CONFIG.notifications, onWorkerDone: false }
          }),
          sink
        }
      )
    ).toBe(false)

    expect(
      await notifyWorkflowWorkerDone(
        {
          dispatchId: 'ctx_1',
          taskId: 'task_1',
          title: 'Build feature',
          outcome: 'failed',
          summary: 'Typecheck failed'
        },
        { readConfig: async () => DEFAULT_WORKFLOW_CONFIG, sink }
      )
    ).toBe(true)

    expect(
      await notifyWorkflowWorkerAlert(
        {
          dispatchId: 'ctx_2',
          alertKind: 'tool-quiet',
          subject: 'Worker tool quiet',
          summary: 'No tool output for 20 min'
        },
        { readConfig: async () => DEFAULT_WORKFLOW_CONFIG, sink }
      )
    ).toBe(true)

    expect(sent.map((entry) => entry.kind)).toEqual(['worker_failed', 'worker_alert'])
  })

  it('safely no-ops when no desktop sink is registered (headless / test mode)', async () => {
    expect(
      await notifyWorkflowWorkerDone(
        { dispatchId: 'ctx_headless', taskId: 't1', title: 'Test', outcome: 'succeeded' },
        { readConfig: async () => DEFAULT_WORKFLOW_CONFIG, sink: null }
      )
    ).toBe(false)
  })
})
