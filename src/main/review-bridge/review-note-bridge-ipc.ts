import { ipcMain, type WebContents } from 'electron'
import {
  REVIEW_NOTE_TARGET_GET_CHANNEL,
  REVIEW_NOTE_TARGET_SEND_CHANNEL,
  type ReviewNoteSendRequest
} from '#shared/review-bridge/review-note-target-contract'
import { readReviewNoteTarget } from '#shared/review-bridge/review-note-target-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

function isExpectedTarget(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  return (
    'bot' in value &&
    typeof value.bot === 'string' &&
    'updatedAt' in value &&
    typeof value.updatedAt === 'string' &&
    (!('chatId' in value) || value.chatId === undefined || typeof value.chatId === 'string') &&
    (!('itemNumber' in value) ||
      value.itemNumber === undefined ||
      typeof value.itemNumber === 'number')
  )
}

function isSendRequest(value: unknown): value is ReviewNoteSendRequest {
  return (
    typeof value === 'object' &&
    value !== null &&
    'worktreePath' in value &&
    typeof value.worktreePath === 'string' &&
    'formattedNotes' in value &&
    typeof value.formattedNotes === 'string' &&
    (!('expectedTarget' in value) ||
      value.expectedTarget === undefined ||
      isExpectedTarget(value.expectedTarget))
  )
}

export function registerReviewBridgeIpcHandlers(
  getRuntime: () => OrcaRuntimeService | null,
  isTrustedSender: (sender: WebContents) => boolean
): void {
  ipcMain.handle(REVIEW_NOTE_TARGET_GET_CHANNEL, (event, worktreePath: unknown) => {
    if (!isTrustedSender(event.sender)) {
      throw new Error('Unauthorized reviewBridge:getTarget sender')
    }
    if (typeof worktreePath !== 'string' || !worktreePath.trim()) {
      return null
    }
    return readReviewNoteTarget(worktreePath)
  })

  ipcMain.handle(REVIEW_NOTE_TARGET_SEND_CHANNEL, async (event, payload: unknown) => {
    if (!isTrustedSender(event.sender)) {
      throw new Error('Unauthorized reviewBridge:sendNotes sender')
    }
    if (!isSendRequest(payload)) {
      throw new Error('Invalid reviewBridge:sendNotes payload')
    }
    const { sendReviewNotesToBotTarget } = await import('./review-note-bot-delivery')
    return sendReviewNotesToBotTarget(getRuntime(), payload)
  })
}
