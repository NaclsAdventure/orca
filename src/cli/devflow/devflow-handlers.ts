import { evaluateP4CommandGuard } from '#shared/p4-guard/p4-command-guard'
import { detectWorkspaceVcs } from '#shared/p4-guard/p4-workspace-detect'
import {
  clearReviewNoteTarget,
  readReviewNoteTarget,
  writeReviewNoteTarget
} from '#shared/review-bridge/review-note-target-store'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  ensureItemDispatch,
  inspectItemDispatches,
  parseDispatchMode,
  type DevflowEnsureResult,
  type DevflowInspectResult
} from './devflow-dispatch'
import { createP4Changelist } from './devflow-p4-cl'
import { runDevflowPeek, type DevflowPeekPayload } from './devflow-peek'
import { parseVcsMode } from './devflow-peek-vcs'
import { applyWorkflowConfigPatch } from './devflow-workflow-config'
import { resolveWorktreeDirectory } from './devflow-worktree-path'

function readOptionalStrictPositiveInt(
  flags: Map<string, string | boolean>,
  name: string
): number | undefined {
  if (!flags.has(name)) {
    return undefined
  }
  const value = getOptionalPositiveIntegerFlag(flags, name)
  if (value === undefined) {
    throw new RuntimeClientError('invalid_argument', `--${name} requires a positive integer`)
  }
  return value
}

function formatInspectText(result: DevflowInspectResult): string {
  const lines = [
    `Item #${result.item.number} [${result.item.status}] ${result.item.title}`,
    `Workers: ${result.counts.total} total (${result.counts.live} live, ${result.counts.finished} finished)`
  ]
  for (const worker of result.workers) {
    const tag = worker.live ? 'live' : 'finished'
    lines.push(
      `- ${worker.dispatchId} [${worker.state}/${tag}]${worker.title ? ` ${worker.title}` : ''}`
    )
  }
  return lines.join('\n')
}

function formatEnsureText(result: DevflowEnsureResult): string {
  const replay = result.replayed ? ' (replayed)' : ''
  return `${result.action}${replay}: item #${result.item} -> dispatch:${result.dispatchId} [request-id=${result.requestId}]`
}

function formatPeekText(payload: DevflowPeekPayload): string {
  const sections = [`[${payload.vcs}] ${payload.worktree}`]
  if (payload.status) {
    if ('raw' in payload.status) {
      sections.push(payload.status.raw || '(clean)')
    } else {
      const cls = Object.entries(payload.status.openedByCl)
        .map(([cl, list]) => `${cl}:${list.length}`)
        .join(', ')
      sections.push(
        `opened=${payload.status.totalOpened} defaultPollution=${payload.status.hasDefaultClPollution} unresolved=${payload.status.unresolvedCount}${cls ? ` (${cls})` : ''}`
      )
    }
  }
  if (payload.diff) {
    sections.push(payload.diff.content || '(empty diff)')
  }
  if (payload.file) {
    sections.push(
      `--- ${payload.file.path} (${payload.file.startLine}-${payload.file.endLine}/${payload.file.totalLines}) ---\n${payload.file.content}`
    )
  }
  if (payload.logFile) {
    sections.push(
      `--- ${payload.logFile.path} (tail ${payload.logFile.tail}/${payload.logFile.totalLines}) ---\n${payload.logFile.content}`
    )
  }
  if (payload.truncated) {
    sections.push(`[truncated; totalBytes=${payload.totalBytes}]`)
  }
  return sections.join('\n')
}

export const DEVFLOW_HANDLERS: Record<string, CommandHandler> = {
  'devflow dispatch inspect': async ({ flags, client, json }) => {
    const result = await inspectItemDispatches(client, {
      item: getRequiredStringFlag(flags, 'item'),
      bot: getPresentNonBlankStringFlag(flags, 'bot')
    })
    console.log(json ? JSON.stringify(result) : formatInspectText(result))
  },

  'devflow dispatch ensure': async (ctx) => {
    const { flags, cwd, json } = ctx
    const body = (await readTextOrFileFlag(flags, cwd, 'body', true)) ?? ''
    const result = await ensureItemDispatch(ctx, {
      item: getRequiredStringFlag(flags, 'item'),
      requestId: getRequiredStringFlag(flags, 'request-id'),
      mode: parseDispatchMode(getPresentNonBlankStringFlag(flags, 'mode')),
      body,
      subject: getOptionalStringFlag(flags, 'subject'),
      worktree: getPresentNonBlankStringFlag(flags, 'worktree'),
      repo: getPresentNonBlankStringFlag(flags, 'repo'),
      agent: getPresentNonBlankStringFlag(flags, 'agent'),
      model: getPresentNonBlankStringFlag(flags, 'model'),
      effort: getPresentNonBlankStringFlag(flags, 'effort')
    })
    console.log(json ? JSON.stringify(result) : formatEnsureText(result))
  },

  'devflow peek': async (ctx) => {
    const { flags, cwd, json } = ctx
    const worktreeRoot = await resolveWorktreeDirectory(
      getRequiredStringFlag(flags, 'worktree'),
      cwd,
      () => ctx.client
    )
    const rawDiff = flags.get('diff')
    if (typeof rawDiff === 'string' && rawDiff.trim() === '') {
      throw new RuntimeClientError('invalid_argument', '--diff value must not be empty')
    }
    const output = await runDevflowPeek({
      worktreeRoot,
      vcs: parseVcsMode(getPresentNonBlankStringFlag(flags, 'vcs')),
      rev: getPresentNonBlankStringFlag(flags, 'rev'),
      cl: getPresentNonBlankStringFlag(flags, 'cl'),
      status: flags.has('status'),
      diff: rawDiff === undefined ? undefined : typeof rawDiff === 'string' ? rawDiff.trim() : true,
      file: getPresentNonBlankStringFlag(flags, 'file'),
      start: readOptionalStrictPositiveInt(flags, 'start'),
      end: readOptionalStrictPositiveInt(flags, 'end'),
      logFile: getPresentNonBlankStringFlag(flags, 'log-file'),
      tail: readOptionalStrictPositiveInt(flags, 'tail'),
      maxBytes: readOptionalStrictPositiveInt(flags, 'max-bytes')
    })
    console.log(json ? output.json : formatPeekText(output.payload))
  },

  'devflow p4 create-cl': async (ctx) => {
    const { flags, cwd, json } = ctx
    const worktreeRoot = await resolveWorktreeDirectory(
      getRequiredStringFlag(flags, 'worktree'),
      cwd,
      () => ctx.client
    )
    const description = (await readTextOrFileFlag(flags, cwd, 'description', true)) ?? ''
    const result = await createP4Changelist(worktreeRoot, description)
    console.log(json ? JSON.stringify(result) : `Created Perforce changelist ${result.cl}`)
  },

  'devflow p4 guard-check': async (ctx) => {
    const { flags, cwd, json } = ctx
    const worktreeRoot = await resolveWorktreeDirectory(
      getRequiredStringFlag(flags, 'worktree'),
      cwd,
      () => ctx.client
    )
    const command = getRequiredStringFlag(flags, 'command')
    const allowSubmit = flags.has('allow-submit')
    const detected = await detectWorkspaceVcs(worktreeRoot, 'auto')
    const p4 = detected.vcs === 'p4'
    const verdict = evaluateP4CommandGuard({
      command,
      cwd: worktreeRoot,
      isP4Workspace: p4,
      vcs: detected.vcs,
      allowSubmit
    })
    if (!verdict.allowed) {
      process.exitCode = 1
    }
    const payload = {
      ok: verdict.allowed,
      worktree: worktreeRoot,
      vcs: detected.vcs,
      isP4Workspace: p4,
      ...(detected.probeError ? { probeError: detected.probeError } : {}),
      ...verdict
    }
    console.log(
      json
        ? JSON.stringify(payload)
        : verdict.allowed
          ? `ALLOWED (vcs=${detected.vcs}${detected.probeError ? `, probeError=${detected.probeError}` : ''})`
          : `BLOCKED [${verdict.code}]: ${verdict.reason}`
    )
  },

  'devflow review-target set': async (ctx) => {
    const { flags, cwd, json } = ctx
    const worktreeRoot = await resolveWorktreeDirectory(
      getRequiredStringFlag(flags, 'worktree'),
      cwd,
      () => ctx.client
    )
    const target = await writeReviewNoteTarget(worktreeRoot, {
      bot: getRequiredStringFlag(flags, 'bot'),
      chatId: getPresentNonBlankStringFlag(flags, 'chat'),
      itemNumber: readOptionalStrictPositiveInt(flags, 'item'),
      subject: getOptionalStringFlag(flags, 'subject')
    })
    const payload = { ok: true, worktree: worktreeRoot, target }
    console.log(
      json
        ? JSON.stringify(payload)
        : `Bound review target for ${worktreeRoot} -> bot:${target.bot}${target.itemNumber ? ` #${target.itemNumber}` : ''}`
    )
  },

  'devflow review-target get': async (ctx) => {
    const { flags, cwd, json } = ctx
    const worktreeRoot = await resolveWorktreeDirectory(
      getRequiredStringFlag(flags, 'worktree'),
      cwd,
      () => ctx.client
    )
    const target = await readReviewNoteTarget(worktreeRoot)
    const payload = { ok: true, worktree: worktreeRoot, target }
    console.log(
      json
        ? JSON.stringify(payload)
        : target
          ? `bot:${target.bot}${target.itemNumber ? ` #${target.itemNumber}` : ''}${target.chatId ? ` chat:${target.chatId}` : ''}`
          : 'No review target bound.'
    )
  },

  'devflow review-target clear': async (ctx) => {
    const { flags, cwd, json } = ctx
    const worktreeRoot = await resolveWorktreeDirectory(
      getRequiredStringFlag(flags, 'worktree'),
      cwd,
      () => ctx.client
    )
    const cleared = await clearReviewNoteTarget(worktreeRoot)
    const payload = { ok: true, worktree: worktreeRoot, cleared }
    console.log(
      json
        ? JSON.stringify(payload)
        : cleared
          ? `Cleared review target for ${worktreeRoot}`
          : 'No review target was bound.'
    )
  },

  'devflow workflow-config apply-patch': async (ctx) => {
    const { flags, cwd, json } = ctx
    const result = await applyWorkflowConfigPatch({
      patchFile: getRequiredStringFlag(flags, 'patch-file'),
      cwd,
      dryRun: flags.has('dry-run')
    })
    console.log(
      json
        ? JSON.stringify(result)
        : result.dryRun
          ? `Dry run valid for ${result.path} (changed=${result.changed}):\n${result.mergedJson}`
          : `Applied workflow config patch to ${result.path}`
    )
  }
}
