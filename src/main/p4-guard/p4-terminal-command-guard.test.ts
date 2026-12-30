import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { VcsCommandRunner } from '#shared/p4-guard/p4-workspace-detect'
import { assertP4TerminalCommandAllowed } from './p4-terminal-command-guard'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-p4-term-guard-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('assertP4TerminalCommandAllowed', () => {
  it('short-circuits ordinary commands without probing VCS', async () => {
    let probed = false
    const runner: VcsCommandRunner = async () => {
      probed = true
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    await assertP4TerminalCommandAllowed('pnpm test && echo ok', { cwd: root }, runner)
    await assertP4TerminalCommandAllowed('p4 edit -c 1042 src/a.cpp', { cwd: root }, runner)
    expect(probed).toBe(false)
  })

  it('blocks git, unauthorized p4 submit, and default-CL p4 writes inside a Perforce workspace', async () => {
    const p4Runner: VcsCommandRunner = async (_cmd, args) => {
      if (args.includes('info')) {
        return {
          exitCode: 0,
          stdout: `User name: dev\nClient name: ws_dev\nClient root: ${root}\n`,
          stderr: ''
        }
      }
      return { exitCode: 1, stdout: '', stderr: '' }
    }

    await expect(
      assertP4TerminalCommandAllowed('git status', { cwd: root }, p4Runner)
    ).rejects.toThrow(/p4_no_git/i)
    await expect(
      assertP4TerminalCommandAllowed(['p4', 'edit', 'src/a.cpp'], { cwd: root }, p4Runner)
    ).rejects.toThrow(/p4_write_requires_numbered_cl/i)
    await expect(
      assertP4TerminalCommandAllowed('p4 submit -c 1042', { cwd: root }, p4Runner)
    ).rejects.toThrow(/p4_no_unauthorized_submit/i)
  })

  it('allows git inside a Git workspace and still blocks p4 submit on unknown probe failures', async () => {
    const gitWs = join(root, 'git-ws')
    mkdirSync(join(gitWs, '.git'), { recursive: true })
    await expect(
      assertP4TerminalCommandAllowed('git status', { cwd: gitWs })
    ).resolves.toBeUndefined()

    const failingRunner: VcsCommandRunner = async () => ({
      exitCode: 124,
      stdout: '',
      stderr: 'p4 timed out',
      timedOut: true
    })
    await expect(
      assertP4TerminalCommandAllowed('p4 submit -c 1042', { cwd: root }, failingRunner)
    ).rejects.toThrow(/p4_no_unauthorized_submit/i)
  })
})
