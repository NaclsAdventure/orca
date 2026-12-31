import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyWorkflowConfigPatch,
  CLI_WORKFLOW_CONFIG_ENV,
  deepMergeWorkflowConfigPatch
} from './devflow-workflow-config'

let dir = ''
let configPath = ''
let patchPath = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-devflow-wf-patch-'))
  configPath = join(dir, 'workflow-config.json')
  patchPath = join(dir, 'patch.json')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('devflow workflow-config apply-patch', () => {
  it('deep-merges nested objects while preserving unknown keys at root and inside workflow', async () => {
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          botFocusEnabled: true,
          unknownRootMeta: { owner: 'local' },
          routing: {
            coding: { agent: 'codex', effort: 'high' },
            customRoutingMeta: 'keep-routing'
          },
          workflow: {
            name: 'Old Flow',
            customWorkflowMeta: { version: 2 },
            stages: [{ id: 'plan', label: 'Plan' }]
          }
        },
        null,
        2
      ),
      'utf8'
    )
    writeFileSync(
      patchPath,
      JSON.stringify({
        routing: { review: { agent: 'claude', effort: 'high' } },
        workflow: {
          name: 'Updated Flow',
          stages: [
            { id: 'plan', label: 'Plan' },
            { id: 'build', label: 'Build', modelRole: 'coding' }
          ]
        },
        ticketPatterns: ['\\bPROJ-\\d+\\b']
      }),
      'utf8'
    )

    const res = await applyWorkflowConfigPatch({
      patchFile: patchPath,
      cwd: dir,
      env: { [CLI_WORKFLOW_CONFIG_ENV]: configPath }
    })

    expect(res.ok).toBe(true)
    expect(res.dryRun).toBe(false)
    expect(res.existed).toBe(true)
    expect(res.changed).toBe(true)
    expect(res.config.workflow?.name).toBe('Updated Flow')
    expect(res.config.routing?.coding?.agent).toBe('codex')
    expect(res.config.routing?.review?.agent).toBe('claude')

    const onDisk: unknown = JSON.parse(readFileSync(configPath, 'utf8'))
    expect(onDisk).toMatchObject({
      unknownRootMeta: { owner: 'local' },
      routing: {
        coding: { agent: 'codex', effort: 'high' },
        review: { agent: 'claude', effort: 'high' },
        customRoutingMeta: 'keep-routing'
      },
      workflow: {
        name: 'Updated Flow',
        customWorkflowMeta: { version: 2 }
      },
      ticketPatterns: ['\\bPROJ-\\d+\\b']
    })
  })

  it('supports --dry-run preview without creating or modifying the target file, and starts from {} when absent', async () => {
    writeFileSync(
      patchPath,
      JSON.stringify({
        notifications: { enabled: true, onWorkerDone: false },
        extraRules: ['Keep diffs small']
      }),
      'utf8'
    )

    const dry = await applyWorkflowConfigPatch({
      patchFile: patchPath,
      cwd: dir,
      dryRun: true,
      env: { [CLI_WORKFLOW_CONFIG_ENV]: configPath }
    })
    expect(dry.dryRun).toBe(true)
    expect(dry.existed).toBe(false)
    expect(dry.changed).toBe(true)
    expect(dry.config.extraRules).toEqual(['Keep diffs small'])
    expect(() => readFileSync(configPath, 'utf8')).toThrow()

    const applied = await applyWorkflowConfigPatch({
      patchFile: patchPath,
      cwd: dir,
      dryRun: false,
      env: { [CLI_WORKFLOW_CONFIG_ENV]: configPath }
    })
    expect(applied.dryRun).toBe(false)
    expect(readFileSync(configPath, 'utf8')).toBe(applied.mergedJson)
  })

  it('deletes optional keys on explicit null and rejects invalid merged configs or prototype keys', async () => {
    const merged = deepMergeWorkflowConfigPatch(
      { botFocusEnabled: true, keepMe: 1 },
      { botFocusEnabled: null }
    )
    expect(merged).toEqual({ keepMe: 1 })

    expect(() =>
      deepMergeWorkflowConfigPatch({}, JSON.parse('{"__proto__": {"polluted": true}}'))
    ).toThrow(/Disallowed patch key/i)

    writeFileSync(configPath, '{"extraRules": ["Original"]}\n', 'utf8')
    writeFileSync(patchPath, JSON.stringify({ ticketPatterns: ['[bad-regex'] }), 'utf8')

    await expect(
      applyWorkflowConfigPatch({
        patchFile: patchPath,
        cwd: dir,
        env: { [CLI_WORKFLOW_CONFIG_ENV]: configPath }
      })
    ).rejects.toThrow(/failed validation/i)
    // Original file on disk remains untouched after validation failure.
    expect(readFileSync(configPath, 'utf8')).toBe('{"extraRules": ["Original"]}\n')
  })
})
