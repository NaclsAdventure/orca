import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PANEL_ONLY, spec } from './plugin-host-method-spec'

export const PLUGIN_WORKFLOW_SNAPSHOT_VERSION = 1 as const
export const PLUGIN_WORKFLOW_ITEMS_LIMIT = 80
export const PLUGIN_WORKFLOW_WORKERS_LIMIT = 80
export const PLUGIN_WORKFLOW_ITEM_LINKS_LIMIT = 16
export const PLUGIN_WORKFLOW_STAGES_LIMIT = 20
export const PLUGIN_WORKFLOW_TICKET_PATTERNS_LIMIT = 20
export const PLUGIN_WORKFLOW_STAGE_KEYWORDS_LIMIT = 20
export const PLUGIN_WORKFLOW_UNAVAILABLE_SOURCES_LIMIT = 20
export const PLUGIN_WORKFLOW_TITLE_MAX = 200
export const PLUGIN_WORKFLOW_GIST_MAX = 240
export const PLUGIN_WORKFLOW_LABEL_MAX = 120
export const PLUGIN_WORKFLOW_ID_MAX = 256
export const PLUGIN_WORKFLOW_PATTERN_MAX = 200

const workflowStageSummarySchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1).max(PLUGIN_WORKFLOW_LABEL_MAX),
    label: z.string().min(1).max(PLUGIN_WORKFLOW_LABEL_MAX),
    description: z.string().max(PLUGIN_WORKFLOW_GIST_MAX).nullable(),
    modelRole: z.enum(['coding', 'review', 'default']),
    requiresHumanGate: z.boolean(),
    checklistCount: z.number().int().min(0),
    matchKeywords: z
      .array(z.string().min(1).max(PLUGIN_WORKFLOW_LABEL_MAX))
      .max(PLUGIN_WORKFLOW_STAGE_KEYWORDS_LIMIT)
  })
)

const workflowSummarySchema = lazyZodSchema(() =>
  z.object({
    name: z.string().min(1).max(PLUGIN_WORKFLOW_LABEL_MAX),
    isCustom: z.boolean(),
    stages: z.array(workflowStageSummarySchema).max(PLUGIN_WORKFLOW_STAGES_LIMIT),
    ticketPatterns: z
      .array(z.string().min(1).max(PLUGIN_WORKFLOW_PATTERN_MAX))
      .max(PLUGIN_WORKFLOW_TICKET_PATTERNS_LIMIT)
  })
)

const workflowItemLinkSchema = lazyZodSchema(() =>
  z.object({
    kind: z.enum(['dispatch', 'pr', 'url', 'file', 'automation']),
    ref: z.string().min(1).max(PLUGIN_WORKFLOW_ID_MAX),
    latest: z.string().min(1).max(PLUGIN_WORKFLOW_ID_MAX).nullable().optional()
  })
)

const workflowSnapshotItemSchema = lazyZodSchema(() =>
  z.object({
    uid: z.string().min(1).max(PLUGIN_WORKFLOW_ID_MAX),
    number: z.number().int().min(0),
    title: z.string().max(PLUGIN_WORKFLOW_TITLE_MAX),
    status: z.enum(['needs_you', 'working', 'waiting', 'planned']),
    botId: z.string().min(1).max(PLUGIN_WORKFLOW_ID_MAX),
    botName: z.string().max(PLUGIN_WORKFLOW_LABEL_MAX),
    chatId: z.string().max(PLUGIN_WORKFLOW_ID_MAX),
    chatTitle: z.string().max(PLUGIN_WORKFLOW_TITLE_MAX).nullable(),
    questionGist: z.string().max(PLUGIN_WORKFLOW_GIST_MAX).nullable(),
    updatedAt: z.number().finite(),
    links: z.array(workflowItemLinkSchema).max(PLUGIN_WORKFLOW_ITEM_LINKS_LIMIT)
  })
)

const workflowSnapshotWorkerSchema = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().min(1).max(PLUGIN_WORKFLOW_ID_MAX),
    taskId: z.string().max(PLUGIN_WORKFLOW_ID_MAX).nullable(),
    botId: z.string().min(1).max(PLUGIN_WORKFLOW_ID_MAX).nullable().optional(),
    title: z.string().max(PLUGIN_WORKFLOW_TITLE_MAX),
    state: z.enum(['working', 'completed', 'failed', 'stopped', 'unverifiable', 'unknown']),
    agent: z.string().max(PLUGIN_WORKFLOW_LABEL_MAX).nullable(),
    model: z.string().max(PLUGIN_WORKFLOW_LABEL_MAX).nullable(),
    workspace: z.string().max(PLUGIN_WORKFLOW_TITLE_MAX).nullable(),
    linkedItemNumber: z.number().int().min(0).nullable(),
    startedAt: z.number().finite().nullable(),
    settledAt: z.number().finite().nullable(),
    progressNote: z.string().max(PLUGIN_WORKFLOW_GIST_MAX).nullable()
  })
)

const workflowUnavailableSourceSchema = lazyZodSchema(() =>
  z.object({
    source: z.enum(['bot-records', 'bot-items', 'bot-workers', 'workflow-config']),
    targetId: z.string().max(PLUGIN_WORKFLOW_ID_MAX).nullable(),
    reason: z.string().min(1).max(PLUGIN_WORKFLOW_LABEL_MAX)
  })
)

const workflowReadSnapshotParams = lazyZodSchema(() => z.strictObject({}).optional())

export const workflowReadSnapshotResult = lazyZodSchema(() =>
  z.object({
    version: z.literal(PLUGIN_WORKFLOW_SNAPSHOT_VERSION),
    generatedAt: z.number().finite(),
    scope: z.literal('local-host'),
    workflowSummary: workflowSummarySchema,
    items: z.array(workflowSnapshotItemSchema).max(PLUGIN_WORKFLOW_ITEMS_LIMIT),
    workers: z.array(workflowSnapshotWorkerSchema).max(PLUGIN_WORKFLOW_WORKERS_LIMIT),
    partial: z.boolean(),
    truncated: z.boolean(),
    unavailableSources: z
      .array(workflowUnavailableSourceSchema)
      .max(PLUGIN_WORKFLOW_UNAVAILABLE_SOURCES_LIMIT)
      .optional()
  })
)

export type PluginWorkflowStageSummary = z.output<typeof workflowStageSummarySchema>
export type PluginWorkflowSummary = z.output<typeof workflowSummarySchema>
export type PluginWorkflowItemLink = z.output<typeof workflowItemLinkSchema>
export type PluginWorkflowSnapshotItem = z.output<typeof workflowSnapshotItemSchema>
export type PluginWorkflowSnapshotWorker = z.output<typeof workflowSnapshotWorkerSchema>
export type PluginWorkflowUnavailableSource = z.output<typeof workflowUnavailableSourceSchema>
export type PluginWorkflowSnapshot = z.output<typeof workflowReadSnapshotResult>

/** Panel-only read-only workflow snapshot facade; spread into PLUGIN_HOST_API.
 *  Stays on host API minor 10 (avoiding collision with upstream 1.11); plugins probe via `host.has('workflow.readSnapshot')`. */
export const PLUGIN_WORKFLOW_METHODS_API = {
  'workflow.readSnapshot': spec({
    summary:
      'Read-only, bounded projection of the local workflow summary, unsnoozed open bot items, and recent bot workers. Probe availability with `orca.host.has("workflow.readSnapshot")`.',
    since: 10,
    scope: 'desktop',
    capability: 'workflow:read',
    mutation: false,
    surfaces: PANEL_ONLY,
    params: workflowReadSnapshotParams,
    result: workflowReadSnapshotResult
  })
}
