export type P4GuardRuleCode =
  | 'p4_no_git'
  | 'p4_no_unauthorized_submit'
  | 'p4_write_requires_numbered_cl'

export type P4GuardVerdict =
  | { allowed: true }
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

const SHELL_WRAPPERS = new Set(['env', 'command', 'nohup', 'nice', 'sudo'])
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** Split a shell command line into individual command segments across `;`, `&&`, `||`, `|`, `&`, `\n`. */
function splitCommandSegments(command: string): string[] {
  const segments: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let escaped = false

  const flush = (): void => {
    const trimmed = current.trim()
    if (trimmed) {
      segments.push(trimmed)
    }
    current = ''
  }

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      current += ch
      escaped = true
      continue
    }
    if (quote) {
      if (ch === quote) {
        quote = null
      }
      current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      flush()
      continue
    }
    if (ch === '&' || ch === '|') {
      flush()
      if (command[i + 1] === ch) {
        i += 1
      }
      continue
    }
    current += ch
  }
  flush()
  return segments
}

function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let escaped = false

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      const next = segment[i + 1]
      if (next === ' ' || next === '\t' || next === '"' || next === "'" || next === '\\') {
        escaped = true
        continue
      }
      current += ch
      continue
    }
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) {
    tokens.push(current)
  }
  return tokens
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
    if (SHELL_WRAPPERS.has(base)) {
      index += 1
      while (index < tokens.length && tokens[index]!.startsWith('-')) {
        index += 1
      }
      continue
    }
    if (base === 'timeout') {
      index += 1
      while (index < tokens.length && tokens[index]!.startsWith('-')) {
        index += 1
      }
      // Skip the duration operand of `timeout <duration> <cmd>`.
      if (index < tokens.length) {
        index += 1
      }
      continue
    }
    break
  }
  return tokens.slice(index)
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
    // Compact form like `-ztag`, `-cclient`, `-d/path`, or boolean flags like `-s`, `-q`.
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
      const inline = arg.slice(2)
      return /^\d+$/.test(inline)
    }
  }
  return false
}

function evaluateTokens(
  tokens: readonly string[],
  matchedSegment: string,
  allowSubmit: boolean
): P4GuardVerdict {
  const stripped = stripLeadingWrappers(tokens)
  if (stripped.length === 0) {
    return { allowed: true }
  }
  const exe = executableBaseName(stripped[0]!)
  if (exe === 'git') {
    return {
      allowed: false,
      code: 'p4_no_git',
      reason: 'Git commands are forbidden inside a Perforce workspace.',
      matchedSegment
    }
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
  if (P4_WRITE_SUBCOMMANDS.has(parsed.subcommand) && !hasNumberedClFlag(parsed.subArgs)) {
    return {
      allowed: false,
      code: 'p4_write_requires_numbered_cl',
      reason: `Perforce write command \`p4 ${parsed.subcommand}\` requires a numbered changelist (\`-c <CL>\`); default CL is forbidden.`,
      matchedSegment
    }
  }
  return { allowed: true }
}

function evaluateSegment(segment: string, allowSubmit: boolean): P4GuardVerdict {
  return evaluateTokens(tokenizeSegment(segment), segment, allowSubmit)
}

/** Guard an already-tokenized argv invocation (safe for Windows paths with spaces/backslashes). */
export function evaluateP4ArgvGuard(
  program: string,
  args: readonly string[],
  options: { isP4Workspace?: boolean; allowSubmit?: boolean } = {}
): P4GuardVerdict {
  if (options.isP4Workspace === false) {
    return { allowed: true }
  }
  return evaluateTokens(
    [program, ...args],
    [program, ...args].join(' '),
    options.allowSubmit === true
  )
}

/** Deterministic code-level safety guard for commands targeting a Perforce workspace. */
export function evaluateP4CommandGuard(input: {
  command: string
  cwd?: string
  isP4Workspace: boolean
  allowSubmit?: boolean
}): P4GuardVerdict {
  if (!input.isP4Workspace) {
    return { allowed: true }
  }
  const allowSubmit = input.allowSubmit === true
  for (const segment of splitCommandSegments(input.command)) {
    const verdict = evaluateSegment(segment, allowSubmit)
    if (!verdict.allowed) {
      return verdict
    }
  }
  return { allowed: true }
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
