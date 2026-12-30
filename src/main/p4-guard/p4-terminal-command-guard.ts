import { evaluateP4ArgvGuard, evaluateP4CommandGuard } from '#shared/p4-guard/p4-command-guard'
import {
  defaultVcsCommandRunner,
  detectWorkspaceVcs,
  type VcsCommandRunner
} from '#shared/p4-guard/p4-workspace-detect'

export type TerminalCommandGuardScope = {
  cwd?: string | null
  wslDistro?: string | null
  remote?: boolean
}

export type TerminalCommandGuardScopeInput =
  | TerminalCommandGuardScope
  | (() => Promise<TerminalCommandGuardScope | undefined> | TerminalCommandGuardScope | undefined)

function evaluateCandidate(
  command: string | readonly string[],
  options: { isP4Workspace: boolean; vcs?: 'git' | 'p4' | 'none' | 'unknown'; cwd?: string }
) {
  if (typeof command === 'string') {
    return evaluateP4CommandGuard({
      command,
      cwd: options.cwd,
      isP4Workspace: options.isP4Workspace,
      vcs: options.vcs
    })
  }
  if (command.length === 0) {
    return { allowed: true as const }
  }
  return evaluateP4ArgvGuard(command[0]!, command.slice(1), {
    isP4Workspace: options.isP4Workspace,
    vcs: options.vcs
  })
}

/** Enforce P4 safety guard on Orca-controlled terminal command boundaries with O(1) fast-path for ordinary input. */
export async function assertP4TerminalCommandAllowed(
  command: string | readonly string[],
  scopeInput?: TerminalCommandGuardScopeInput,
  runner: VcsCommandRunner = defaultVcsCommandRunner
): Promise<void> {
  // Fast pre-filter: skip workspace VCS detection completely unless the command matches a guarded git/p4 pattern.
  const hypothetical = evaluateCandidate(command, { isP4Workspace: true })
  if (hypothetical.allowed) {
    return
  }
  const scope = typeof scopeInput === 'function' ? await scopeInput() : scopeInput
  if (!scope?.cwd || scope.remote || scope.wslDistro) {
    return
  }
  const detected = await detectWorkspaceVcs(scope.cwd, 'auto', runner)
  const verdict = evaluateCandidate(command, {
    cwd: scope.cwd,
    isP4Workspace: detected.vcs === 'p4',
    vcs: detected.vcs
  })
  if (!verdict.allowed) {
    throw new Error(`[P4 Guard: ${verdict.code}] ${verdict.reason}`)
  }
}
