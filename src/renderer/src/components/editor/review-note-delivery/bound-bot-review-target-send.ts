import type {
  ReviewNoteSendResult,
  ReviewNoteTarget,
  ReviewNoteTargetSnapshot
} from '#shared/review-bridge/review-note-target-contract'
import { errorMessage } from '#shared/errors/error-message'
import { translate } from '@/i18n/i18n'
import type { ReviewBridgeApi } from '../../../../../preload/api/review-bridge'

export type BoundBotReviewSendOutcome =
  | { ok: true; botName: string; messageId: string }
  | { ok: false; message: string }

/** Invoke the preload review bridge to deliver formatted review notes directly to the bound bot session. */
export async function deliverNotesToBoundBotTarget(args: {
  worktreePath: string
  prompt: string
  expectedTarget?: ReviewNoteTargetSnapshot
  api: Pick<ReviewBridgeApi, 'sendNotes'> | undefined
}): Promise<BoundBotReviewSendOutcome> {
  const trimmed = args.prompt.trim()
  if (!trimmed) {
    return {
      ok: false,
      message: translate(
        'components.editor.reviewNotesSendMenu.emptyNotes',
        'Review notes are empty.'
      )
    }
  }
  if (!args.api) {
    return {
      ok: false,
      message: translate(
        'components.editor.reviewNotesSendMenu.bridgeUnavailable',
        'Review bridge is unavailable in this environment.'
      )
    }
  }
  try {
    const result: ReviewNoteSendResult = await args.api.sendNotes({
      worktreePath: args.worktreePath,
      formattedNotes: trimmed,
      ...(args.expectedTarget ? { expectedTarget: args.expectedTarget } : {})
    })
    return result.ok
      ? { ok: true, botName: result.botName, messageId: result.messageId }
      : { ok: false, message: result.message }
  } catch (error) {
    return { ok: false, message: errorMessage(error) }
  }
}

export function reviewTargetSecondaryText(target: ReviewNoteTarget, fallbackLabel: string): string {
  const parts = [fallbackLabel]
  if (target.subject) {
    parts.push(target.subject)
  } else if (target.chatId) {
    parts.push(target.chatId.slice(0, 8))
  }
  return parts.join(' · ')
}
