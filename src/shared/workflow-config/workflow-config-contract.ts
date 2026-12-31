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

export type WorkflowStageModelRole = 'coding' | 'review' | 'default'

export type WorkflowStage = {
  id: string
  label: string
  description?: string
  modelRole?: WorkflowStageModelRole
  requiresHumanGate?: boolean
  checklist?: string[]
  matchKeywords?: string[]
}

export type WorkflowDefinition = {
  name: string
  stages: WorkflowStage[]
}

export type WorkflowConfig = {
  botFocusEnabled?: boolean
  notifications: WorkflowNotificationsConfig
  routing?: {
    coding?: WorkflowAgentRoute
    review?: WorkflowAgentRoute
  }
  ticketPatterns?: string[]
  workflow?: WorkflowDefinition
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

export const DEFAULT_WORKFLOW_DEFINITION: WorkflowDefinition = {
  name: 'Standard Delivery Flow',
  stages: [
    {
      id: 'explore-plan',
      label: 'Explore & Plan',
      description: 'Understand requirements, inspect code, and align on a plan.',
      modelRole: 'default',
      requiresHumanGate: false,
      checklist: ['Confirm scope, constraints, and target workspace before editing.'],
      matchKeywords: ['plan', 'design', 'spec', 'explore', 'investigate', 'research', 'triage']
    },
    {
      id: 'implement-verify',
      label: 'Implement & Verify',
      description: 'Implement changes and run targeted verification checks.',
      modelRole: 'coding',
      requiresHumanGate: false,
      checklist: ['Run targeted typecheck and tests for changed files.'],
      matchKeywords: ['implement', 'fix', 'build', 'feat', 'refactor', 'code', 'test', 'verify']
    },
    {
      id: 'review',
      label: 'Review',
      description: 'Independent code review, risk check, and simplification.',
      modelRole: 'review',
      requiresHumanGate: true,
      checklist: ['Audit diff for regressions, edge cases, and unnecessary complexity.'],
      matchKeywords: ['review', 'audit', 'pr', 'diff', 'check']
    },
    {
      id: 'ready-to-submit',
      label: 'Ready to Submit',
      description: 'Final human approval gate before merge, push, or submit.',
      modelRole: 'default',
      requiresHumanGate: true,
      checklist: ['Confirm release readiness and obtain final sign-off.'],
      matchKeywords: ['submit', 'merge', 'release', 'deploy', 'ship', 'push', 'approve']
    },
    {
      id: 'done',
      label: 'Done',
      description: 'Completed and delivered with concise summary.',
      modelRole: 'default',
      requiresHumanGate: false,
      matchKeywords: ['done', 'completed', 'closed', 'merged', 'shipped']
    }
  ]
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
  workflow: DEFAULT_WORKFLOW_DEFINITION,
  checklist: [
    'Verify workspace VCS type (Git vs Perforce) before running VCS commands.',
    'Run targeted typecheck and unit tests before reporting completion.'
  ],
  extraRules: ['Keep worker reports concise: what changed, what was verified, what remains.']
}

const MAX_REGEX_PATTERN_LENGTH = 200

function isWorkflowStageModelRole(value: unknown): value is WorkflowStageModelRole {
  return value === 'coding' || value === 'review' || value === 'default'
}

/** Return the active workflow definition: custom if configured, else the built-in default flow. */
export function resolveEffectiveWorkflow(config: WorkflowConfig): WorkflowDefinition {
  if (config.workflow && config.workflow.stages.length > 0) {
    return config.workflow
  }
  return DEFAULT_WORKFLOW_DEFINITION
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

function parseTicketPatterns(value: unknown): string[] | undefined {
  const patterns = parseStringList(value, 'ticketPatterns')
  if (!patterns) {
    return undefined
  }
  for (let i = 0; i < patterns.length; i += 1) {
    const pattern = patterns[i]!
    if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
      throw new Error(`ticketPatterns[${i}] exceeds ${MAX_REGEX_PATTERN_LENGTH} characters`)
    }
    try {
      const compiled = new RegExp(pattern, 'i')
      if (compiled.test('')) {
        throw new Error(`ticketPatterns[${i}] must not match empty strings`)
      }
    } catch (error) {
      throw new Error(`ticketPatterns[${i}] invalid regex: ${errorMessage(error)}`)
    }
  }
  return patterns
}

function parseWorkflowStage(value: unknown, index: number, seenIds: Set<string>): WorkflowStage {
  const prefix = `workflow.stages[${index}]`
  if (!isPlainObject(value)) {
    throw new Error(`${prefix} must be an object`)
  }
  const id = optionalNonEmptyString(value.id, `${prefix}.id`)
  if (!id) {
    throw new Error(`${prefix}.id must be a non-empty string`)
  }
  if (seenIds.has(id)) {
    throw new Error(`${prefix}.id "${id}" is duplicated`)
  }
  seenIds.add(id)
  const label = optionalNonEmptyString(value.label, `${prefix}.label`)
  if (!label) {
    throw new Error(`${prefix}.label must be a non-empty string`)
  }
  const description = optionalNonEmptyString(value.description, `${prefix}.description`)
  let modelRole: WorkflowStageModelRole | undefined
  if (value.modelRole !== undefined) {
    if (!isWorkflowStageModelRole(value.modelRole)) {
      throw new Error(`${prefix}.modelRole must be one of: coding, review, default`)
    }
    modelRole = value.modelRole
  }
  const requiresHumanGate = optionalBoolean(value.requiresHumanGate, `${prefix}.requiresHumanGate`)
  const checklist = parseStringList(value.checklist, `${prefix}.checklist`)
  const matchKeywords = parseStringList(value.matchKeywords, `${prefix}.matchKeywords`)
  return {
    id,
    label,
    ...(description ? { description } : {}),
    ...(modelRole ? { modelRole } : {}),
    ...(requiresHumanGate !== undefined ? { requiresHumanGate } : {}),
    ...(checklist ? { checklist } : {}),
    ...(matchKeywords ? { matchKeywords } : {})
  }
}

function parseWorkflowDefinition(value: unknown): WorkflowDefinition | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!isPlainObject(value)) {
    throw new Error('workflow must be an object')
  }
  const name = optionalNonEmptyString(value.name, 'workflow.name')
  if (!name) {
    throw new Error('workflow.name must be a non-empty string')
  }
  if (!Array.isArray(value.stages) || value.stages.length === 0) {
    throw new Error('workflow.stages must be a non-empty array')
  }
  const seenIds = new Set<string>()
  const stages = value.stages.map((stage, index) => parseWorkflowStage(stage, index, seenIds))
  return { name, stages }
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
    const ticketPatterns = parseTicketPatterns(parsed.ticketPatterns)
    const workflow = parseWorkflowDefinition(parsed.workflow)
    const checklist = parseStringList(parsed.checklist, 'checklist')
    const extraRules = parseStringList(parsed.extraRules, 'extraRules')
    return {
      ok: true,
      config: {
        ...(botFocusEnabled !== undefined ? { botFocusEnabled } : {}),
        notifications,
        ...(routing ? { routing } : {}),
        ...(ticketPatterns ? { ticketPatterns } : {}),
        ...(workflow ? { workflow } : {}),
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

function formatWorkflowStageStep(stage: WorkflowStage): string {
  const tags: string[] = []
  if (stage.modelRole && stage.modelRole !== 'default') {
    tags.push(stage.modelRole)
  }
  if (stage.requiresHumanGate) {
    tags.push('human-gate')
  }
  return tags.length > 0 ? `${stage.label} [${tags.join(', ')}]` : stage.label
}

/** Format user-configured local workflow stages, routing, checklist, and extra rules for bot preamble injection. */
export function formatWorkflowConfigPreambleSection(config: WorkflowConfig): string | null {
  const lines: string[] = []
  if (config.workflow && config.workflow.stages.length > 0) {
    const chain = config.workflow.stages.map(formatWorkflowStageStep).join(' -> ')
    lines.push(`- Workflow (${config.workflow.name}): ${chain}`)
    for (const stage of config.workflow.stages) {
      const details: string[] = []
      if (stage.description) {
        details.push(stage.description)
      }
      if (stage.requiresHumanGate) {
        details.push('pause for human approval before advancing')
      }
      if (stage.checklist && stage.checklist.length > 0) {
        details.push(`checklist: ${stage.checklist.join('; ')}`)
      }
      if (details.length > 0) {
        lines.push(`  - Stage ${stage.label}: ${details.join(' | ')}`)
      }
    }
  }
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
