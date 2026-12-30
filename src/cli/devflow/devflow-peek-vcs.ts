import {
  defaultVcsCommandRunner,
  detectWorkspaceVcs,
  parseP4Info,
  type DetectedWorkspaceVcs,
  type P4WorkspaceInfo,
  type VcsCommandRunner,
  type WorkspaceVcsMode
} from '#shared/p4-guard/p4-workspace-detect'
import { evaluateP4ArgvGuard } from '#shared/p4-guard/p4-command-guard'
import { RuntimeClientError } from '../runtime/connection/types'

export { defaultVcsCommandRunner, detectWorkspaceVcs, type VcsCommandRunner }
export type PeekVcsMode = WorkspaceVcsMode
export type DetectedVcs = DetectedWorkspaceVcs

export type GitStatusEntry = {
  code: string
  path: string
}

export type GitPeekStatus = {
  branch: string | null
  clean: boolean
  stagedCount: number
  unstagedCount: number
  untrackedCount: number
  conflictedCount: number
  entries: GitStatusEntry[]
  raw: string
}

export type P4OpenedFile = {
  depotFile: string
  clientFile: string | null
  rev: string | null
  action: string | null
  change: string
  type: string | null
}

export type P4PeekStatus = {
  info: P4WorkspaceInfo
  totalOpened: number
  hasDefaultClPollution: boolean
  openedByCl: Record<string, P4OpenedFile[]>
  unresolvedCount: number
  unresolvedFiles: string[]
}

export function parseVcsMode(raw: string | undefined): PeekVcsMode {
  if (raw === undefined || raw === 'auto') {
    return 'auto'
  }
  if (raw === 'git' || raw === 'p4') {
    return raw
  }
  throw new RuntimeClientError('invalid_argument', '--vcs must be one of: auto, git, p4')
}

function rejectOptionLikeArg(value: string, flagName: string): void {
  if (value.startsWith('-')) {
    throw new RuntimeClientError('invalid_argument', `${flagName} must not start with "-"`)
  }
}

function runGuardedP4(runner: VcsCommandRunner, args: readonly string[], worktreeRoot: string) {
  const verdict = evaluateP4ArgvGuard('p4', args, { isP4Workspace: true })
  if (!verdict.allowed) {
    throw new RuntimeClientError('invalid_argument', verdict.reason, { code: verdict.code })
  }
  return runner('p4', args, worktreeRoot)
}

const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])

export async function readGitStatus(
  worktreeRoot: string,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<GitPeekStatus> {
  const res = await runner(
    'git',
    ['-C', worktreeRoot, 'status', '--porcelain=v1', '-b'],
    worktreeRoot
  )
  if (res.exitCode !== 0) {
    throw new RuntimeClientError(
      'command_failed',
      `git status failed: ${(res.stderr || res.stdout).trim()}`
    )
  }
  const lines = res.stdout.replace(/\r\n?/g, '\n').split('\n').filter(Boolean)
  let branch: string | null = null
  const entries: GitStatusEntry[] = []
  let stagedCount = 0
  let unstagedCount = 0
  let untrackedCount = 0
  let conflictedCount = 0

  for (const line of lines) {
    if (line.startsWith('## ')) {
      branch = line.slice(3).trim()
      continue
    }
    const code = line.slice(0, 2)
    const path = line.slice(3).trim()
    entries.push({ code, path })
    if (code === '??') {
      untrackedCount += 1
    } else if (CONFLICT_CODES.has(code)) {
      conflictedCount += 1
    } else {
      if (code[0] && code[0] !== ' ') {
        stagedCount += 1
      }
      if (code[1] && code[1] !== ' ') {
        unstagedCount += 1
      }
    }
  }
  return {
    branch,
    clean: entries.length === 0,
    stagedCount,
    unstagedCount,
    untrackedCount,
    conflictedCount,
    entries,
    raw: res.stdout.trimEnd()
  }
}

export async function readGitDiff(
  worktreeRoot: string,
  range: string | undefined,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<{ range: string | null; content: string }> {
  if (range) {
    rejectOptionLikeArg(range, '--diff')
    const res = await runner(
      'git',
      ['-C', worktreeRoot, 'diff', '--no-ext-diff', range],
      worktreeRoot
    )
    if (res.exitCode !== 0) {
      throw new RuntimeClientError(
        'command_failed',
        `git diff failed: ${(res.stderr || res.stdout).trim()}`
      )
    }
    return { range, content: res.stdout }
  }
  const headRes = await runner(
    'git',
    ['-C', worktreeRoot, 'diff', '--no-ext-diff', 'HEAD'],
    worktreeRoot
  )
  if (headRes.exitCode === 0) {
    return { range: 'HEAD', content: headRes.stdout }
  }
  const fallback = await runner('git', ['-C', worktreeRoot, 'diff', '--no-ext-diff'], worktreeRoot)
  if (fallback.exitCode !== 0) {
    throw new RuntimeClientError(
      'command_failed',
      `git diff failed: ${(fallback.stderr || fallback.stdout).trim()}`
    )
  }
  return { range: null, content: fallback.stdout }
}

export async function readGitFileAtRev(
  worktreeRoot: string,
  rev: string,
  posixRelPath: string,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<string> {
  rejectOptionLikeArg(rev, '--rev')
  const res = await runner(
    'git',
    ['-C', worktreeRoot, 'show', `${rev}:${posixRelPath}`],
    worktreeRoot
  )
  if (res.exitCode !== 0) {
    throw new RuntimeClientError(
      'command_failed',
      `git show ${rev}:${posixRelPath} failed: ${(res.stderr || res.stdout).trim()}`
    )
  }
  return res.stdout
}

function parseP4ZtagOpened(stdout: string): P4OpenedFile[] {
  const files: P4OpenedFile[] = []
  let current: Record<string, string> | null = null
  const flush = (): void => {
    if (!current || !current.depotFile) {
      current = null
      return
    }
    files.push({
      depotFile: current.depotFile,
      clientFile: current.clientFile ?? null,
      rev: current.rev ?? null,
      action: current.action ?? null,
      change: current.change ?? 'default',
      type: current.type ?? null
    })
    current = null
  }
  for (const rawLine of stdout.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trimEnd()
    if (!line) {
      flush()
      continue
    }
    if (!line.startsWith('... ')) {
      continue
    }
    const rest = line.slice(4)
    const space = rest.indexOf(' ')
    const key = space === -1 ? rest : rest.slice(0, space)
    const value = space === -1 ? '' : rest.slice(space + 1)
    if (key === 'depotFile' && current?.depotFile) {
      flush()
    }
    current ??= {}
    current[key] = value
  }
  flush()
  return files
}

function parseP4ResolvePreview(stdout: string): string[] {
  return stdout
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/no file\(s\) to resolve/i.test(line))
}

function validateP4ClSelector(cl: string): string {
  const trimmed = cl.trim()
  if (trimmed === 'default' || /^\d+$/.test(trimmed)) {
    return trimmed
  }
  throw new RuntimeClientError('invalid_argument', `Invalid Perforce changelist selector: ${cl}`)
}

export async function readP4Status(
  worktreeRoot: string,
  cachedInfo: P4PeekStatus['info'] | undefined,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<P4PeekStatus> {
  const [infoRes, openedRes, resolveRes] = await Promise.all([
    cachedInfo
      ? Promise.resolve(null)
      : runGuardedP4(runner, ['-d', worktreeRoot, 'info'], worktreeRoot),
    runGuardedP4(runner, ['-d', worktreeRoot, '-ztag', 'opened'], worktreeRoot),
    runGuardedP4(runner, ['-d', worktreeRoot, 'resolve', '-n'], worktreeRoot)
  ])
  if (infoRes && infoRes.exitCode !== 0) {
    throw new RuntimeClientError(
      'command_failed',
      `p4 info failed: ${(infoRes.stderr || infoRes.stdout).trim()}`
    )
  }
  const info = cachedInfo ?? parseP4Info(infoRes?.stdout ?? '')
  const openedNotFound = /file\(s\) not opened/i.test(openedRes.stderr)
  if (openedRes.exitCode !== 0 && !openedNotFound) {
    throw new RuntimeClientError(
      'command_failed',
      `p4 -ztag opened failed: ${(openedRes.stderr || openedRes.stdout).trim()}`
    )
  }
  const opened = openedNotFound ? [] : parseP4ZtagOpened(openedRes.stdout)
  const openedByCl: Record<string, P4OpenedFile[]> = {}
  for (const entry of opened) {
    const bucket = openedByCl[entry.change] ?? []
    bucket.push(entry)
    openedByCl[entry.change] = bucket
  }
  const resolveNone = /no file\(s\) to resolve/i.test(`${resolveRes.stdout}\n${resolveRes.stderr}`)
  if (resolveRes.exitCode !== 0 && !resolveNone) {
    throw new RuntimeClientError(
      'command_failed',
      `p4 resolve -n failed: ${(resolveRes.stderr || resolveRes.stdout).trim()}`
    )
  }
  const unresolvedFiles = resolveNone ? [] : parseP4ResolvePreview(resolveRes.stdout)
  return {
    info,
    totalOpened: opened.length,
    hasDefaultClPollution: (openedByCl.default?.length ?? 0) > 0,
    openedByCl,
    unresolvedCount: unresolvedFiles.length,
    unresolvedFiles
  }
}

export async function readP4Diff(
  worktreeRoot: string,
  clSelector: string | undefined,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<{ cl: string | null; files: string[]; content: string }> {
  if (!clSelector) {
    const res = await runGuardedP4(runner, ['-d', worktreeRoot, 'diff', '-du'], worktreeRoot)
    if (res.exitCode !== 0 && !/file\(s\) not opened/i.test(res.stderr)) {
      throw new RuntimeClientError(
        'command_failed',
        `p4 diff -du failed: ${(res.stderr || res.stdout).trim()}`
      )
    }
    return { cl: null, files: [], content: res.stdout }
  }
  const cl = validateP4ClSelector(clSelector)
  const openedRes = await runGuardedP4(
    runner,
    ['-d', worktreeRoot, '-ztag', 'opened', '-c', cl],
    worktreeRoot
  )
  const notOpened = /file\(s\) not opened/i.test(openedRes.stderr)
  if (openedRes.exitCode !== 0 && !notOpened) {
    throw new RuntimeClientError(
      'command_failed',
      `p4 -ztag opened -c ${cl} failed: ${(openedRes.stderr || openedRes.stdout).trim()}`
    )
  }
  const depotFiles = notOpened ? [] : parseP4ZtagOpened(openedRes.stdout).map((f) => f.depotFile)
  if (depotFiles.length === 0) {
    return { cl, files: [], content: '' }
  }
  const diffRes = await runGuardedP4(
    runner,
    ['-d', worktreeRoot, 'diff', '-du', ...depotFiles],
    worktreeRoot
  )
  if (diffRes.exitCode !== 0) {
    throw new RuntimeClientError(
      'command_failed',
      `p4 diff -du failed: ${(diffRes.stderr || diffRes.stdout).trim()}`
    )
  }
  return { cl, files: depotFiles, content: diffRes.stdout }
}

export async function readP4FileAtRev(
  worktreeRoot: string,
  rev: string,
  absolutePath: string,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<string> {
  rejectOptionLikeArg(rev, '--rev')
  const suffix = rev.startsWith('#') || rev.startsWith('@') ? rev : `#${rev}`
  const res = await runGuardedP4(
    runner,
    ['-d', worktreeRoot, 'print', '-q', `${absolutePath}${suffix}`],
    worktreeRoot
  )
  if (res.exitCode !== 0) {
    throw new RuntimeClientError(
      'command_failed',
      `p4 print failed: ${(res.stderr || res.stdout).trim()}`
    )
  }
  return res.stdout
}
