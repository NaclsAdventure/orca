import type {
  WorkflowBoardActiveItem,
  WorkflowBoardNeedsYouItem,
  WorkflowBoardSnapshot,
  WorkflowBoardWorkerItem,
  WorkflowConfig
} from '#shared/workflow-config/workflow-config-contract'

export type WorkerFilterMode = 'all' | 'live'

export type WorkflowBoardFilter = {
  query: string
  workerMode: WorkerFilterMode
}

export type WorkflowBoardViewModel = {
  needsYou: WorkflowBoardNeedsYouItem[]
  workers: WorkflowBoardWorkerItem[]
  liveWorkerCount: number
  recentWorkerCount: number
  workingItems: WorkflowBoardActiveItem[]
  waitingItems: WorkflowBoardActiveItem[]
  configSummary: WorkflowConfigSummary
}

export type WorkflowConfigSummary = {
  focusModeLabel: 'default' | 'enabled' | 'disabled'
  notificationsEnabled: boolean
  activeNotificationChannels: string[]
  codingRoute: string | null
  reviewRoute: string | null
  checklistCount: number
  extraRulesCount: number
}

function matchesQuery(
  needle: string,
  fields: readonly (string | number | null | undefined)[]
): boolean {
  if (!needle) {
    return true
  }
  return fields.some(
    (field) => field !== null && field !== undefined && String(field).toLowerCase().includes(needle)
  )
}

function formatRouteCompact(
  route: { agent?: string; model?: string; effort?: string } | undefined
): string | null {
  if (!route) {
    return null
  }
  const parts = [route.agent, route.model, route.effort].filter(Boolean)
  return parts.length > 0 ? parts.join(' / ') : null
}

export function summarizeWorkflowConfig(config: WorkflowConfig): WorkflowConfigSummary {
  const activeNotificationChannels: string[] = []
  if (config.notifications.enabled) {
    if (config.notifications.onNeedsYou) {
      activeNotificationChannels.push('Needs you')
    }
    if (config.notifications.onWorkerDone) {
      activeNotificationChannels.push('Worker done')
    }
    if (config.notifications.onWorkerFailed) {
      activeNotificationChannels.push('Worker failed')
    }
  }
  return {
    focusModeLabel:
      config.botFocusEnabled === undefined
        ? 'default'
        : config.botFocusEnabled
          ? 'enabled'
          : 'disabled',
    notificationsEnabled: config.notifications.enabled,
    activeNotificationChannels,
    codingRoute: formatRouteCompact(config.routing?.coding),
    reviewRoute: formatRouteCompact(config.routing?.review),
    checklistCount: config.checklist?.length ?? 0,
    extraRulesCount: config.extraRules?.length ?? 0
  }
}

export function buildWorkflowBoardViewModel(
  snapshot: WorkflowBoardSnapshot,
  filter: WorkflowBoardFilter
): WorkflowBoardViewModel {
  const needle = filter.query.trim().toLowerCase()
  const needsYou = snapshot.needsYou.filter((item) =>
    matchesQuery(needle, [item.number, item.title, item.question, item.botName])
  )
  const matchingWorkers = snapshot.workers.filter((worker) =>
    matchesQuery(needle, [
      worker.title,
      worker.dispatchId,
      worker.agent,
      worker.model,
      worker.workspace,
      worker.botName,
      worker.itemNumber,
      worker.progressNote
    ])
  )
  const liveWorkerCount = matchingWorkers.filter((worker) => worker.live).length
  const recentWorkerCount = matchingWorkers.length - liveWorkerCount
  const workers =
    filter.workerMode === 'live' ? matchingWorkers.filter((worker) => worker.live) : matchingWorkers

  const matchingActive = snapshot.activeItems.filter((item) =>
    matchesQuery(needle, [item.number, item.title, item.waitNote, item.botName, item.status])
  )
  const workingItems = matchingActive.filter((item) => item.status === 'working')
  const waitingItems = matchingActive.filter((item) => item.status === 'waiting')

  return {
    needsYou,
    workers,
    liveWorkerCount,
    recentWorkerCount,
    workingItems,
    waitingItems,
    configSummary: summarizeWorkflowConfig(snapshot.config.config)
  }
}

export function formatRelativeDuration(sinceMs: number | null, nowMs: number): string {
  if (sinceMs === null || !Number.isFinite(sinceMs) || sinceMs <= 0) {
    return '—'
  }
  const elapsedSec = Math.max(0, Math.floor((nowMs - sinceMs) / 1_000))
  if (elapsedSec < 60) {
    return `${elapsedSec}s`
  }
  const minutes = Math.floor(elapsedSec / 60)
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 48) {
    const remMin = minutes % 60
    return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`
  }
  return `${Math.floor(hours / 24)}d`
}
