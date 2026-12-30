import { runProcess } from '@orca/process-host'
import { errorMessage } from '#shared/errors/error-message'
import { evaluateP4ArgvGuard } from '#shared/p4-guard/p4-command-guard'
import { RuntimeClientError } from '../runtime/connection/types'

const P4_TIMEOUT_MS = 30_000
const CREATED_CL_PATTERN = /\bChange\s+(\d+)\s+created\b/i

export type P4ChangeRunResult = {
  exitCode: number
  stdout: string
  stderr: string
}

export type P4ChangeRunner = (args: {
  worktreeRoot: string
  stdin: Buffer
}) => Promise<P4ChangeRunResult>

/** Build a standard `p4 change -i` form as pure UTF-8 bytes with zero BOM. */
export function buildP4ChangeForm(rawDescription: string): Buffer {
  const withoutBom = rawDescription.replace(/^\uFEFF/, '')
  const normalized = withoutBom.replace(/\r\n?/g, '\n').trim()
  if (!normalized) {
    throw new RuntimeClientError('invalid_argument', '--description requires non-blank text')
  }
  const indented = normalized
    .split('\n')
    .map((line) => `\t${line}`)
    .join('\n')
  const form = `Change:\tnew\n\nDescription:\n${indented}\n`
  return Buffer.from(form, 'utf8')
}

export function parseCreatedClNumber(stdout: string): string | null {
  const match = CREATED_CL_PATTERN.exec(stdout)
  return match?.[1] ?? null
}

async function defaultRunP4Change({
  worktreeRoot,
  stdin
}: {
  worktreeRoot: string
  stdin: Buffer
}): Promise<P4ChangeRunResult> {
  try {
    const result = await runProcess({
      program: 'p4',
      args: ['-d', worktreeRoot, 'change', '-i'],
      cwd: worktreeRoot,
      input: stdin,
      timeoutMs: P4_TIMEOUT_MS
    })
    if (result.timedOut) {
      throw new RuntimeClientError('runtime_timeout', 'p4 change -i timed out after 30 seconds.')
    }
    return {
      exitCode: result.code ?? 1,
      stdout: result.stdout,
      stderr: result.stderr
    }
  } catch (error) {
    if (error instanceof RuntimeClientError) {
      throw error
    }
    const errno = error instanceof Error && 'code' in error ? error.code : undefined
    throw new RuntimeClientError(
      'command_failed',
      errno === 'ENOENT'
        ? 'Perforce CLI (`p4`) was not found on PATH.'
        : `Failed to execute p4 change -i: ${errorMessage(error)}`
    )
  }
}

export async function createP4Changelist(
  worktreeRoot: string,
  description: string,
  runP4: P4ChangeRunner = defaultRunP4Change
): Promise<{ ok: true; cl: string }> {
  const verdict = evaluateP4ArgvGuard('p4', ['-d', worktreeRoot, 'change', '-i'], {
    isP4Workspace: true
  })
  if (!verdict.allowed) {
    throw new RuntimeClientError('invalid_argument', verdict.reason, { code: verdict.code })
  }
  const stdin = buildP4ChangeForm(description)
  const result = await runP4({ worktreeRoot, stdin })
  if (result.exitCode !== 0) {
    const detail = (result.stderr || result.stdout).trim() || `exit code ${result.exitCode}`
    throw new RuntimeClientError('command_failed', `p4 change -i failed: ${detail}`)
  }
  const cl = parseCreatedClNumber(result.stdout)
  if (!cl) {
    throw new RuntimeClientError(
      'command_failed',
      `Could not parse changelist number from p4 change -i output: ${result.stdout.trim()}`
    )
  }
  return { ok: true, cl }
}
