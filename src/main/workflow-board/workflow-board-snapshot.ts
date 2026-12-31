import { isBotItemSnoozed } from '#shared/bots/items/bot-items'
import type {
  WorkflowBoardActiveItem,
  WorkflowBoardNeedsYouItem,
  WorkflowBoardSnapshot,
  WorkflowBoardWorkerItem
} from '#shared/workflow-config/workflow-config-contract'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readWorkflowConfig } from '../workflow-config/workflow-config-store'

const ITEM_READ_LIMIT = 40
const LIVE_WORKER_STATES = new Set(['working', 'unverifiable'])

function normalizeWorkerState(raw: string | null | undefined): WorkflowBoardWorkerItem['state'] {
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

/** Collect a lightweight cross-bot snapshot for the unified Workflow Board. */
export async function collectWorkflowBoardSnapshot(
  runtime: OrcaRuntimeService | null,
  now = Date.now()
): Promise<WorkflowBoardSnapshot> {
  const config = await readWorkflowConfig()
  if (!runtime) {
    return {
      generatedAt: now,
      needsYou: [],
      workers: [],
      activeItems: [],
      config
    }
  }

  const bots = runtime.parts.bots.records.list()
  const needsYou: WorkflowBoardNeedsYouItem[] = []
  const activeItems: WorkflowBoardActiveItem[] = []
  const workersByDispatch = new Map<string, WorkflowBoardWorkerItem>()
  const itemByDispatch = new Map<string, number>()

  const store =
    runtime.parts.bots.botItems.openedStore() ?? runtime.parts.bots.botItems.store(false)

  await Promise.all(
    bots.map(async (bot) => {
      const workspaceKey = folderWorkspaceKey(bot.folderWorkspaceId)
      try {
        const [needsPage, workingPage, waitingPage, botWorkers] = await Promise.all([
          store.list({ botId: bot.id, statuses: ['needs_you'], limit: ITEM_READ_LIMIT }),
          store.list({ botId: bot.id, statuses: ['working'], limit: ITEM_READ_LIMIT }),
          store.list({ botId: bot.id, statuses: ['waiting'], limit: ITEM_READ_LIMIT }),
          runtime.parts.bots.botWork.list(bot.id).catch(() => [])
        ])

        const allRecords = [...needsPage.items, ...workingPage.items, ...waitingPage.items]
        const views =
          allRecords.length > 0 ? await runtime.parts.bots.botItems.views(allRecords) : []

        for (const view of views) {
          if (isBotItemSnoozed(view, now)) {
            continue
          }
          for (const link of view.links) {
            if (link.kind === 'dispatch') {
              itemByDispatch.set(link.ref, view.number)
              if (link.latest) {
                itemByDispatch.set(link.latest, view.number)
              }
            }
          }
          if (view.status === 'needs_you') {
            needsYou.push({
              uid: view.uid,
              number: view.number,
              title: view.title,
              question: view.question?.decisions?.[0]?.question ?? view.question?.gist ?? null,
              botId: bot.id,
              botName: bot.name,
              chatId: view.chat?.id ?? bot.chatSessionId ?? '',
              folderWorkspaceId: workspaceKey,
              lastActivityAt: view.lastActivityAt
            })
          } else if (view.status === 'working' || view.status === 'waiting') {
            activeItems.push({
              uid: view.uid,
              number: view.number,
              title: view.title,
              status: view.status,
              waitNote: view.wait?.text ?? null,
              botId: bot.id,
              botName: bot.name,
              chatId: view.chat?.id ?? bot.chatSessionId ?? '',
              folderWorkspaceId: workspaceKey,
              lastActivityAt: view.lastActivityAt
            })
          }
        }

        for (const worker of botWorkers) {
          const state = normalizeWorkerState(worker.state)
          workersByDispatch.set(worker.dispatchId, {
            dispatchId: worker.dispatchId,
            taskId: null,
            title: worker.title,
            state,
            live: LIVE_WORKER_STATES.has(state),
            agent: worker.agent,
            model: null,
            workspace: worker.workspace,
            botId: bot.id,
            botName: bot.name,
            itemNumber: itemByDispatch.get(worker.dispatchId) ?? null,
            startedAt: worker.startedAt,
            progressNote: worker.progressNote ?? null
          })
        }
      } catch (error) {
        console.warn(`[workflow-board] failed to read bot ${bot.id}`, error)
      }
    })
  )

  // Patch item numbers for dispatches discovered across bots and sort deterministically.
  for (const worker of workersByDispatch.values()) {
    if (worker.itemNumber === null) {
      worker.itemNumber = itemByDispatch.get(worker.dispatchId) ?? null
    }
  }

  needsYou.sort((a, b) => a.lastActivityAt - b.lastActivityAt || a.number - b.number)
  activeItems.sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.number - b.number)
  const workers = [...workersByDispatch.values()].sort((a, b) => {
    if (a.live !== b.live) {
      return a.live ? -1 : 1
    }
    return (b.startedAt ?? 0) - (a.startedAt ?? 0)
  })

  return {
    generatedAt: now,
    needsYou,
    workers,
    activeItems,
    config
  }
}
