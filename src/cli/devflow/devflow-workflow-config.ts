import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import {
  parseWorkflowConfigJson,
  type WorkflowConfig
} from '#shared/workflow-config/workflow-config-contract'
import { RuntimeClientError } from '../runtime/connection/types'

export const CLI_WORKFLOW_CONFIG_ENV = 'ORCA_WORKFLOW_CONFIG'

const FORBIDDEN_PATCH_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export type ApplyWorkflowConfigPatchResult = {
  ok: true
  dryRun: boolean
  path: string
  existed: boolean
  changed: boolean
  config: WorkflowConfig
  mergedJson: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function resolveCliWorkflowConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[CLI_WORKFLOW_CONFIG_ENV]?.trim()
  return override || join(homedir(), '.orca', 'workflow-config.json')
}

/**
 * Recursively merge a JSON patch object onto a base object (RFC 7396 merge semantics):
 * - Nested plain objects merge recursively so unknown keys inside root and nested objects (e.g. `workflow`) are preserved.
 * - Explicit `null` deletes the target key.
 * - Arrays and primitives replace the target value.
 */
export function deepMergeWorkflowConfigPatch(
  base: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [key, patchValue] of Object.entries(patch)) {
    if (FORBIDDEN_PATCH_KEYS.has(key)) {
      throw new RuntimeClientError('invalid_argument', `Disallowed patch key: ${key}`)
    }
    if (patchValue === null) {
      delete out[key]
      continue
    }
    if (patchValue === undefined) {
      continue
    }
    const existingValue = out[key]
    if (isPlainObject(existingValue) && isPlainObject(patchValue)) {
      out[key] = deepMergeWorkflowConfigPatch(existingValue, patchValue)
      continue
    }
    out[key] = isPlainObject(patchValue) ? deepMergeWorkflowConfigPatch({}, patchValue) : patchValue
  }
  return out
}

function parsePlainJsonObject(raw: string, label: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${label} is not valid JSON: ${errorMessage(error)}`
    )
  }
  if (!isPlainObject(parsed)) {
    throw new RuntimeClientError('invalid_argument', `${label} root must be a JSON object`)
  }
  return parsed
}

/** Read, deep-merge, strictly validate, and atomically apply a JSON patch to `~/.orca/workflow-config.json`. */
export async function applyWorkflowConfigPatch(options: {
  patchFile: string
  cwd: string
  dryRun?: boolean
  env?: NodeJS.ProcessEnv
}): Promise<ApplyWorkflowConfigPatchResult> {
  const patchPath = resolve(options.cwd, options.patchFile)
  let rawPatch: string
  try {
    rawPatch = await readFile(patchPath, 'utf8')
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Could not read patch file "${patchPath}": ${errorMessage(error)}`
    )
  }
  const patchObj = parsePlainJsonObject(rawPatch, 'Patch file')

  const configPath = resolveCliWorkflowConfigPath(options.env)
  let existed = false
  let existingRaw = ''
  let baseObj: Record<string, unknown> = {}
  try {
    existingRaw = await readFile(configPath, 'utf8')
    existed = true
    baseObj = parsePlainJsonObject(existingRaw, `Existing workflow config (${configPath})`)
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') {
      if (error instanceof RuntimeClientError) {
        throw error
      }
      throw new RuntimeClientError(
        'internal_error',
        `Could not read existing workflow config: ${errorMessage(error)}`
      )
    }
  }

  const mergedObj = deepMergeWorkflowConfigPatch(baseObj, patchObj)
  const mergedJson = `${JSON.stringify(mergedObj, null, 2)}\n`
  const validated = parseWorkflowConfigJson(mergedJson)
  if (!validated.ok) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Merged workflow config failed validation: ${validated.error}`
    )
  }

  const changed = !existed || existingRaw !== mergedJson
  const dryRun = options.dryRun === true

  if (!dryRun) {
    const temp = `${configPath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await mkdir(dirname(configPath), { recursive: true })
      await writeFile(temp, mergedJson, 'utf8')
      await rename(temp, configPath)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw new RuntimeClientError(
        'internal_error',
        `Failed to write workflow config: ${errorMessage(error)}`
      )
    }
  }

  return {
    ok: true,
    dryRun,
    path: configPath,
    existed,
    changed,
    config: validated.config,
    mergedJson
  }
}
