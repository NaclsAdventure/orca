import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_PEEK_MAX_BYTES,
  MAX_PEEK_MAX_BYTES,
  parsePeekMaxBytes,
  runDevflowPeek
} from './devflow-peek'
import type { VcsCommandRunner } from './devflow-peek-vcs'

let root = ''
let outsideFile = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-devflow-peek-'))
  outsideFile = join(tmpdir(), `orca-devflow-outside-${Date.now()}.txt`)
  writeFileSync(outsideFile, 'secret outside\n', 'utf8')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outsideFile, { force: true })
})

describe('devflow peek', () => {
  it('detects Perforce without ever executing git, groups opened files by CL, flags default CL pollution and conflicts, and scopes p4 diff -du to CL files', async () => {
    const invoked: { cmd: string; args: readonly string[] }[] = []
    const runner: VcsCommandRunner = async (command, args) => {
      invoked.push({ cmd: command, args })
      if (command === 'git') {
        throw new Error('git must never be executed in a Perforce workspace')
      }
      if (args.includes('info')) {
        return {
          exitCode: 0,
          stdout: [
            'User name: alice',
            'Client name: ws_main',
            `Client root: ${root}`,
            'Server address: perforce.local:1666'
          ].join('\n'),
          stderr: ''
        }
      }
      if (args.includes('opened') && args.includes('-c') && args.includes('1042')) {
        return {
          exitCode: 0,
          stdout: [
            '... depotFile //depot/app/a.cpp',
            '... clientFile //ws_main/app/a.cpp',
            '... rev 3',
            '... action edit',
            '... change 1042',
            '... type text'
          ].join('\n'),
          stderr: ''
        }
      }
      if (args.includes('opened')) {
        return {
          exitCode: 0,
          stdout: [
            '... depotFile //depot/app/dirty.cpp',
            '... clientFile //ws_main/app/dirty.cpp',
            '... rev 1',
            '... action edit',
            '... change default',
            '... type text',
            '',
            '... depotFile //depot/app/a.cpp',
            '... clientFile //ws_main/app/a.cpp',
            '... rev 3',
            '... action edit',
            '... change 1042',
            '... type text'
          ].join('\n'),
          stderr: ''
        }
      }
      if (args.includes('resolve')) {
        return {
          exitCode: 0,
          stdout: '//ws_main/app/a.cpp - merging //depot/app/a.cpp#4\n',
          stderr: ''
        }
      }
      if (args.includes('diff')) {
        return {
          exitCode: 0,
          stdout: '==== //depot/app/a.cpp#3 ====\n@@ -1 +1 @@\n-old\n+new\n',
          stderr: ''
        }
      }
      return { exitCode: 1, stdout: '', stderr: `unexpected args: ${args.join(' ')}` }
    }

    const { payload } = await runDevflowPeek(
      {
        worktreeRoot: root,
        vcs: 'auto',
        status: true,
        diff: true,
        cl: '1042',
        maxBytes: DEFAULT_PEEK_MAX_BYTES
      },
      runner
    )

    expect(invoked.some((entry) => entry.cmd === 'git')).toBe(false)
    expect(payload.vcs).toBe('p4')
    expect(payload.status).toMatchObject({
      totalOpened: 2,
      hasDefaultClPollution: true,
      unresolvedCount: 1
    })
    expect(payload.diff).toMatchObject({
      cl: '1042',
      files: ['//depot/app/a.cpp'],
      content: expect.stringContaining('+new')
    })
    const diffCall = invoked.find((entry) => entry.args.includes('diff'))
    expect(diffCall?.args).toEqual(['-d', root, 'diff', '-du', '//depot/app/a.cpp'])
  })

  it('detects Git via upward .git lookup and reads status, diff, rev file, and log tail', async () => {
    mkdirSync(join(root, '.git'))
    mkdirSync(join(root, 'logs'))
    writeFileSync(join(root, 'logs', 'run.log'), 'l1\nl2\nl3\nl4\nl5\n', 'utf8')

    const runner: VcsCommandRunner = async (command, args) => {
      expect(command).toBe('git')
      if (args.includes('status')) {
        return {
          exitCode: 0,
          stdout: '## main...origin/main\n M src/index.ts\n?? notes.txt\n',
          stderr: ''
        }
      }
      if (args.includes('diff')) {
        return {
          exitCode: 0,
          stdout: 'diff --git a/src/index.ts b/src/index.ts\n+ok\n',
          stderr: ''
        }
      }
      if (args.includes('show')) {
        return { exitCode: 0, stdout: 'line1\nline2\nline3\nline4\n', stderr: '' }
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected' }
    }

    const { payload } = await runDevflowPeek(
      {
        worktreeRoot: root,
        vcs: 'auto',
        status: true,
        diff: 'main..HEAD',
        file: 'src/index.ts',
        rev: 'HEAD',
        start: 2,
        end: 3,
        logFile: 'logs/run.log',
        tail: 2,
        maxBytes: DEFAULT_PEEK_MAX_BYTES
      },
      runner
    )

    expect(payload.vcs).toBe('git')
    expect(payload.truncated).toBe(false)
    expect(payload.status).toMatchObject({
      branch: 'main...origin/main',
      clean: false,
      unstagedCount: 1,
      untrackedCount: 1
    })
    expect(payload.file).toEqual({
      path: 'src/index.ts',
      rev: 'HEAD',
      startLine: 2,
      endLine: 3,
      totalLines: 4,
      content: 'line2\nline3'
    })
    expect(payload.logFile).toEqual({
      path: 'logs/run.log',
      tail: 2,
      totalLines: 5,
      content: 'l4\nl5'
    })
  })

  it('blocks path traversal for --file and --log-file outside worktree root', async () => {
    await expect(
      runDevflowPeek({
        worktreeRoot: root,
        vcs: 'auto',
        status: false,
        file: '../outside.txt',
        maxBytes: DEFAULT_PEEK_MAX_BYTES
      })
    ).rejects.toThrow(/escapes worktree root/i)

    await expect(
      runDevflowPeek({
        worktreeRoot: root,
        vcs: 'auto',
        status: false,
        logFile: outsideFile,
        maxBytes: DEFAULT_PEEK_MAX_BYTES
      })
    ).rejects.toThrow(/escapes worktree root/i)
  })

  it('detects a nested Perforce workspace inside an ancestor Git repo without ever executing git', async () => {
    mkdirSync(join(root, '.git'))
    const p4Root = join(root, 'nested-p4')
    const p4Subdir = join(p4Root, 'engine', 'src')
    mkdirSync(p4Subdir, { recursive: true })

    const invoked: { cmd: string; args: readonly string[] }[] = []
    const runner: VcsCommandRunner = async (command, args) => {
      invoked.push({ cmd: command, args })
      if (command === 'git') {
        throw new Error('git must never be executed inside a nested Perforce workspace')
      }
      if (args.includes('info')) {
        return {
          exitCode: 0,
          stdout: [
            'User name: bob',
            'Client name: nested_ws',
            `Client root: ${p4Root}`,
            'Server address: perforce.local:1666'
          ].join('\n'),
          stderr: ''
        }
      }
      if (args.includes('opened')) {
        return { exitCode: 0, stdout: '', stderr: 'File(s) not opened on this client.' }
      }
      if (args.includes('resolve')) {
        return { exitCode: 0, stdout: '', stderr: 'No file(s) to resolve.' }
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected' }
    }

    const { payload } = await runDevflowPeek(
      {
        worktreeRoot: p4Subdir,
        vcs: 'auto',
        status: true
      },
      runner
    )
    expect(invoked.some((entry) => entry.cmd === 'git')).toBe(false)
    expect(payload.vcs).toBe('p4')
    expect(payload.status).toMatchObject({ totalOpened: 0, unresolvedCount: 0 })
  })

  it('enforces the hard --max-bytes budget even when P4 unresolvedFiles overflows', async () => {
    const manyUnresolved = Array.from(
      { length: 40 },
      (_, idx) =>
        `//ws_main/deep/path/module_${idx}/file_${idx}.cpp - merging //depot/file_${idx}.cpp#9`
    ).join('\n')
    const runner: VcsCommandRunner = async (_command, args) => {
      if (args.includes('info')) {
        return {
          exitCode: 0,
          stdout: `User name: alice\nClient name: ws_main\nClient root: ${root}\nServer address: p4:1666\n`,
          stderr: ''
        }
      }
      if (args.includes('opened')) {
        return { exitCode: 0, stdout: '', stderr: 'File(s) not opened on this client.' }
      }
      if (args.includes('resolve')) {
        return { exitCode: 0, stdout: manyUnresolved, stderr: '' }
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected' }
    }

    const { json, payload } = await runDevflowPeek(
      {
        worktreeRoot: root,
        vcs: 'p4',
        status: true,
        maxBytes: 256
      },
      runner
    )
    expect(Buffer.byteLength(json, 'utf8')).toBeLessThanOrEqual(256)
    expect(JSON.parse(json)).toEqual(payload)
    expect(payload.truncated).toBe(true)
    expect(payload.totalBytes).toBeGreaterThan(256)
  })

  it('truncates oversized payloads cleanly within --max-bytes with truncated: true and totalBytes', async () => {
    writeFileSync(join(root, 'big.txt'), 'A'.repeat(4000), 'utf8')
    const { json, payload } = await runDevflowPeek({
      worktreeRoot: root,
      vcs: 'auto',
      status: false,
      file: 'big.txt',
      maxBytes: 512
    })
    expect(Buffer.byteLength(json, 'utf8')).toBeLessThanOrEqual(512)
    expect(JSON.parse(json)).toEqual(payload)
    expect(payload.truncated).toBe(true)
    expect(payload.totalBytes).toBeGreaterThan(4000)
    expect(parsePeekMaxBytes(undefined)).toBe(DEFAULT_PEEK_MAX_BYTES)
    expect(parsePeekMaxBytes(MAX_PEEK_MAX_BYTES)).toBe(MAX_PEEK_MAX_BYTES)
    expect(() => parsePeekMaxBytes(MAX_PEEK_MAX_BYTES + 1)).toThrow(/between 1 and 65536/i)
  })
})
