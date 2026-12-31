import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_WORKFLOW_CONFIG,
  formatWorkflowConfigPreambleSection
} from '#shared/workflow-config/workflow-config-contract'
import { botFocusEnabled, BOT_FOCUS_ENV } from '../bots/focus/bot-focus-rules'
import {
  getCachedWorkflowConfig,
  initSampleWorkflowConfig,
  readWorkflowConfig,
  resetWorkflowConfigCacheForTests,
  saveWorkflowConfigText,
  WORKFLOW_CONFIG_ENV
} from './workflow-config-store'

let dir = ''
let configPath = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-workflow-config-'))
  configPath = join(dir, 'workflow-config.json')
  resetWorkflowConfigCacheForTests()
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('workflow-config store', () => {
  it('returns defaults when file is missing and initializes a clean generic sample', async () => {
    const env = { [WORKFLOW_CONFIG_ENV]: configPath }
    const missing = await readWorkflowConfig(env)
    expect(missing.exists).toBe(false)
    expect(missing.config).toEqual(DEFAULT_WORKFLOW_CONFIG)

    const initialized = await initSampleWorkflowConfig(env)
    expect(initialized.ok).toBe(true)
    if (initialized.ok) {
      expect(initialized.state.exists).toBe(true)
      expect(initialized.state.config.routing?.coding?.agent).toBe('codex')
      expect(getCachedWorkflowConfig(env).routing?.review?.agent).toBe('claude')
    }
  })

  it('hot-reloads immediately when mtime/size changes and safely degrades on corrupt JSON', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const env = { [WORKFLOW_CONFIG_ENV]: configPath }

    const saved = await saveWorkflowConfigText(
      JSON.stringify({
        botFocusEnabled: false,
        notifications: { enabled: true, onNeedsYou: true, onWorkerDone: false },
        routing: { coding: { agent: 'codex', model: 'gpt-5', effort: 'high' } },
        checklist: ['Run tests first'],
        extraRules: ['Always summarize diffs']
      }),
      env
    )
    expect(saved.ok).toBe(true)

    const first = await readWorkflowConfig(env)
    expect(first.config.botFocusEnabled).toBe(false)
    expect(first.config.notifications.onWorkerDone).toBe(false)
    expect(first.config.notifications.onWorkerFailed).toBe(true)
    expect(formatWorkflowConfigPreambleSection(first.config)).toContain(
      'Routing (coding: agent=codex, model=gpt-5, effort=high)'
    )
    expect(formatWorkflowConfigPreambleSection(first.config)).toContain(
      'Checklist: Run tests first'
    )
    expect(formatWorkflowConfigPreambleSection(first.config)).toContain(
      'Local rule: Always summarize diffs'
    )

    // Corrupt JSON on disk -> degrades cleanly to defaults with error, never throws.
    writeFileSync(configPath, '{ broken json', 'utf8')
    const degraded = await readWorkflowConfig(env)
    expect(degraded.exists).toBe(true)
    expect(degraded.error).toMatch(/Invalid JSON/i)
    expect(degraded.config).toEqual(DEFAULT_WORKFLOW_CONFIG)
    expect(warn).toHaveBeenCalled()
  })

  it('keeps ORCA_BOT_FOCUS env var higher priority than local workflow-config botFocusEnabled', () => {
    expect(botFocusEnabled({}, false)).toBe(false)
    expect(botFocusEnabled({}, true)).toBe(true)
    expect(botFocusEnabled({ [BOT_FOCUS_ENV]: '1' }, false)).toBe(true)
    expect(botFocusEnabled({ [BOT_FOCUS_ENV]: '0' }, true)).toBe(false)
  })
})
