import { readFileSync } from 'node:fs'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  defaultVcsCommandRunner,
  detectWorkspaceVcs,
  readGitDiff,
  readGitFileAtRev,
  readGitStatus,
  readP4Diff,
  readP4FileAtRev,
  readP4Status,
  type DetectedVcs,
  type GitPeekStatus,
  type P4PeekStatus,
  type PeekVcsMode,
  type VcsCommandRunner
} from './devflow-peek-vcs'
import { resolvePathInsideWorktree } from './devflow-worktree-path'

export const DEFAULT_PEEK_MAX_BYTES = 12_288
export const MAX_PEEK_MAX_BYTES = 65_536
const DEFAULT_LOG_TAIL_LINES = 100

export type DevflowPeekOptions = {
  worktreeRoot: string
  vcs: PeekVcsMode
  rev?: string
  cl?: string
  status: boolean
  diff?: boolean | string
  file?: string
  start?: number
  end?: number
  logFile?: string
  tail?: number
  maxBytes?: number
}

export type DevflowPeekFileResult = {
  path: string
  rev: string | null
  startLine: number
  endLine: number
  totalLines: number
  content: string
}

export type DevflowPeekLogResult = {
  path: string
  tail: number
  totalLines: number
  content: string
}

export type DevflowPeekPayload = {
  ok: true
  vcs: DetectedVcs
  worktree: string
  truncated: boolean
  totalBytes: number
  status?: GitPeekStatus | P4PeekStatus
  diff?: {
    range?: string | null
    cl?: string | null
    files?: string[]
    content: string
  }
  file?: DevflowPeekFileResult
  logFile?: DevflowPeekLogResult
}

export function parsePeekMaxBytes(raw: number | undefined): number {
  if (raw === undefined) {
    return DEFAULT_PEEK_MAX_BYTES
  }
  if (!Number.isInteger(raw) || raw < 1 || raw > MAX_PEEK_MAX_BYTES) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--max-bytes must be an integer between 1 and ${MAX_PEEK_MAX_BYTES}`
    )
  }
  return raw
}

function splitLines(text: string): string[] {
  if (text.length === 0) {
    return []
  }
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 0 && lines.at(-1) === '') {
    lines.pop()
  }
  return lines
}

function sliceFileLines(
  text: string,
  startInput: number | undefined,
  endInput: number | undefined
): { startLine: number; endLine: number; totalLines: number; content: string } {
  const lines = splitLines(text)
  const totalLines = lines.length
  const start = startInput ?? 1
  if (start < 1) {
    throw new RuntimeClientError('invalid_argument', '--start must be a positive integer')
  }
  const end = endInput ?? totalLines
  if (endInput !== undefined && endInput < start) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--end must be greater than or equal to --start'
    )
  }
  if (totalLines === 0 || start > totalLines) {
    return { startLine: start, endLine: Math.min(end, totalLines), totalLines, content: '' }
  }
  const clampedEnd = Math.min(end, totalLines)
  return {
    startLine: start,
    endLine: clampedEnd,
    totalLines,
    content: lines.slice(start - 1, clampedEnd).join('\n')
  }
}

function readTailLines(text: string, tail: number): { totalLines: number; content: string } {
  if (tail < 1) {
    throw new RuntimeClientError('invalid_argument', '--tail must be a positive integer')
  }
  const lines = splitLines(text)
  const slice = lines.slice(Math.max(0, lines.length - tail))
  return { totalLines: lines.length, content: slice.join('\n') }
}

type StringFieldLens = {
  get: () => string | undefined
  set: (value: string) => void
}

function fitStringFieldToBudget(
  serialize: () => string,
  lens: StringFieldLens,
  maxBytes: number
): boolean {
  const original = lens.get()
  if (original === undefined || original.length === 0) {
    return Buffer.byteLength(serialize(), 'utf8') <= maxBytes
  }
  lens.set('')
  if (Buffer.byteLength(serialize(), 'utf8') > maxBytes) {
    return false
  }
  let lo = 0
  let hi = original.length
  let best = ''
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const candidate = sliceAtCodeUnitLimit(original, mid)
    lens.set(candidate)
    const bytes = Buffer.byteLength(serialize(), 'utf8')
    if (bytes <= maxBytes) {
      best = candidate
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  lens.set(best)
  return true
}

/** Serialize payload as compact JSON strictly within `maxBytes`, setting `truncated: true` and `totalBytes` on overflow. */
export function serializeBoundedPeek(
  payload: Omit<DevflowPeekPayload, 'truncated' | 'totalBytes'>,
  maxBytes: number
): { json: string; payload: DevflowPeekPayload } {
  const full: DevflowPeekPayload = { ...payload, truncated: false, totalBytes: 0 }
  const rawBytes = Buffer.byteLength(JSON.stringify(full), 'utf8')
  full.totalBytes = rawBytes
  const exactFullJson = JSON.stringify(full)
  const exactFullBytes = Buffer.byteLength(exactFullJson, 'utf8')
  if (exactFullBytes <= maxBytes) {
    full.totalBytes = exactFullBytes
    const settledJson = JSON.stringify(full)
    if (Buffer.byteLength(settledJson, 'utf8') <= maxBytes) {
      return { json: settledJson, payload: full }
    }
  }

  const bounded: DevflowPeekPayload = structuredClone(full)
  bounded.truncated = true
  bounded.totalBytes = exactFullBytes

  const serialize = (): string => JSON.stringify(bounded)
  const lenses: StringFieldLens[] = [
    {
      get: () => bounded.diff?.content,
      set: (value) => {
        if (bounded.diff) {
          bounded.diff.content = value
        }
      }
    },
    {
      get: () => bounded.file?.content,
      set: (value) => {
        if (bounded.file) {
          bounded.file.content = value
        }
      }
    },
    {
      get: () => bounded.logFile?.content,
      set: (value) => {
        if (bounded.logFile) {
          bounded.logFile.content = value
        }
      }
    },
    {
      get: () => (bounded.status && 'raw' in bounded.status ? bounded.status.raw : undefined),
      set: (value) => {
        if (bounded.status && 'raw' in bounded.status) {
          bounded.status.raw = value
        }
      }
    }
  ]

  // Trim largest string fields first so smaller metadata fields stay intact.
  const ordered = lenses.toSorted((a, b) => (b.get()?.length ?? 0) - (a.get()?.length ?? 0))
  for (const lens of ordered) {
    if (Buffer.byteLength(serialize(), 'utf8') <= maxBytes) {
      break
    }
    fitStringFieldToBudget(serialize, lens, maxBytes)
  }

  // If structured lists still overflow a tight budget, trim array tails cleanly.
  if (Buffer.byteLength(serialize(), 'utf8') > maxBytes && bounded.status) {
    if ('entries' in bounded.status) {
      while (
        bounded.status.entries.length > 0 &&
        Buffer.byteLength(serialize(), 'utf8') > maxBytes
      ) {
        bounded.status.entries.pop()
      }
    } else if ('openedByCl' in bounded.status) {
      while (
        bounded.status.unresolvedFiles.length > 0 &&
        Buffer.byteLength(serialize(), 'utf8') > maxBytes
      ) {
        bounded.status.unresolvedFiles.pop()
      }
      for (const cl of Object.keys(bounded.status.openedByCl)) {
        const list = bounded.status.openedByCl[cl]!
        while (list.length > 0 && Buffer.byteLength(serialize(), 'utf8') > maxBytes) {
          list.pop()
        }
        if (list.length === 0 && Buffer.byteLength(serialize(), 'utf8') > maxBytes) {
          delete bounded.status.openedByCl[cl]
        }
      }
    }
  }
  if (Buffer.byteLength(serialize(), 'utf8') > maxBytes && bounded.diff?.files) {
    while (bounded.diff.files.length > 0 && Buffer.byteLength(serialize(), 'utf8') > maxBytes) {
      bounded.diff.files.pop()
    }
  }

  // Final hard UTF-8 byte budget enforcement: drop optional sections if metadata still overflows.
  const droppable = ['diff', 'logFile', 'file', 'status'] as const
  for (const key of droppable) {
    if (Buffer.byteLength(serialize(), 'utf8') <= maxBytes) {
      break
    }
    if (bounded[key] !== undefined) {
      delete bounded[key]
    }
  }
  if (Buffer.byteLength(serialize(), 'utf8') > maxBytes && bounded.worktree.length > 0) {
    fitStringFieldToBudget(
      serialize,
      {
        get: () => bounded.worktree,
        set: (value) => {
          bounded.worktree = value
        }
      },
      maxBytes
    )
  }

  return { json: serialize(), payload: bounded }
}

export async function runDevflowPeek(
  options: DevflowPeekOptions,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<{ json: string; payload: DevflowPeekPayload }> {
  const maxBytes = parsePeekMaxBytes(options.maxBytes)
  const wantDiff = options.diff !== undefined
  const wantFile = options.file !== undefined
  const wantLog = options.logFile !== undefined
  const wantStatus = options.status || (!wantDiff && !wantFile && !wantLog)

  if (options.rev && !wantFile) {
    throw new RuntimeClientError('invalid_argument', '--rev requires --file <relpath>')
  }

  const needsVcs = wantStatus || wantDiff || Boolean(options.rev)
  const fallbackVcs: DetectedVcs = options.vcs === 'auto' ? 'none' : options.vcs
  const detected = needsVcs
    ? await detectWorkspaceVcs(options.worktreeRoot, options.vcs, runner)
    : { vcs: fallbackVcs }

  if (needsVcs && (detected.vcs === 'none' || detected.vcs === 'unknown')) {
    const detail = detected.probeError ? ` (${detected.probeError})` : ''
    throw new RuntimeClientError(
      'invalid_argument',
      `Could not detect a Git or Perforce workspace at: ${options.worktreeRoot}${detail}`,
      { vcs: detected.vcs, ...(detected.probeError ? { probeError: detected.probeError } : {}) }
    )
  }

  const result: Omit<DevflowPeekPayload, 'truncated' | 'totalBytes'> = {
    ok: true,
    vcs: detected.vcs,
    worktree: options.worktreeRoot
  }

  if (wantStatus) {
    result.status =
      detected.vcs === 'git'
        ? await readGitStatus(options.worktreeRoot, runner)
        : await readP4Status(options.worktreeRoot, detected.p4Info, runner)
  }

  if (wantDiff) {
    const diffArg = typeof options.diff === 'string' ? options.diff : undefined
    if (detected.vcs === 'git') {
      result.diff = await readGitDiff(options.worktreeRoot, diffArg, runner)
    } else {
      const cl = diffArg ?? options.cl
      result.diff = await readP4Diff(options.worktreeRoot, cl, runner)
    }
  }

  if (wantFile && options.file !== undefined) {
    const target = resolvePathInsideWorktree(options.worktreeRoot, options.file, {
      mustExist: !options.rev
    })
    const rawContent = options.rev
      ? detected.vcs === 'git'
        ? await readGitFileAtRev(options.worktreeRoot, options.rev, target.relativePath, runner)
        : await readP4FileAtRev(options.worktreeRoot, options.rev, target.absolutePath, runner)
      : readFileSync(target.absolutePath, 'utf8')
    const sliced = sliceFileLines(rawContent, options.start, options.end)
    result.file = {
      path: target.relativePath,
      rev: options.rev ?? null,
      ...sliced
    }
  }

  if (wantLog && options.logFile !== undefined) {
    const target = resolvePathInsideWorktree(options.worktreeRoot, options.logFile, {
      mustExist: true
    })
    const tail = options.tail ?? DEFAULT_LOG_TAIL_LINES
    const tailed = readTailLines(readFileSync(target.absolutePath, 'utf8'), tail)
    result.logFile = {
      path: target.relativePath,
      tail,
      ...tailed
    }
  }

  return serializeBoundedPeek(result, maxBytes)
}
