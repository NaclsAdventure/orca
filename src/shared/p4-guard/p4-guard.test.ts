import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildP4WorkerGuardNote,
  evaluateP4ArgvGuard,
  evaluateP4CommandGuard
} from './p4-command-guard'
import { detectWorkspaceVcs, isP4Workspace, type VcsCommandRunner } from './p4-workspace-detect'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-p4-guard-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('Perforce command safety guard & workspace detection', () => {
  it('detects nested Perforce checkouts inside an ancestor Git repo without spawning git', async () => {
    mkdirSync(join(root, '.git'))
    const p4Root = join(root, 'p4-client')
    const p4Sub = join(p4Root, 'Source', 'Core')
    mkdirSync(p4Sub, { recursive: true })

    const runner: VcsCommandRunner = async (command, args) => {
      if (command === 'git') {
        throw new Error('git must never be executed')
      }
      if (args.includes('info')) {
        return {
          exitCode: 0,
          stdout: `User name: dev\nClient name: ws_dev\nClient root: ${p4Root}\n`,
          stderr: ''
        }
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected' }
    }

    expect(await isP4Workspace(p4Sub, runner)).toBe(true)
    expect(await isP4Workspace(root, runner)).toBe(false)
  })

  it('blocks git commands including value-taking wrapper options and nested shell invocations', () => {
    for (const cmd of [
      'git status',
      'p4 info && git diff',
      'echo ok; /usr/bin/git log -1',
      'env FOO=1 C:\\Git\\bin\\git.exe status',
      'env -u GIT_DIR git status',
      'env -C /tmp git diff',
      'sudo -u build git log -1',
      'timeout -s KILL 10 git status',
      'cmd /d /s /c "git status"',
      'bash -c "p4 info && git status"'
    ]) {
      expect(evaluateP4CommandGuard({ command: cmd, isP4Workspace: true })).toMatchObject({
        allowed: false,
        code: 'p4_no_git'
      })
    }
    expect(evaluateP4CommandGuard({ command: 'git status', isP4Workspace: false })).toEqual({
      allowed: true
    })
  })

  it('distinguishes abnormal p4 info failure as unknown and still blocks p4 submit', async () => {
    const failedRunner: VcsCommandRunner = async () => ({
      exitCode: 124,
      stdout: '',
      stderr: 'p4 timed out',
      timedOut: true
    })
    const detected = await detectWorkspaceVcs(root, 'auto', failedRunner)
    expect(detected).toEqual({ vcs: 'unknown', probeError: 'p4 timed out' })

    expect(
      evaluateP4CommandGuard({
        command: 'p4 submit -c 1042',
        isP4Workspace: false,
        vcs: 'unknown'
      })
    ).toMatchObject({ allowed: false, code: 'p4_no_unauthorized_submit' })

    expect(
      evaluateP4CommandGuard({
        command: 'p4 info',
        isP4Workspace: false,
        vcs: 'unknown'
      })
    ).toMatchObject({ allowed: true, warning: expect.stringContaining('vcs=unknown') })

    const missingP4: VcsCommandRunner = async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'spawn p4 ENOENT',
      spawnErrorCode: 'ENOENT'
    })
    expect(await detectWorkspaceVcs(root, 'auto', missingP4)).toEqual({ vcs: 'none' })
  })

  it('blocks unauthorized p4 submit and allows only when explicitly authorized', () => {
    expect(
      evaluateP4CommandGuard({ command: 'p4 -d /ws submit -c 1042', isP4Workspace: true })
    ).toMatchObject({
      allowed: false,
      code: 'p4_no_unauthorized_submit'
    })
    expect(
      evaluateP4CommandGuard({
        command: 'p4 -d /ws submit -c 1042',
        isP4Workspace: true,
        allowSubmit: true
      })
    ).toEqual({ allowed: true })
  })

  it('requires numbered -c <CL> on p4 write commands and rejects missing or default CL (even with global -c client)', () => {
    for (const blocked of [
      'p4 edit src/main.cpp',
      'p4 add src/new.cpp',
      'p4 delete src/old.cpp',
      'p4 move src/a.cpp src/b.cpp',
      'p4 reconcile',
      'p4 edit -c default src/main.cpp',
      'p4 -c ws_client edit src/main.cpp',
      'p4 -d /ws -u alice -c 123 edit src/main.cpp'
    ]) {
      expect(evaluateP4CommandGuard({ command: blocked, isP4Workspace: true })).toMatchObject({
        allowed: false,
        code: 'p4_write_requires_numbered_cl'
      })
    }

    for (const allowed of [
      'p4 info',
      'p4 -ztag opened',
      'p4 diff -du',
      'p4 describe 1042',
      'p4 resolve -n',
      'p4 change -i',
      'p4 edit -c 1042 src/main.cpp',
      'p4 -d "D:\\My WS" -c ws_client add -c 9001 src/new.h',
      'p4 -d /ws -u alice -c 123 edit -c 456 src/main.cpp',
      'p4 reconcile -c1042 ./Source/...'
    ]) {
      expect(evaluateP4CommandGuard({ command: allowed, isP4Workspace: true })).toEqual({
        allowed: true
      })
    }
  })

  it('guards tokenized argv directly and builds concise worker guard instructions', () => {
    expect(evaluateP4ArgvGuard('p4', ['-d', 'D:\\My Workspace', 'diff', '-du'])).toEqual({
      allowed: true
    })
    expect(evaluateP4ArgvGuard('p4', ['-d', 'D:\\My Workspace', 'edit', 'a.cpp'])).toMatchObject({
      allowed: false,
      code: 'p4_write_requires_numbered_cl'
    })
    const note = buildP4WorkerGuardNote('D:\\P4\\Client')
    expect(note).toContain('D:\\P4\\Client')
    expect(note).toContain('p4 submit')
    expect(note).toContain('-c <CL>')
  })
})
