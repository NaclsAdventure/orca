import type { BotItem } from '#shared/bots/items/bot-items'
import type { BotWorkChoices } from '#shared/bots/settings/bot-work-choices'
import type { BotWorkerSummary } from '#shared/bots/work/bot-work-list'
import { getCachedWorkflowConfig } from '../../workflow-config/workflow-config-store'

const DISABLED_VALUES = new Set(['0', 'false', 'off'])

export const BOT_FOCUS_ENV = 'ORCA_BOT_FOCUS'

export const BOT_FOCUS_NEEDS_YOU_RULE =
  '- Needs you boundary: trigger Needs you only for (1) requirement or architecture conflicts that change a contract, (2) human-only actions (login, 2FA, approval, or subjective sign-off), (3) irreversible external actions (pushing to main, publishing/releasing, or destructive operations), or (4) two consecutive failed fix attempts. Decide routine implementation details autonomously and record the choice on the item.'

/** Enabled by default; ORCA_BOT_FOCUS env overrides local workflow-config.json `botFocusEnabled`. */
export function botFocusEnabled(
  env: NodeJS.ProcessEnv = process.env,
  configEnabled: boolean | undefined = getCachedWorkflowConfig(env).botFocusEnabled
): boolean {
  const raw = env[BOT_FOCUS_ENV]
  if (raw !== undefined) {
    return !DISABLED_VALUES.has(raw.trim().toLowerCase())
  }
  return configEnabled ?? true
}

export function botFocusCoreRules(
  questionsMode: BotWorkChoices['questions'],
  enabled = botFocusEnabled()
): readonly string[] {
  return enabled && questionsMode === 'needs-you' ? [BOT_FOCUS_NEEDS_YOU_RULE] : []
}

/** Suppress every-5th-turn unanswered reminder text while letting native turn counting proceed. */
export function focusUnansweredNoteText(noteText: string, enabled = botFocusEnabled()): string {
  return enabled ? '' : noteText
}

type FocusItemLike = Pick<BotItem, 'links'> & Partial<Pick<BotItem, 'chat'>>
export type BotFocusWorkerSummary = BotWorkerSummary & { chatId?: string }

/** Scope activeWork inputs to a single Side Chat so sibling topic tabs do not bleed into each other. */
export function scopeActiveWorkForFocusChat<
  I extends FocusItemLike,
  W extends BotFocusWorkerSummary
>(
  items: readonly I[],
  workers: readonly W[],
  unread: number,
  unreadPlanned: number,
  focusChatId?: string,
  normalizeChatId: (id: string) => string = (id) => id,
  preFiltered = false
): {
  items: readonly I[]
  workers: readonly W[]
  unread: number
  unreadPlanned: number
} {
  if (!focusChatId) {
    return { items, workers, unread, unreadPlanned }
  }
  const target = normalizeChatId(focusChatId)
  const scopedItems = items.filter(
    (item) => item.chat?.id !== undefined && normalizeChatId(item.chat.id) === target
  )
  const ownDispatches = new Set(
    scopedItems.flatMap(({ links }) =>
      links.flatMap((link) => (link.kind === 'dispatch' ? [link.ref, link.latest ?? link.ref] : []))
    )
  )
  const scopedWorkers = workers.filter(
    (worker) =>
      (worker.chatId !== undefined && normalizeChatId(worker.chatId) === target) ||
      ownDispatches.has(worker.dispatchId)
  )
  return {
    items: scopedItems,
    workers: scopedWorkers,
    unread: preFiltered ? unread : 0,
    unreadPlanned: preFiltered ? unreadPlanned : 0
  }
}
