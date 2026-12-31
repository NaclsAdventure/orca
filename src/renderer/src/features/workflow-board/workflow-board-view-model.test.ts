import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WORKFLOW_CONFIG,
  type WorkflowBoardSnapshot
} from '#shared/workflow-config/workflow-config-contract'
import {
  buildWorkflowBoardViewModel,
  formatRelativeDuration,
  summarizeWorkflowConfig
} from './workflow-board-view-model'

const NOW = 1_800_000_000_000

function makeSnapshot(): WorkflowBoardSnapshot {
  return {
    generatedAt: NOW,
    needsYou: [
      {
        uid: 'u1',
        number: 11,
        title: 'Approve schema change',
        question: 'Can we drop legacy column?',
        botId: 'b1',
        botName: 'Architect',
        chatId: 'c1',
        folderWorkspaceId: 'folder:b1',
        lastActivityAt: NOW - 120_000
      }
    ],
    workers: [
      {
        dispatchId: 'ctx_live',
        taskId: 't1',
        title: 'Implement parser',
        state: 'working',
        live: true,
        agent: 'codex',
        model: 'gpt-5',
        workspace: 'wt-parser',
        botId: 'b1',
        botName: 'Architect',
        itemNumber: 11,
        startedAt: NOW - 300_000,
        progressNote: 'Running unit tests'
      },
      {
        dispatchId: 'ctx_done',
        taskId: 't2',
        title: 'Audit icons',
        state: 'completed',
        live: false,
        agent: 'claude',
        model: null,
        workspace: 'wt-icons',
        botId: 'b2',
        botName: 'Designer',
        itemNumber: 12,
        startedAt: NOW - 7_200_000,
        progressNote: null
      }
    ],
    activeItems: [
      {
        uid: 'u2',
        number: 12,
        title: 'Polish toolbar',
        status: 'working',
        waitNote: null,
        botId: 'b2',
        botName: 'Designer',
        chatId: 'c2',
        folderWorkspaceId: 'folder:b2',
        lastActivityAt: NOW - 600_000
      },
      {
        uid: 'u3',
        number: 13,
        title: 'Wait for CI build',
        status: 'waiting',
        waitNote: 'CI pipeline #88',
        botId: 'b1',
        botName: 'Architect',
        chatId: 'c3',
        folderWorkspaceId: 'folder:b1',
        lastActivityAt: NOW - 3_600_000
      }
    ],
    config: {
      path: '/home/dev/.orca/workflow-config.json',
      exists: true,
      rawText: '{}',
      config: {
        botFocusEnabled: true,
        notifications: { ...DEFAULT_WORKFLOW_CONFIG.notifications, onWorkerDone: false },
        routing: {
          coding: { agent: 'codex', effort: 'high' },
          review: { agent: 'claude', model: 'opus' }
        },
        checklist: ['Check P4 CL', 'Run tests'],
        extraRules: ['Keep summaries short']
      }
    }
  }
}

describe('workflow board view model', () => {
  it('filters across all 3 sections and splits live vs recent workers', () => {
    const snapshot = makeSnapshot()
    const all = buildWorkflowBoardViewModel(snapshot, { query: '', workerMode: 'all' })
    expect(all.needsYou).toHaveLength(1)
    expect(all.workers).toHaveLength(2)
    expect(all.liveWorkerCount).toBe(1)
    expect(all.recentWorkerCount).toBe(1)
    expect(all.workingItems).toHaveLength(1)
    expect(all.waitingItems).toHaveLength(1)

    const liveOnly = buildWorkflowBoardViewModel(snapshot, { query: '', workerMode: 'live' })
    expect(liveOnly.workers.map((w) => w.dispatchId)).toEqual(['ctx_live'])

    const filtered = buildWorkflowBoardViewModel(snapshot, { query: 'designer', workerMode: 'all' })
    expect(filtered.needsYou).toHaveLength(0)
    expect(filtered.workers.map((w) => w.dispatchId)).toEqual(['ctx_done'])
    expect(filtered.workingItems.map((i) => i.number)).toEqual([12])
    expect(filtered.waitingItems).toHaveLength(0)
  })

  it('summarizes local workflow config and formats relative durations', () => {
    const summary = summarizeWorkflowConfig(makeSnapshot().config.config)
    expect(summary).toEqual({
      focusModeLabel: 'enabled',
      notificationsEnabled: true,
      activeNotificationChannels: ['Needs you', 'Worker failed'],
      codingRoute: 'codex / high',
      reviewRoute: 'claude / opus',
      checklistCount: 2,
      extraRulesCount: 1
    })

    expect(formatRelativeDuration(null, NOW)).toBe('—')
    expect(formatRelativeDuration(NOW - 45_000, NOW)).toBe('45s')
    expect(formatRelativeDuration(NOW - 120_000, NOW)).toBe('2m')
    expect(formatRelativeDuration(NOW - 5_400_000, NOW)).toBe('1h 30m')
    expect(formatRelativeDuration(NOW - 3 * 86_400_000, NOW)).toBe('3d')
  })
})
