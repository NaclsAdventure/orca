import { ipcRenderer } from 'electron'
import {
  REVIEW_NOTE_TARGET_GET_CHANNEL,
  REVIEW_NOTE_TARGET_SEND_CHANNEL,
  type ReviewNoteSendRequest,
  type ReviewNoteSendResult,
  type ReviewNoteTarget
} from '#shared/review-bridge/review-note-target-contract'

export type ReviewBridgeApi = {
  getTarget: (worktreePath: string) => Promise<ReviewNoteTarget | null>
  sendNotes: (request: ReviewNoteSendRequest) => Promise<ReviewNoteSendResult>
}

export const reviewBridgeApi: ReviewBridgeApi = {
  getTarget: (worktreePath) => ipcRenderer.invoke(REVIEW_NOTE_TARGET_GET_CHANNEL, worktreePath),
  sendNotes: (request) => ipcRenderer.invoke(REVIEW_NOTE_TARGET_SEND_CHANNEL, request)
}
