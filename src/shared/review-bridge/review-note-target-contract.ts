export const REVIEW_NOTE_TARGET_GET_CHANNEL = 'reviewBridge:getTarget'
export const REVIEW_NOTE_TARGET_SEND_CHANNEL = 'reviewBridge:sendNotes'

export type ReviewNoteTarget = {
  /** Target bot name or id. */
  bot: string
  /** Optional target chat session id (or canonical root) on the bot. */
  chatId?: string
  /** Optional associated bot item number (used to resolve owning chat when chatId is omitted). */
  itemNumber?: number
  /** Optional default mail subject when sending review notes. */
  subject?: string
  updatedAt: string
}

export type ReviewNoteTargetSnapshot = Pick<
  ReviewNoteTarget,
  'bot' | 'chatId' | 'itemNumber' | 'updatedAt'
>

export type ReviewNoteSendRequest = {
  worktreePath: string
  formattedNotes: string
  /** Snapshot displayed in the Send menu; main rejects delivery if disk binding changed. */
  expectedTarget?: ReviewNoteTargetSnapshot
}

export type ReviewNoteSendResult =
  | {
      ok: true
      botId: string
      botName: string
      sessionId: string
      messageId: string
      itemNumber?: number
    }
  | {
      ok: false
      code:
        | 'no_target'
        | 'target_changed'
        | 'item_mismatch'
        | 'runtime_unavailable'
        | 'bot_not_found'
        | 'empty_notes'
        | 'delivery_failed'
      message: string
    }

export function formatReviewTargetPrimaryLabel(target: ReviewNoteTarget): string {
  return target.itemNumber !== undefined ? `${target.bot} #${target.itemNumber}` : target.bot
}
