import type { DetectedWorkspaceVcs } from './p4-workspace-detect'

export type P4GuardRuleCode =
  | 'p4_no_git'
  | 'p4_no_unauthorized_submit'
  | 'p4_write_requires_numbered_cl'

export type P4GuardVerdict =
  | { allowed: true; warning?: string }
  | {
      allowed: false
      code: P4GuardRuleCode
      reason: string
      matchedSegment: string
    }

const P4_WRITE_SUBCOMMANDS = new Set([
  'edit',
  'add',
  'delete',
  'move',
  'rename',
  'reconcile',
  'rec'
])

// Global p4 flags before the subcommand that consume a separate following value token.
const P4_GLOBAL_VALUE_FLAGS = new Set([
  '-b',
  '-c',
  '-C',
  '-d',
  '-H',
  '-L',
  '-p',
  '-P',
  '-Q',
  '-r',
  '-u',
  '-x',
  '-z'
])

// Wrapper options that consume the immediately following argument token.
const WRAPPER_VALUE_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string', '-P', '-a', '--argv0']),
  sudo: new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-T', '-U']),
  nice: new Set(['-n']),
  timeout: new Set(['-k', '--kill-after', '-s', '--signal'])
}

const SHELL_WRAPPERS = new Set(['env', 'command', 'nohup', 'nice', 'sudo', 'timeout'])
const POSIX_SUBSHELLS = new Set(['sh', 'bash', 'zsh', 'dash'])
const POWERSHELL_BINARIES = new Set(['pwsh', 'powershell'])
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

type LexedSegment = {
  text: string
  tokens: string[]
}

/** Single-pass lexer that splits on shell separators and tokenizes with consistent quote/backslash semantics. */
function lexCommandSegments(command: string): LexedSegment[] {
  const segments: LexedSegment[] = []
  let segmentStart = 0
  let tokens: string[] = []
  let current = ''
  let hasToken = false
  let quote: "'" | '"' | null = null
  let escaped = false

  const flushToken = (): void => {
    if (hasToken) {
      tokens.push(current)
      current = ''
      hasToken = false
    }
  }

  const flushSegment = (endIndex: number): void => {
    flushToken()
    const text = command.slice(segmentStart, endIndex).trim()
    if (tokens.length > 0 && text) {
      segments.push({ text, tokens })
    }
    tokens = []
  }

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!
    if (escaped) {
      current += ch
      hasToken = true
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      const next = command[i + 1]
      if (next === ' ' || next === '\t' || next === '"' || next === "'" || next === '\\') {
        escaped = true
        hasToken = true
        continue
      }
      current += ch
      hasToken = true
      continue
    }
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      hasToken = true
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      flushSegment(i)
      segmentStart = i + 1
      continue
    }
    if (ch === '&' || ch === '|') {
      flushSegment(i)
      if (command[i + 1] === ch) {
        i += 1
      }
      segmentStart = i + 1
      continue
    }
    if (/\s/.test(ch)) {
      flushToken()
      continue
    }
    current += ch
    hasToken = true
  }
  flushSegment(command.length)
  return segments
}

function executableBaseName(token: string): string {
  const normalized = token.replaceAll('\\', '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase()
  return base.endsWith('.exe') || base.endsWith('.cmd') || base.endsWith('.bat')
    ? base.slice(0, -4)
    : base
}

function stripLeadingWrappers(tokens: readonly string[]): string[] {
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]!
    if (ENV_ASSIGNMENT.test(token)) {
      index += 1
      continue
    }
    const base = executableBaseName(token)
    if (!SHELL_WRAPPERS.has(base)) {
      break
    }
    const valueFlags = WRAPPER_VALUE_FLAGS[base]
    index += 1
    while (index < tokens.length) {
      const flag = tokens[index]!
      if (flag === '--') {
        index += 1
        break
      }
      if (!flag.startsWith('-')) {
        break
      }
      index += 1
      // Consume the separate value operand for known value-taking options (not `--opt=val`).
      if (valueFlags?.has(flag) && !flag.includes('=') && index < tokens.length) {
        index += 1
      }
    }
    // `timeout <duration> <cmd>` has one positional duration operand before the wrapped command.
    if (base === 'timeout' && index < tokens.length) {
      index += 1
    }
  }
  return tokens.slice(index)
}

/** Extract nested command strings passed to `cmd /c ...`, `sh -c ...`, or `pwsh -Command ...`. */
function extractNestedShellCommand(exe: string, args: readonly string[]): string | null {
  if (exe === 'cmd') {
    for (let i = 0; i < args.length; i += 1) {
      const lower = args[i]!.toLowerCase()
      if (lower === '/c' || lower === '/k') {
        const rest = args.slice(i + 1)
        return rest.length === 1 ? rest[0]! : rest.join(' ')
      }
    }
    return null
  }
  if (POSIX_SUBSHELLS.has(exe)) {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]!
      if (arg === '--') {
        break
      }
      if (arg === '-c' || arg === '-lc' || arg === '-cl') {
        return args[i + 1] ?? null
      }
    }
    return null
  }
  if (POWERSHELL_BINARIES.has(exe)) {
    for (let i = 0; i < args.length; i += 1) {
      const lower = args[i]!.toLowerCase()
      if (lower === '-c' || lower === '-command') {
        const rest = args.slice(i + 1)
        return rest.length === 1 ? rest[0]! : rest.join(' ')
      }
    }
    return null
  }
  return null
}

function extractP4Subcommand(
  args: readonly string[]
): { subcommand: string; subArgs: string[] } | null {
  let i = 0
  while (i < args.length) {
    const arg = args[i]!
    if (arg === '--') {
      i += 1
      break
    }
    if (!arg.startsWith('-')) {
      return { subcommand: arg.toLowerCase(), subArgs: args.slice(i + 1) }
    }
    if (P4_GLOBAL_VALUE_FLAGS.has(arg)) {
      i += 2
      continue
    }
    i += 1
  }
  if (i < args.length) {
    return { subcommand: args[i]!.toLowerCase(), subArgs: args.slice(i + 1) }
  }
  return null
}

function hasNumberedClFlag(subArgs: readonly string[]): boolean {
  for (let i = 0; i < subArgs.length; i += 1) {
    const arg = subArgs[i]!
    if (arg === '--') {
      break
    }
    if (arg === '-c') {
      const next = subArgs[i + 1]
      return typeof next === 'string' && /^\d+$/.test(next)
    }
    if (arg.startsWith('-c') && arg.length > 2) {
      return /^\d+$/.test(arg.slice(2))
    }
  }
  return false
}

type GuardScope = 'p4' | 'unknown'

function evaluateTokens(
  tokens: readonly string[],
  matchedSegment: string,
  allowSubmit: boolean,
  scope: GuardScope,
  depth = 0
): P4GuardVerdict {
  const stripped = stripLeadingWrappers(tokens)
  if (stripped.length === 0) {
    return { allowed: true }
  }
  const exe = executableBaseName(stripped[0]!)
  if (depth < 3) {
    const nested = extractNestedShellCommand(exe, stripped.slice(1))
    if (nested) {
      for (const seg of lexCommandSegments(nested)) {
        const verdict = evaluateTokens(seg.tokens, seg.text, allowSubmit, scope, depth + 1)
        if (!verdict.allowed) {
          return verdict
        }
      }
      return { allowed: true }
    }
  }
  if (exe === 'git') {
    if (scope === 'p4') {
      return {
        allowed: false,
        code: 'p4_no_git',
        reason: 'Git commands are forbidden inside a Perforce workspace.',
        matchedSegment
      }
    }
    return { allowed: true }
  }
  if (exe !== 'p4') {
    return { allowed: true }
  }
  const parsed = extractP4Subcommand(stripped.slice(1))
  if (!parsed) {
    return { allowed: true }
  }
  if (parsed.subcommand === 'submit' && !allowSubmit) {
    return {
      allowed: false,
      code: 'p4_no_unauthorized_submit',
      reason: 'p4 submit is blocked in Perforce workspaces without explicit authorization.',
      matchedSegment
    }
  }
  if (
    scope === 'p4' &&
    P4_WRITE_SUBCOMMANDS.has(parsed.subcommand) &&
    !hasNumberedClFlag(parsed.subArgs)
  ) {
    return {
      allowed: false,
      code: 'p4_write_requires_numbered_cl',
      reason: `Perforce write command \`p4 ${parsed.subcommand}\` requires a numbered changelist (\`-c <CL>\`); default CL is forbidden.`,
      matchedSegment
    }
  }
  return { allowed: true }
}

/** Guard an already-tokenized argv invocation (safe for Windows paths with spaces/backslashes). */
export function evaluateP4ArgvGuard(
  program: string,
  args: readonly string[],
  options: { isP4Workspace?: boolean; vcs?: DetectedWorkspaceVcs; allowSubmit?: boolean } = {}
): P4GuardVerdict {
  const scope: GuardScope | null =
    options.vcs === 'p4' || (options.vcs === undefined && options.isP4Workspace !== false)
      ? 'p4'
      : options.vcs === 'unknown'
        ? 'unknown'
        : null
  if (!scope) {
    return { allowed: true }
  }
  return evaluateTokens(
    [program, ...args],
    [program, ...args].join(' '),
    options.allowSubmit === true,
    scope
  )
}

/** Deterministic code-level safety guard for commands targeting a Perforce (or probe-uncertain `unknown`) workspace. */
export function evaluateP4CommandGuard(input: {
  command: string
  cwd?: string
  isP4Workspace: boolean
  vcs?: DetectedWorkspaceVcs
  allowSubmit?: boolean
}): P4GuardVerdict {
  const scope: GuardScope | null =
    input.vcs === 'p4' || input.isP4Workspace ? 'p4' : input.vcs === 'unknown' ? 'unknown' : null
  if (!scope) {
    return { allowed: true }
  }
  const allowSubmit = input.allowSubmit === true
  for (const segment of lexCommandSegments(input.command)) {
    const verdict = evaluateTokens(segment.tokens, segment.text, allowSubmit, scope)
    if (!verdict.allowed) {
      return verdict
    }
  }
  return scope === 'unknown'
    ? {
        allowed: true,
        warning:
          'Perforce workspace probe failed (vcs=unknown); explicit p4 submit remains blocked.'
      }
    : { allowed: true }
}

/** Deterministic P4 hard-guard instruction injected automatically into workers launched in Perforce checkouts. */
export function buildP4WorkerGuardNote(worktreePath: string): string {
  return [
    '[Orca Perforce Workspace Guard]',
    `Target workspace (${worktreePath}) is a Perforce (P4) checkout. Enforce these hard rules:`,
    '- Never run `git` commands inside this Perforce workspace.',
    '- Never run `p4 submit` unless explicitly authorized by the user.',
    '- Never leave edits in the `default` changelist: create a numbered CL (`orca devflow p4 create-cl --worktree <path> --description ... --json`) and pass `-c <CL>` on every `p4 edit|add|delete|move|reconcile` command.'
  ].join('\n')
}
