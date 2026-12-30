import { describe, expect, it } from 'vitest'
import { formatReviewTargetPrimaryLabel } from '#shared/review-bridge/review-note-target-contract'
import {
  deliverNotesToBoundBotTarget,
  reviewTargetSecondaryText
} from './bound-bot-review-target-send'

describe('bound bot review target renderer delivery helper', () => {
  it('formats primary and secondary labels cleanly', () => {
    const target = {
      bot: 'CodeBot',
      itemNumber: 42,
      subject: 'Review CL 9001',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    expect(formatReviewTargetPrimaryLabel(target)).toBe('CodeBot #42')
    expect(reviewTargetSecondaryText(target, 'Bound bot session')).toBe(
      'Bound bot session · Review CL 9001'
    )
    expect(
      reviewTargetSecondaryText(
        { bot: 'CodeBot', chatId: '11111111-2222-3333', updatedAt: '2026-01-01T00:00:00.000Z' },
        'Bound bot session'
      )
    ).toBe('Bound bot session · 11111111')
  })

  it('delivers notes via preload bridge and reports success or failure cleanly', async () => {
    const expectedTarget = {
      bot: 'CodeBot',
      itemNumber: 42,
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    const ok = await deliverNotesToBoundBotTarget({
      worktreePath: '/ws/review',
      prompt: '  Line 10: rename variable  ',
      expectedTarget,
      api: {
        sendNotes: async (req) => {
          expect(req).toEqual({
            worktreePath: '/ws/review',
            formattedNotes: 'Line 10: rename variable',
            expectedTarget
          })
          return {
            ok: true,
            botId: 'bot-1',
            botName: 'CodeBot',
            sessionId: 'chat-1',
            messageId: 'msg-1'
          }
        }
      }
    })
    expect(ok).toEqual({ ok: true, botName: 'CodeBot', messageId: 'msg-1' })

    const rejected = await deliverNotesToBoundBotTarget({
      worktreePath: '/ws/review',
      prompt: 'Note',
      api: {
        sendNotes: async () => ({
          ok: false,
          code: 'bot_not_found',
          message: 'Bot missing'
        })
      }
    })
    expect(rejected).toEqual({ ok: false, message: 'Bot missing' })

    const missingApi = await deliverNotesToBoundBotTarget({
      worktreePath: '/ws/review',
      prompt: 'Note',
      api: undefined
    })
    expect(missingApi.ok).toBe(false)
  })
})
