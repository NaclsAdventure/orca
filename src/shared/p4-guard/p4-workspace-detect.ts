import { access, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { runProcess } from '@orca/process-host'
import { errorMessage } from '../errors/error-message'

const VCS_TIMEOUT_MS = 20_000
const VCS_MAX_BUFFER = 8 * 1024 * 1024

export type WorkspaceVcsMode = 'auto' | 'git' | 'p4'
export type DetectedWorkspaceVcs = 'git' | 'p4' | 'none' | 'unknown'

export type VcsCommandResult = {
  exitCode: number
  stdout: string
  stderr: string
  timedOut?: boolean
  spawnErrorCode?: string
}

export type VcsCommandRunner = (
  command: 'git' | 'p4',
  args: readonly string[],
  cwd: string
) => Promise<VcsCommandResult>

export type P4WorkspaceInfo = {
  user: string | null
  client: string | null
  clientRoot: string | null
  serverAddress: string | null
}

export type WorkspaceVcsDetection = {
  vcs: DetectedWorkspaceVcs
  p4Info?: P4WorkspaceInfo
  probeError?: string
}

function normalizePathKey(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isPathInsideDirectory(rootPath: string, targetPath: string): boolean {
  const rel = relative(normalizePathKey(rootPath), normalizePathKey(targetPath))
  if (rel === '') {
    return true
  }
  if (isAbsolute(rel)) {
    return false
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../')
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function resolveCanonicalDir(dir: string): Promise<string> {
  const resolved = resolve(dir)
  try {
    return await realpath(resolved)
  } catch {
    return resolved
  }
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
      stderr: result.timedOut ? `${command} timed out` : result.stderr,
      ...(result.timedOut ? { timedOut: true } : {})
    }
  } catch (error) {
    const spawnErrorCode =
      error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : undefined
    return {
      exitCode: 1,
      stdout: '',
      stderr: errorMessage(error),
      ...(spawnErrorCode ? { spawnErrorCode } : {})
    }
  }
}

/** Find the nearest `.git` entry upward via async FS only so `git` is never spawned in Perforce workspaces. */
async function findNearestGitRoot(worktreeRoot: string): Promise<string | null> {
  const resolvedRoot = await resolveCanonicalDir(worktreeRoot)
  let ceilingKey: string | null = null
  try {
    const tempRoot = await realpath(tmpdir())
    if (isPathInsideDirectory(tempRoot, resolvedRoot)) {
      ceilingKey = normalizePathKey(tempRoot)
    }
  } catch {
    // Ignore unresolvable tmpdir.
  }
  const p4ConfigName = process.env.P4CONFIG?.trim() || '.p4config'
  let current = resolvedRoot
  while (true) {
    if (await pathExists(join(current, '.git'))) {
      return current
    }
    if (await pathExists(join(current, p4ConfigName))) {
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

export function parseP4Info(stdout: string): P4WorkspaceInfo {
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

function isMissingBinaryResult(res: VcsCommandResult): boolean {
  return (
    res.spawnErrorCode === 'ENOENT' ||
    /\bENOENT\b|not recognized as an internal or external command|command not found|no such file or directory/i.test(
      res.stderr
    )
  )
}

/** Single-source-of-truth VCS detection distinguishing `git`, `p4`, `none`, and abnormal `unknown` probe failures. */
export async function detectWorkspaceVcs(
  worktreeRoot: string,
  requested: WorkspaceVcsMode = 'auto',
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<WorkspaceVcsDetection> {
  if (requested === 'git') {
    return { vcs: 'git' }
  }
  if (requested === 'p4') {
    return { vcs: 'p4' }
  }
  const resolvedWorktree = await resolveCanonicalDir(worktreeRoot)
  const nearestGitRoot = await findNearestGitRoot(resolvedWorktree)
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
    const p4ClientRoot = info.clientRoot ? await resolveCanonicalDir(info.clientRoot) : null
    const inP4Root = p4ClientRoot !== null && isPathInsideDirectory(p4ClientRoot, resolvedWorktree)
    if (nearestGitRoot !== null) {
      const p4CloserThanGit =
        inP4Root &&
        p4ClientRoot !== null &&
        isPathInsideDirectory(nearestGitRoot, p4ClientRoot) &&
        normalizePathKey(p4ClientRoot) !== normalizePathKey(nearestGitRoot)
      if (p4CloserThanGit) {
        return { vcs: 'p4', p4Info: info }
      }
      return { vcs: 'git' }
    }
    if (inP4Root || (hasClient && info.clientRoot === null)) {
      return { vcs: 'p4', p4Info: info }
    }
    return { vcs: 'none' }
  }
  if (isMissingBinaryResult(infoRes)) {
    return nearestGitRoot !== null ? { vcs: 'git' } : { vcs: 'none' }
  }
  const detail =
    (infoRes.stderr || infoRes.stdout).trim() || `p4 info exited with ${infoRes.exitCode}`
  return { vcs: 'unknown', probeError: detail }
}

export async function isP4Workspace(
  worktreeRoot: string,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<boolean> {
  const { vcs } = await detectWorkspaceVcs(worktreeRoot, 'auto', runner)
  return vcs === 'p4'
}
