import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_WORKFLOW_CONFIG,
  DEFAULT_WORKFLOW_DEFINITION,
  formatWorkflowConfigPreambleSection,
  parseWorkflowConfigJson,
  resolveEffectiveWorkflow
} from '#shared/workflow-config/workflow-config-contract'
import { botFocusEnabled, BOT_FOCUS_ENV } from '../bots/focus/bot-focus-rules'
import { botRulesBlock, botRulesCacheSizeForTests } from '../bots/turns/bot-preamble'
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

  it('overwrites the preamble cache slot in place on hot-reloaded local rules without growing cache size', async () => {
    const prevEnv = process.env[WORKFLOW_CONFIG_ENV]
    process.env[WORKFLOW_CONFIG_ENV] = configPath
    try {
      await saveWorkflowConfigText(JSON.stringify({ extraRules: ['Rule v1'] }))
      const first = botRulesBlock('claude')
      expect(first).toContain('Local rule: Rule v1')
      const baseSize = botRulesCacheSizeForTests()

      for (let i = 2; i <= 6; i += 1) {
        await saveWorkflowConfigText(JSON.stringify({ extraRules: [`Rule v${i}`] }))
        const block = botRulesBlock('claude')
        expect(block).toContain(`Local rule: Rule v${i}`)
        expect(block).not.toContain(`Local rule: Rule v${i - 1}`)
      }
      expect(botRulesCacheSizeForTests()).toBe(baseSize)
    } finally {
      if (prevEnv === undefined) {
        delete process.env[WORKFLOW_CONFIG_ENV]
      } else {
        process.env[WORKFLOW_CONFIG_ENV] = prevEnv
      }
      resetWorkflowConfigCacheForTests()
    }
  })

  it('uses exclusive creation on init and unique temp files on concurrent saves without clobbering', async () => {
    const env = { [WORKFLOW_CONFIG_ENV]: configPath }
    const custom = JSON.stringify({ extraRules: ['Custom user rule'] })
    const saved = await saveWorkflowConfigText(custom, env)
    expect(saved.ok).toBe(true)

    // Exclusive init (`wx`) sees EEXIST and returns the existing custom config intact.
    const initAfterSave = await initSampleWorkflowConfig(env)
    expect(initAfterSave.ok).toBe(true)
    if (initAfterSave.ok) {
      expect(initAfterSave.state.config.extraRules).toEqual(['Custom user rule'])
    }

    // Concurrent saves use unique random temp filenames and never collide on temp path.
    const concurrent = await Promise.all([
      saveWorkflowConfigText(JSON.stringify({ extraRules: ['Concurrent A'] }), env),
      saveWorkflowConfigText(JSON.stringify({ extraRules: ['Concurrent B'] }), env),
      saveWorkflowConfigText(JSON.stringify({ extraRules: ['Concurrent C'] }), env)
    ])
    expect(concurrent.every((res) => res.ok)).toBe(true)
    const finalState = await readWorkflowConfig(env)
    expect(finalState.error).toBeUndefined()
    expect(finalState.config.extraRules).toHaveLength(1)
  })

  it('validates ticketPatterns and workflow stages backward-compatibly and falls back to default workflow', () => {
    const legacy = parseWorkflowConfigJson(
      JSON.stringify({
        botFocusEnabled: true,
        notifications: { enabled: true, onNeedsYou: true, onWorkerDone: false }
      })
    )
    expect(legacy.ok).toBe(true)
    if (legacy.ok) {
      expect(legacy.config.workflow).toBeUndefined()
      expect(legacy.config.ticketPatterns).toBeUndefined()
      expect(resolveEffectiveWorkflow(legacy.config)).toEqual(DEFAULT_WORKFLOW_DEFINITION)
    }

    const valid = parseWorkflowConfigJson(
      JSON.stringify({
        ticketPatterns: ['\\bREQ-\\d{3,6}\\b'],
        workflow: {
          name: 'Fast Flow',
          stages: [
            { id: 'build', label: 'Build', modelRole: 'coding', checklist: ['Run unit tests'] },
            { id: 'gate', label: 'Gate', modelRole: 'review', requiresHumanGate: true }
          ]
        }
      })
    )
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.config.ticketPatterns).toEqual(['\\bREQ-\\d{3,6}\\b'])
      expect(resolveEffectiveWorkflow(valid.config).name).toBe('Fast Flow')
    }

    expect(parseWorkflowConfigJson(JSON.stringify({ ticketPatterns: ['[unclosed'] })).ok).toBe(
      false
    )
    expect(parseWorkflowConfigJson(JSON.stringify({ ticketPatterns: ['.*'] })).ok).toBe(false)
    expect(
      parseWorkflowConfigJson(
        JSON.stringify({
          workflow: {
            name: 'Dupes',
            stages: [
              { id: 'same', label: 'One' },
              { id: 'same', label: 'Two' }
            ]
          }
        })
      ).ok
    ).toBe(false)
  })

  it('hot-reloads customized workflow stages directly into bot-preamble rules', async () => {
    const prevEnv = process.env[WORKFLOW_CONFIG_ENV]
    process.env[WORKFLOW_CONFIG_ENV] = configPath
    try {
      const saved = await saveWorkflowConfigText(
        JSON.stringify({
          ticketPatterns: ['\\bTASK-\\d+\\b'],
          workflow: {
            name: 'Release Train',
            stages: [
              { id: 'plan', label: 'Plan', description: 'Outline approach' },
              { id: 'code', label: 'Code', modelRole: 'coding', checklist: ['Run typecheck'] },
              { id: 'gate', label: 'Ship Gate', modelRole: 'review', requiresHumanGate: true }
            ]
          }
        })
      )
      expect(saved.ok).toBe(true)
      const block = botRulesBlock('codex')
      expect(block).toContain(
        'Workflow (Release Train): Plan -> Code [coding] -> Ship Gate [review, human-gate]'
      )
      expect(block).toContain('Stage Code: checklist: Run typecheck')
      expect(block).toContain('Stage Ship Gate: pause for human approval before advancing')
    } finally {
      if (prevEnv === undefined) {
        delete process.env[WORKFLOW_CONFIG_ENV]
      } else {
        process.env[WORKFLOW_CONFIG_ENV] = prevEnv
      }
      resetWorkflowConfigCacheForTests()
    }
  })
})
