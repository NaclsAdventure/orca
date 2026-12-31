import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import type { CommandSpec } from '../discovery/command-spec'

export const DEVFLOW_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['devflow', 'dispatch', 'inspect'],
    summary: 'Inspect a bot item and its associated live and finished workers',
    usage: 'orca devflow dispatch inspect --item <n> [--bot <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'item', 'bot'],
    notes: [
      'Returns the item summary and deduplicated associated workers partitioned into live and finished lists.'
    ]
  },
  {
    path: ['devflow', 'dispatch', 'ensure'],
    summary: 'Idempotently continue or start a worker associated with a bot item',
    usage:
      'orca devflow dispatch ensure --item <n> --request-id <id> [--worktree <sel>] [--repo <project>] [--agent <agent>] [--model <model>] [--effort <level>] [--subject <title>] (--body <text> | --body-file <path>) [--mode auto|continue|new] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'item',
      'request-id',
      'worktree',
      'repo',
      'agent',
      'model',
      'effort',
      'subject',
      'body',
      'body-file',
      'mode'
    ],
    notes: [
      'Replaying the same --request-id with identical inputs returns the cached receipt without launching a duplicate worker; differing inputs fail.',
      '--mode auto continues a single associated worker, refuses when multiple live workers are ambiguous, or starts a new worker bound to --item when none exist.'
    ]
  },
  {
    path: ['devflow', 'peek'],
    summary: 'Read-only bounded workspace evidence peek for Git and Perforce workspaces',
    usage:
      'orca devflow peek --worktree <path-or-selector> [--vcs auto|git|p4] [--rev <ref>] [--cl <id>] [--status] [--diff [<range-or-cl>]] [--file <relpath> --start <n> --end <n>] [--log-file <path> --tail <n>] [--max-bytes <n>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'worktree',
      'vcs',
      'rev',
      'cl',
      'status',
      'diff',
      'file',
      'start',
      'end',
      'log-file',
      'tail',
      'max-bytes'
    ],
    booleanFlags: ['status'],
    notes: [
      '--vcs auto detects Git via upward .git lookup first and probes Perforce via p4 info only when no .git exists.',
      'All --file and --log-file paths are strictly contained within the resolved worktree root.',
      '--max-bytes defaults to 12288 (max 65536); oversized responses truncate cleanly with truncated: true and totalBytes.'
    ]
  },
  {
    path: ['devflow', 'p4', 'create-cl'],
    summary: 'Create a numbered Perforce pending changelist using UTF-8 without BOM',
    usage:
      'orca devflow p4 create-cl --worktree <path> (--description <text> | --description-file <path>) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'description', 'description-file'],
    notes: [
      'Writes a standard Change: new form as BOM-free UTF-8 bytes directly to `p4 -d <path> change -i` stdin.'
    ]
  },
  {
    path: ['devflow', 'p4', 'guard-check'],
    summary: 'Evaluate deterministic Perforce safety guard rules against a command',
    usage:
      'orca devflow p4 guard-check --worktree <path-or-selector> --command <cmd> [--allow-submit] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'command', 'allow-submit'],
    booleanFlags: ['allow-submit'],
    notes: [
      'Exits 0 when allowed and non-zero when blocked (forbids git in P4 workspaces, unauthorized p4 submit, and p4 write commands without -c <CL>).'
    ]
  },
  {
    path: ['devflow', 'review-target', 'set'],
    summary: 'Bind a workspace to a target bot session for direct Diff review note delivery',
    usage:
      'orca devflow review-target set --worktree <path-or-selector> --bot <name> [--chat <id>] [--item <n>] [--subject <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'bot', 'chat', 'item', 'subject'],
    notes: [
      'Stores binding inside .git/.../info/orca-review-target.json (or ~/.orca/review-targets) without polluting git status or git diff.'
    ]
  },
  {
    path: ['devflow', 'review-target', 'get'],
    summary: 'Show the bound bot review target for a workspace',
    usage: 'orca devflow review-target get --worktree <path-or-selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['devflow', 'review-target', 'clear'],
    summary: 'Remove the bound bot review target for a workspace',
    usage: 'orca devflow review-target clear --worktree <path-or-selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['devflow', 'workflow-config', 'apply-patch'],
    summary:
      'Deep-merge, validate, and atomically apply a JSON patch to local workflow-config.json',
    usage: 'orca devflow workflow-config apply-patch --patch-file <path> [--dry-run] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'patch-file', 'dry-run'],
    booleanFlags: ['dry-run'],
    notes: [
      'Deep-merges plain objects so unknown keys at root and inside nested sections (such as workflow) are preserved.',
      'Pass --dry-run to validate and preview the merged JSON without writing to disk.'
    ]
  }
]
