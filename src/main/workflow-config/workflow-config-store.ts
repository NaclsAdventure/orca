import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import {
  DEFAULT_WORKFLOW_CONFIG,
  parseWorkflowConfigJson,
  SAMPLE_WORKFLOW_CONFIG,
  type WorkflowConfig,
  type WorkflowConfigReadResult,
  type WorkflowConfigSaveResult
} from '#shared/workflow-config/workflow-config-contract'

export const WORKFLOW_CONFIG_ENV = 'ORCA_WORKFLOW_CONFIG'

type CachedEntry = {
  mtimeMs: number
  size: number
  result: WorkflowConfigReadResult
}

const cacheByPath = new Map<string, CachedEntry>()
const writeChainByPath = new Map<string, Promise<unknown>>()

function serializeWriteForPath<T>(configPath: string, task: () => Promise<T>): Promise<T> {
  const prev = writeChainByPath.get(configPath) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(task)
  const tracked = next.finally(() => {
    if (writeChainByPath.get(configPath) === tracked) {
      writeChainByPath.delete(configPath)
    }
  })
  writeChainByPath.set(configPath, tracked)
  return next
}

export function resolveWorkflowConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[WORKFLOW_CONFIG_ENV]?.trim()
  return override || join(homedir(), '.orca', 'workflow-config.json')
}

function defaultMissingResult(path: string): WorkflowConfigReadResult {
  return {
    path,
    exists: false,
    config: {
      ...DEFAULT_WORKFLOW_CONFIG,
      notifications: { ...DEFAULT_WORKFLOW_CONFIG.notifications }
    },
    rawText: ''
  }
}

/** Async hot-reloading read using an `mtimeMs + size` stat cache (no file watcher, zero sync FS). */
export async function readWorkflowConfig(
  env: NodeJS.ProcessEnv = process.env
): Promise<WorkflowConfigReadResult> {
  const configPath = resolveWorkflowConfigPath(env)
  let info: { mtimeMs: number; size: number }
  try {
    const st = await stat(configPath)
    info = { mtimeMs: st.mtimeMs, size: st.size }
  } catch {
    cacheByPath.delete(configPath)
    return defaultMissingResult(configPath)
  }

  const cached = cacheByPath.get(configPath)
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return cached.result
  }

  let rawText: string
  try {
    rawText = await readFile(configPath, 'utf8')
  } catch (error) {
    const msg = `Could not read workflow config: ${errorMessage(error)}`
    console.warn(`[workflow-config] ${msg}`)
    const fallback: WorkflowConfigReadResult = {
      ...defaultMissingResult(configPath),
      exists: true,
      error: msg
    }
    cacheByPath.set(configPath, { ...info, result: fallback })
    return fallback
  }

  const parsed = parseWorkflowConfigJson(rawText)
  if (!parsed.ok) {
    console.warn(`[workflow-config] Ignoring invalid ${configPath}: ${parsed.error}`)
    const degraded: WorkflowConfigReadResult = {
      ...defaultMissingResult(configPath),
      exists: true,
      rawText,
      error: parsed.error
    }
    cacheByPath.set(configPath, { ...info, result: degraded })
    return degraded
  }

  const loaded: WorkflowConfigReadResult = {
    path: configPath,
    exists: true,
    config: parsed.config,
    rawText
  }
  cacheByPath.set(configPath, { ...info, result: loaded })
  return loaded
}

/** Non-blocking synchronous read of the last hot-loaded config snapshot (defaults if not yet loaded). */
export function getCachedWorkflowConfig(env: NodeJS.ProcessEnv = process.env): WorkflowConfig {
  const configPath = resolveWorkflowConfigPath(env)
  return cacheByPath.get(configPath)?.result.config ?? DEFAULT_WORKFLOW_CONFIG
}

/** Validate and atomically write raw JSON text to `~/.orca/workflow-config.json`, refreshing the cache immediately. */
export async function saveWorkflowConfigText(
  rawText: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<WorkflowConfigSaveResult> {
  const parsed = parseWorkflowConfigJson(rawText)
  if (!parsed.ok) {
    return { ok: false, error: parsed.error }
  }
  const configPath = resolveWorkflowConfigPath(env)
  const normalized = `${JSON.stringify(JSON.parse(rawText), null, 2)}\n`
  return serializeWriteForPath(configPath, async () => {
    const temp = `${configPath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await mkdir(dirname(configPath), { recursive: true })
      await writeFile(temp, normalized, 'utf8')
      await rename(temp, configPath)
      cacheByPath.delete(configPath)
      const state = await readWorkflowConfig(env)
      return { ok: true, state }
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      return { ok: false, error: `Failed to save workflow config: ${errorMessage(error)}` }
    }
  })
}

/** Atomically create a sample `~/.orca/workflow-config.json` only if absent (`wx`), never clobbering concurrent saves. */
export async function initSampleWorkflowConfig(
  env: NodeJS.ProcessEnv = process.env
): Promise<WorkflowConfigSaveResult> {
  const configPath = resolveWorkflowConfigPath(env)
  const sampleText = `${JSON.stringify(SAMPLE_WORKFLOW_CONFIG, null, 2)}\n`
  try {
    await mkdir(dirname(configPath), { recursive: true })
    await writeFile(configPath, sampleText, { encoding: 'utf8', flag: 'wx' })
    cacheByPath.delete(configPath)
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code !== 'EEXIST') {
      return { ok: false, error: `Failed to initialize workflow config: ${errorMessage(error)}` }
    }
  }
  const state = await readWorkflowConfig(env)
  return { ok: true, state }
}

export function resetWorkflowConfigCacheForTests(): void {
  cacheByPath.clear()
}
