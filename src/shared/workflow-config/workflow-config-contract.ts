import { errorMessage } from '../errors/error-message'

export const WORKFLOW_BOARD_SNAPSHOT_CHANNEL = 'workflowBoard:getSnapshot'
export const WORKFLOW_CONFIG_READ_CHANNEL = 'workflowBoard:readConfig'
export const WORKFLOW_CONFIG_SAVE_CHANNEL = 'workflowBoard:saveConfig'
export const WORKFLOW_CONFIG_INIT_CHANNEL = 'workflowBoard:initConfig'

export type WorkflowAgentRoute = {
  agent?: string
  model?: string
  effort?: string
}

export type WorkflowNotificationsConfig = {
  enabled: boolean
  onNeedsYou: boolean
  onWorkerDone: boolean
  onWorkerFailed: boolean
}

export type WorkflowConfig = {
  botFocusEnabled?: boolean
  notifications: WorkflowNotificationsConfig
  routing?: {
    coding?: WorkflowAgentRoute
    review?: WorkflowAgentRoute
  }
  checklist?: string[]
  extraRules?: string[]
}

export type WorkflowConfigReadResult = {
  path: string
  exists: boolean
  config: WorkflowConfig
  rawText: string
  error?: string
}

export type WorkflowConfigSaveResult =
  | { ok: true; state: WorkflowConfigReadResult }
  | { ok: false; error: string }

export type WorkflowBoardNeedsYouItem = {
  uid: string
  number: number
  title: string
  question: string | null
  botId: string
  botName: string
  chatId: string
  folderWorkspaceId: string
  lastActivityAt: number
}

export type WorkflowBoardWorkerItem = {
  dispatchId: string
  taskId: string | null
  title: string
  state: 'working' | 'completed' | 'failed' | 'stopped' | 'unverifiable' | 'unknown'
  live: boolean
  agent: string | null
  model: string | null
  workspace: string | null
  botId: string | null
  botName: string | null
  itemNumber: number | null
  startedAt: number | null
  progressNote: string | null
}

export type WorkflowBoardActiveItem = {
  uid: string
  number: number
  title: string
  status: 'working' | 'waiting' | 'planned'
  waitNote: string | null
  botId: string
  botName: string
  chatId: string
  folderWorkspaceId: string
  lastActivityAt: number
}

export type WorkflowBoardSnapshot = {
  generatedAt: number
  needsYou: WorkflowBoardNeedsYouItem[]
  workers: WorkflowBoardWorkerItem[]
  activeItems: WorkflowBoardActiveItem[]
  config: WorkflowConfigReadResult
}

export const DEFAULT_WORKFLOW_NOTIFICATIONS: WorkflowNotificationsConfig = {
  enabled: true,
  onNeedsYou: true,
  onWorkerDone: true,
  onWorkerFailed: true
}

export const DEFAULT_WORKFLOW_CONFIG: WorkflowConfig = {
  notifications: { ...DEFAULT_WORKFLOW_NOTIFICATIONS }
}

export const SAMPLE_WORKFLOW_CONFIG: WorkflowConfig = {
  botFocusEnabled: true,
  notifications: { ...DEFAULT_WORKFLOW_NOTIFICATIONS },
  routing: {
    coding: { agent: 'codex', effort: 'high' },
    review: { agent: 'claude', effort: 'high' }
  },
  checklist: [
    'Verify workspace VCS type (Git vs Perforce) before running VCS commands.',
    'Run targeted typecheck and unit tests before reporting completion.'
  ],
  extraRules: ['Keep worker reports concise: what changed, what was verified, what remains.']
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalNonEmptyString(value: unknown, field: string): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string') {
    throw new Error(`${field} must be a string`)
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'boolean') {
    throw new Error(`${field} must be a boolean`)
  }
  return value
}

function parseRoute(value: unknown, field: string): WorkflowAgentRoute | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!isPlainObject(value)) {
    throw new Error(`${field} must be an object`)
  }
  const agent = optionalNonEmptyString(value.agent, `${field}.agent`)
  const model = optionalNonEmptyString(value.model, `${field}.model`)
  const effort = optionalNonEmptyString(value.effort, `${field}.effort`)
  if (!agent && !model && !effort) {
    return undefined
  }
  return {
    ...(agent ? { agent } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {})
  }
}

function parseStringList(value: unknown, field: string): string[] | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value)) {
    throw new Error(`${field} must be an array of strings`)
  }
  const items: string[] = []
  for (let i = 0; i < value.length; i += 1) {
    const entry = value[i]
    if (typeof entry !== 'string') {
      throw new Error(`${field}[${i}] must be a string`)
    }
    const trimmed = entry.trim()
    if (trimmed) {
      items.push(trimmed)
    }
  }
  return items.length > 0 ? items : undefined
}

/** Validate and normalize raw JSON text into a `WorkflowConfig`. */
export function parseWorkflowConfigJson(
  rawText: string
): { ok: true; config: WorkflowConfig } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return {
      ok: false,
      error: `Invalid JSON: ${errorMessage(error)}`
    }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Workflow config root must be a JSON object.' }
  }
  try {
    const botFocusEnabled = optionalBoolean(parsed.botFocusEnabled, 'botFocusEnabled')
    let notifications: WorkflowNotificationsConfig = { ...DEFAULT_WORKFLOW_NOTIFICATIONS }
    if (parsed.notifications !== undefined) {
      if (!isPlainObject(parsed.notifications)) {
        throw new Error('notifications must be an object')
      }
      notifications = {
        enabled:
          optionalBoolean(parsed.notifications.enabled, 'notifications.enabled') ??
          DEFAULT_WORKFLOW_NOTIFICATIONS.enabled,
        onNeedsYou:
          optionalBoolean(parsed.notifications.onNeedsYou, 'notifications.onNeedsYou') ??
          DEFAULT_WORKFLOW_NOTIFICATIONS.onNeedsYou,
        onWorkerDone:
          optionalBoolean(parsed.notifications.onWorkerDone, 'notifications.onWorkerDone') ??
          DEFAULT_WORKFLOW_NOTIFICATIONS.onWorkerDone,
        onWorkerFailed:
          optionalBoolean(parsed.notifications.onWorkerFailed, 'notifications.onWorkerFailed') ??
          DEFAULT_WORKFLOW_NOTIFICATIONS.onWorkerFailed
      }
    }
    let routing: WorkflowConfig['routing']
    if (parsed.routing !== undefined) {
      if (!isPlainObject(parsed.routing)) {
        throw new Error('routing must be an object')
      }
      const coding = parseRoute(parsed.routing.coding, 'routing.coding')
      const review = parseRoute(parsed.routing.review, 'routing.review')
      if (coding || review) {
        routing = { ...(coding ? { coding } : {}), ...(review ? { review } : {}) }
      }
    }
    const checklist = parseStringList(parsed.checklist, 'checklist')
    const extraRules = parseStringList(parsed.extraRules, 'extraRules')
    return {
      ok: true,
      config: {
        ...(botFocusEnabled !== undefined ? { botFocusEnabled } : {}),
        notifications,
        ...(routing ? { routing } : {}),
        ...(checklist ? { checklist } : {}),
        ...(extraRules ? { extraRules } : {})
      }
    }
  } catch (error) {
    return {
      ok: false,
      error: errorMessage(error)
    }
  }
}

function formatRouteLine(label: string, route: WorkflowAgentRoute): string {
  const parts = [
    route.agent ? `agent=${route.agent}` : null,
    route.model ? `model=${route.model}` : null,
    route.effort ? `effort=${route.effort}` : null
  ].filter(Boolean)
  return `${label}: ${parts.join(', ')}`
}

/** Format user-configured local routing, checklist, and extra rules for bot preamble injection. */
export function formatWorkflowConfigPreambleSection(config: WorkflowConfig): string | null {
  const lines: string[] = []
  if (config.routing?.coding) {
    lines.push(`- Routing (${formatRouteLine('coding', config.routing.coding)})`)
  }
  if (config.routing?.review) {
    lines.push(`- Routing (${formatRouteLine('review', config.routing.review)})`)
  }
  if (config.checklist && config.checklist.length > 0) {
    lines.push(`- Checklist: ${config.checklist.join(' | ')}`)
  }
  if (config.extraRules && config.extraRules.length > 0) {
    for (const rule of config.extraRules) {
      lines.push(`- Local rule: ${rule}`)
    }
  }
  return lines.length > 0 ? lines.join('\n') : null
}
