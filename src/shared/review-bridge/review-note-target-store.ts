import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { ReviewNoteTarget } from './review-note-target-contract'

const GIT_INFO_FILE_NAME = 'orca-review-target.json'
const FALLBACK_ENV_DIR = 'ORCA_REVIEW_TARGET_DIR'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isReviewNoteTarget(value: unknown): value is ReviewNoteTarget {
  if (!isRecord(value)) {
    return false
  }
  if (typeof value.bot !== 'string' || !value.bot.trim()) {
    return false
  }
  if (typeof value.updatedAt !== 'string' || !value.updatedAt) {
    return false
  }
  if (value.chatId !== undefined && (typeof value.chatId !== 'string' || !value.chatId.trim())) {
    return false
  }
  if (
    value.itemNumber !== undefined &&
    (typeof value.itemNumber !== 'number' ||
      !Number.isInteger(value.itemNumber) ||
      value.itemNumber < 1)
  ) {
    return false
  }
  if (value.subject !== undefined && typeof value.subject !== 'string') {
    return false
  }
  return true
}

function defaultFallbackDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[FALLBACK_ENV_DIR]?.trim()
  return override || join(homedir(), '.orca', 'review-targets')
}

async function resolveCanonicalWorktreePath(worktreePath: string): Promise<string> {
  const resolved = resolve(worktreePath)
  try {
    return await realpath(resolved)
  } catch {
    return resolved
  }
}

/** Resolve `<gitdir>` for both full Git repos (`.git` dir) and Git worktrees (`.git` file with `gitdir:`). */
async function resolveWorktreeGitDir(canonicalWorktreePath: string): Promise<string | null> {
  const dotGit = join(canonicalWorktreePath, '.git')
  try {
    const info = await stat(dotGit)
    if (info.isDirectory()) {
      return dotGit
    }
    if (!info.isFile()) {
      return null
    }
    const content = await readFile(dotGit, 'utf8')
    const match = /^\s*gitdir:\s*(.+?)\s*$/im.exec(content)
    if (!match?.[1]) {
      return null
    }
    return resolve(canonicalWorktreePath, match[1])
  } catch {
    return null
  }
}

/** Resolve the sidecar path without ever touching tracked or untracked workspace files. */
export async function resolveReviewTargetFilePath(
  worktreePath: string,
  fallbackDir = defaultFallbackDir()
): Promise<string> {
  const canonical = await resolveCanonicalWorktreePath(worktreePath)
  const gitDir = await resolveWorktreeGitDir(canonical)
  if (gitDir) {
    return join(gitDir, 'info', GIT_INFO_FILE_NAME)
  }
  const normalizedKey = process.platform === 'win32' ? canonical.toLowerCase() : canonical
  const digest = createHash('sha256').update(normalizedKey, 'utf8').digest('hex').slice(0, 32)
  return join(fallbackDir, `${digest}.json`)
}

export async function readReviewNoteTarget(
  worktreePath: string,
  fallbackDir?: string
): Promise<ReviewNoteTarget | null> {
  if (!worktreePath.trim()) {
    return null
  }
  try {
    const file = await resolveReviewTargetFilePath(worktreePath, fallbackDir)
    const raw = await readFile(file, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return isReviewNoteTarget(parsed) ? parsed : null
  } catch {
    return null
  }
}

export async function writeReviewNoteTarget(
  worktreePath: string,
  input: Omit<ReviewNoteTarget, 'updatedAt'>,
  fallbackDir?: string
): Promise<ReviewNoteTarget> {
  const bot = input.bot.trim()
  if (!bot) {
    throw new Error('--bot requires a non-blank bot name or id')
  }
  if (
    input.itemNumber !== undefined &&
    (!Number.isInteger(input.itemNumber) || input.itemNumber < 1)
  ) {
    throw new Error('--item must be a positive integer')
  }
  const chatId = input.chatId?.trim() || undefined
  const subject = input.subject?.trim() || undefined
  const record: ReviewNoteTarget = {
    bot,
    ...(chatId ? { chatId } : {}),
    ...(input.itemNumber !== undefined ? { itemNumber: input.itemNumber } : {}),
    ...(subject ? { subject } : {}),
    updatedAt: new Date().toISOString()
  }
  const file = await resolveReviewTargetFilePath(worktreePath, fallbackDir)
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  await rename(temp, file)
  return record
}

export async function clearReviewNoteTarget(
  worktreePath: string,
  fallbackDir?: string
): Promise<boolean> {
  const file = await resolveReviewTargetFilePath(worktreePath, fallbackDir)
  try {
    await stat(file)
  } catch {
    return false
  }
  await rm(file, { force: true })
  return true
}
