import { randomUUID } from 'node:crypto'
import type { Bot } from '#shared/bot-types'
import { errorMessage } from '#shared/errors/error-message'
import type {
  ReviewNoteSendRequest,
  ReviewNoteSendResult,
  ReviewNoteTarget,
  ReviewNoteTargetSnapshot
} from '#shared/review-bridge/review-note-target-contract'
import { readReviewNoteTarget } from '#shared/review-bridge/review-note-target-store'
import { botHomeMailSession, botMailSession } from '../bots/chats/bot-mail-chat'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export const REVIEW_NOTES_MAIL_SENDER = 'orca:review-notes'

export type ReviewNoteDeliveryDeps = {
  readTarget?: (worktreePath: string) => Promise<ReviewNoteTarget | null>
  resolveBotMailSession?: (runtime: OrcaRuntimeService, bot: Bot, chatId: string) => Promise<string>
  resolveBotHomeSession?: (runtime: OrcaRuntimeService, bot: Bot) => Promise<string>
}

function matchBot(bots: readonly Bot[], selector: string): Bot | undefined {
  const trimmed = selector.trim()
  const lower = trimmed.toLowerCase()
  return (
    bots.find((bot) => bot.id === trimmed) ?? bots.find((bot) => bot.name.toLowerCase() === lower)
  )
}

function targetMatchesExpected(
  actual: ReviewNoteTarget,
  expected: ReviewNoteTargetSnapshot
): boolean {
  return (
    actual.bot === expected.bot &&
    actual.chatId === expected.chatId &&
    actual.itemNumber === expected.itemNumber &&
    actual.updatedAt === expected.updatedAt
  )
}

type SessionResolution =
  | { ok: true; sessionId: string }
  | { ok: false; code: 'item_mismatch'; message: string }

async function resolveTargetSessionId(
  runtime: OrcaRuntimeService,
  bot: Bot,
  target: ReviewNoteTarget,
  deps: Required<Pick<ReviewNoteDeliveryDeps, 'resolveBotMailSession' | 'resolveBotHomeSession'>>
): Promise<SessionResolution> {
  let verifiedItemChatId: string | null = null
  if (target.itemNumber !== undefined) {
    let item: { ownerBotId: string; chatId: string } | null
    try {
      item = await runtime.parts.bots.botItems.store().byNumber(target.itemNumber)
    } catch (error) {
      return {
        ok: false,
        code: 'item_mismatch',
        message: `Could not verify bound item #${target.itemNumber}: ${errorMessage(error)}`
      }
    }
    if (!item) {
      return {
        ok: false,
        code: 'item_mismatch',
        message: `Bound item #${target.itemNumber} was not found; refusing to fall back to Home Chat.`
      }
    }
    if (item.ownerBotId !== bot.id || !item.chatId) {
      return {
        ok: false,
        code: 'item_mismatch',
        message: `Bound item #${target.itemNumber} does not belong to bot "${bot.name}"; refusing to misdeliver.`
      }
    }
    verifiedItemChatId = item.chatId
  }
  if (target.chatId) {
    return { ok: true, sessionId: await deps.resolveBotMailSession(runtime, bot, target.chatId) }
  }
  if (verifiedItemChatId) {
    return {
      ok: true,
      sessionId: await deps.resolveBotMailSession(runtime, bot, verifiedItemChatId)
    }
  }
  return { ok: true, sessionId: await deps.resolveBotHomeSession(runtime, bot) }
}

/** Directly deliver formatted Diff review notes to the bound Bot session via Orca orchestration mail. */
export async function sendReviewNotesToBotTarget(
  runtime: OrcaRuntimeService | null,
  request: ReviewNoteSendRequest,
  deps: ReviewNoteDeliveryDeps = {}
): Promise<ReviewNoteSendResult> {
  const body = request.formattedNotes.trim()
  if (!body) {
    return { ok: false, code: 'empty_notes', message: 'Review notes are empty.' }
  }
  if (!runtime) {
    return {
      ok: false,
      code: 'runtime_unavailable',
      message: 'Orca runtime is not ready to deliver review notes.'
    }
  }
  const readTarget = deps.readTarget ?? readReviewNoteTarget
  const target = await readTarget(request.worktreePath)
  if (!target) {
    return {
      ok: false,
      code: 'no_target',
      message: 'No review target bot is bound to this workspace.'
    }
  }
  if (request.expectedTarget && !targetMatchesExpected(target, request.expectedTarget)) {
    return {
      ok: false,
      code: 'target_changed',
      message: 'The bound review target changed on disk. Reopen the Send menu and try again.'
    }
  }
  const bot = matchBot(runtime.parts.bots.records.list(), target.bot)
  if (!bot) {
    return {
      ok: false,
      code: 'bot_not_found',
      message: `Bound review target bot "${target.bot}" was not found.`
    }
  }
  try {
    const resolved = await resolveTargetSessionId(runtime, bot, target, {
      resolveBotMailSession: deps.resolveBotMailSession ?? botMailSession,
      resolveBotHomeSession: deps.resolveBotHomeSession ?? botHomeMailSession
    })
    if (!resolved.ok) {
      return resolved
    }
    const { sessionId } = resolved
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const messageId = `msg_review_notes_${randomUUID()}`
    const to = `orca_session_id:${sessionId}`
    const subject =
      target.subject ??
      (target.itemNumber !== undefined
        ? `Review notes for item #${target.itemNumber}`
        : 'Diff review notes')
    const payload = JSON.stringify({
      reviewNotesBridge: {
        worktreePath: request.worktreePath,
        botId: bot.id,
        ...(target.itemNumber !== undefined ? { itemNumber: target.itemNumber } : {})
      }
    })
    db.messages.insertMessage({
      id: messageId,
      from: REVIEW_NOTES_MAIL_SENDER,
      to,
      type: 'handoff',
      priority: 'normal',
      subject,
      body,
      payload,
      addressedSession: sessionId
    })
    runtime.parts.mail.notifyMessageArrived(to, 'handoff')
    return {
      ok: true,
      botId: bot.id,
      botName: bot.name,
      sessionId,
      messageId,
      ...(target.itemNumber !== undefined ? { itemNumber: target.itemNumber } : {})
    }
  } catch (error) {
    return {
      ok: false,
      code: 'delivery_failed',
      message: `Failed to deliver review notes to ${bot.name}: ${errorMessage(error)}`
    }
  }
}
