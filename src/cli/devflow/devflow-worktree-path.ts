import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

function normalizeForContainment(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isPathWithinRoot(rootPath: string, targetPath: string): boolean {
  const rel = relative(normalizeForContainment(rootPath), normalizeForContainment(targetPath))
  if (rel === '') {
    return true
  }
  if (isAbsolute(rel)) {
    return false
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../')
}

export function toPosixRelativePath(rootPath: string, targetPath: string): string {
  return relative(rootPath, targetPath).split(sep).join('/')
}

/** Resolve a direct filesystem directory first (offline-safe), falling back to `worktree.show` for selectors. */
export async function resolveWorktreeDirectory(
  selector: string,
  cwd: string,
  getClient: () => RuntimeClient
): Promise<string> {
  const trimmed = selector.trim()
  if (!trimmed) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --worktree')
  }
  const direct = resolve(cwd, trimmed)
  if (existsSync(direct)) {
    try {
      if (statSync(direct).isDirectory()) {
        return realpathSync(direct)
      }
    } catch {
      // Fall through to selector resolution if stat fails.
    }
  }
  const shown = await getClient().call('worktree.show', {
    worktree: trimmed,
    matchFolderWorkspaces: true
  })
  const resolved = shown.result.worktree.taskFolderRoot ?? shown.result.worktree.path
  if (!resolved || !existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new RuntimeClientError(
      'not_found',
      `Resolved worktree directory does not exist locally: ${resolved || trimmed}`
    )
  }
  return realpathSync(resolved)
}

/** Enforce strict lexical and realpath containment inside `worktreeRoot` (blocks `..` and symlink escape). */
export function resolvePathInsideWorktree(
  worktreeRoot: string,
  candidate: string,
  options: { mustExist?: boolean } = {}
): { absolutePath: string; relativePath: string } {
  const trimmed = candidate.trim()
  if (!trimmed || trimmed.includes('\0')) {
    throw new RuntimeClientError('invalid_argument', `Invalid file path: ${candidate}`)
  }
  const realRoot = realpathSync(worktreeRoot)
  const lexicalTarget = resolve(realRoot, trimmed)
  if (!isPathWithinRoot(realRoot, lexicalTarget)) {
    throw new RuntimeClientError('invalid_argument', `Path escapes worktree root: ${candidate}`)
  }
  if (options.mustExist === false) {
    return {
      absolutePath: lexicalTarget,
      relativePath: toPosixRelativePath(realRoot, lexicalTarget)
    }
  }
  if (!existsSync(lexicalTarget)) {
    throw new RuntimeClientError('not_found', `File not found inside worktree: ${candidate}`)
  }
  const realTarget = realpathSync(lexicalTarget)
  if (!isPathWithinRoot(realRoot, realTarget)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Path escapes worktree root via symlink: ${candidate}`
    )
  }
  if (!statSync(realTarget).isFile()) {
    throw new RuntimeClientError('invalid_argument', `Path is not a file: ${candidate}`)
  }
  return {
    absolutePath: realTarget,
    relativePath: toPosixRelativePath(realRoot, realTarget)
  }
}
