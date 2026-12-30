import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { errorMessage } from '#shared/errors/error-message'
import { RuntimeClientError } from '../runtime/connection/types'
import { isPathWithinRoot } from './devflow-worktree-path'

const VCS_TIMEOUT_MS = 20_000
const VCS_MAX_BUFFER = 8 * 1024 * 1024

export type PeekVcsMode = 'auto' | 'git' | 'p4'
export type DetectedVcs = 'git' | 'p4' | 'none'

export type VcsCommandResult = {
  exitCode: number
  stdout: string
  stderr: string
}

export type VcsCommandRunner = (
  command: 'git' | 'p4',
  args: readonly string[],
  cwd: string
) => Promise<VcsCommandResult>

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
  info: {
    user: string | null
    client: string | null
    clientRoot: string | null
    serverAddress: string | null
  }
  totalOpened: number
  hasDefaultClPollution: boolean
  openedByCl: Record<string, P4OpenedFile[]>
  unresolvedCount: number
  unresolvedFiles: string[]
}

export async function defaultVcsCommandRunner(
  command: 'git' | 'p4',
  args: readonly string[],
  cwd: string
): Promise<VcsCommandResult> {
  try {
    const result = await runProcess({
      program: command,
      args,
      cwd,
      timeoutMs: VCS_TIMEOUT_MS,
      maxOutputBytes: VCS_MAX_BUFFER
    })
    return {
      exitCode: result.timedOut ? 124 : (result.code ?? 1),
      stdout: result.stdout,
      stderr: result.timedOut ? `${command} timed out` : result.stderr
    }
  } catch (error) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: errorMessage(error)
    }
  }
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

function normalizePathKey(dir: string): string {
  const resolved = resolve(dir)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function resolveCanonicalDir(dir: string): string {
  const resolved = resolve(dir)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

/** Find the nearest `.git` directory upward via filesystem only so `git` is never spawned in Perforce workspaces. */
function findNearestGitRoot(worktreeRoot: string): string | null {
  const resolvedRoot = resolveCanonicalDir(worktreeRoot)
  let ceilingKey: string | null = null
  try {
    const tempRoot = realpathSync(tmpdir())
    if (isPathWithinRoot(tempRoot, resolvedRoot)) {
      ceilingKey = normalizePathKey(tempRoot)
    }
  } catch {
    // Ignore unresolvable tmpdir.
  }
  const p4ConfigName = process.env.P4CONFIG?.trim() || '.p4config'
  let current = resolvedRoot
  while (true) {
    if (existsSync(join(current, '.git'))) {
      return current
    }
    if (existsSync(join(current, p4ConfigName))) {
      return null
    }
    if (ceilingKey && normalizePathKey(current) === ceilingKey) {
      return null
    }
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

export function parseP4Info(stdout: string): P4PeekStatus['info'] {
  const fields = new Map<string, string>()
  for (const line of stdout.replace(/\r\n?/g, '\n').split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) {
      continue
    }
    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    if (value) {
      fields.set(key, value)
    }
  }
  return {
    user: fields.get('user name') ?? null,
    client: fields.get('client name') ?? null,
    clientRoot: fields.get('client root') ?? null,
    serverAddress: fields.get('server address') ?? null
  }
}

export async function detectWorkspaceVcs(
  worktreeRoot: string,
  requested: PeekVcsMode,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<{ vcs: DetectedVcs; p4Info?: P4PeekStatus['info'] }> {
  if (requested === 'git') {
    return { vcs: 'git' }
  }
  if (requested === 'p4') {
    return { vcs: 'p4' }
  }
  const resolvedWorktree = resolveCanonicalDir(worktreeRoot)
  const nearestGitRoot = findNearestGitRoot(resolvedWorktree)
  if (
    nearestGitRoot !== null &&
    normalizePathKey(nearestGitRoot) === normalizePathKey(resolvedWorktree)
  ) {
    return { vcs: 'git' }
  }
  const infoRes = await runner('p4', ['-d', worktreeRoot, 'info'], worktreeRoot)
  if (infoRes.exitCode === 0) {
    const info = parseP4Info(infoRes.stdout)
    const hasClient = info.client !== null && info.client !== '*unknown*'
    const p4ClientRoot = info.clientRoot ? resolveCanonicalDir(info.clientRoot) : null
    const inP4Root = p4ClientRoot !== null && isPathWithinRoot(p4ClientRoot, resolvedWorktree)
    if (nearestGitRoot !== null) {
      const p4CloserThanGit =
        inP4Root &&
        p4ClientRoot !== null &&
        isPathWithinRoot(nearestGitRoot, p4ClientRoot) &&
        normalizePathKey(p4ClientRoot) !== normalizePathKey(nearestGitRoot)
      if (p4CloserThanGit) {
        return { vcs: 'p4', p4Info: info }
      }
      return { vcs: 'git' }
    }
    if (inP4Root || (hasClient && info.clientRoot === null)) {
      return { vcs: 'p4', p4Info: info }
    }
  }
  return nearestGitRoot !== null ? { vcs: 'git' } : { vcs: 'none' }
}

function rejectOptionLikeArg(value: string, flagName: string): void {
  if (value.startsWith('-')) {
    throw new RuntimeClientError('invalid_argument', `${flagName} must not start with "-"`)
  }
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

export function parseP4ZtagOpened(stdout: string): P4OpenedFile[] {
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

export function parseP4ResolvePreview(stdout: string): string[] {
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
    cachedInfo ? Promise.resolve(null) : runner('p4', ['-d', worktreeRoot, 'info'], worktreeRoot),
    runner('p4', ['-d', worktreeRoot, '-ztag', 'opened'], worktreeRoot),
    runner('p4', ['-d', worktreeRoot, 'resolve', '-n'], worktreeRoot)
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
    const res = await runner('p4', ['-d', worktreeRoot, 'diff', '-du'], worktreeRoot)
    if (res.exitCode !== 0 && !/file\(s\) not opened/i.test(res.stderr)) {
      throw new RuntimeClientError(
        'command_failed',
        `p4 diff -du failed: ${(res.stderr || res.stdout).trim()}`
      )
    }
    return { cl: null, files: [], content: res.stdout }
  }
  const cl = validateP4ClSelector(clSelector)
  const openedRes = await runner(
    'p4',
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
  const diffRes = await runner(
    'p4',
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
  const res = await runner(
    'p4',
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
