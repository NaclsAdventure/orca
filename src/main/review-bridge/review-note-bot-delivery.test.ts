import { describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { ReviewNoteTarget } from '#shared/review-bridge/review-note-target-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { REVIEW_NOTES_MAIL_SENDER, sendReviewNotesToBotTarget } from './review-note-bot-delivery'

type InsertedMail = Record<string, unknown>
type NotifiedMail = { to: string; type: string }

function makeFakeRuntime(
  options: {
    bots?: Pick<Bot, 'id' | 'name'>[]
    itemByNumber?: Record<number, { ownerBotId: string; chatId: string }>
  } = {}
) {
  const inserted: InsertedMail[] = []
  const notified: NotifiedMail[] = []
  const bots = options.bots ?? [{ id: 'bot-1', name: 'ReviewBot' }]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime implements only the bot/mail members read by sendReviewNotesToBotTarget
  const runtime = {
    parts: {
      bots: {
        records: { list: () => bots },
        botItems: {
          store: () => ({
            byNumber: async (num: number) => options.itemByNumber?.[num] ?? null
          })
        }
      },
      orchestration: {
        getOrchestrationDb: () => ({
          messages: {
            insertMessage: (msg: InsertedMail) => {
              inserted.push(msg)
              return msg
            }
          }
        })
      },
      mail: {
        notifyMessageArrived: (to: string, type: string) => {
          notified.push({ to, type })
        }
      }
    }
  } as unknown as OrcaRuntimeService
  return { runtime, inserted, notified }
}

describe('sendReviewNotesToBotTarget', () => {
  it('delivers notes directly to the explicit bound chatId and wakes the bot session', async () => {
    const { runtime, inserted, notified } = makeFakeRuntime({
      itemByNumber: { 7: { ownerBotId: 'bot-1', chatId: 'chat-side-1' } }
    })
    const target: ReviewNoteTarget = {
      bot: 'reviewbot',
      chatId: 'chat-side-1',
      itemNumber: 7,
      subject: 'CL 1042 review notes',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    const result = await sendReviewNotesToBotTarget(
      runtime,
      { worktreePath: '/ws/review', formattedNotes: '- src/a.ts:10 fix null check' },
      {
        readTarget: async () => target,
        resolveBotMailSession: async (_rt, _bot, chatId) => `resolved-${chatId}`,
        resolveBotHomeSession: async () => 'home-session'
      }
    )

    expect(result).toMatchObject({
      ok: true,
      botId: 'bot-1',
      botName: 'ReviewBot',
      sessionId: 'resolved-chat-side-1',
      itemNumber: 7
    })
    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toMatchObject({
      from: REVIEW_NOTES_MAIL_SENDER,
      to: 'orca_session_id:resolved-chat-side-1',
      type: 'handoff',
      subject: 'CL 1042 review notes',
      body: '- src/a.ts:10 fix null check'
    })
    expect(notified).toEqual([{ to: 'orca_session_id:resolved-chat-side-1', type: 'handoff' }])
  })

  it('resolves the owning chat from itemNumber when chatId is omitted, and falls back to Home Chat otherwise', async () => {
    const { runtime, notified } = makeFakeRuntime({
      itemByNumber: { 15: { ownerBotId: 'bot-1', chatId: 'chat-of-item-15' } }
    })

    const byItem = await sendReviewNotesToBotTarget(
      runtime,
      { worktreePath: '/ws/review', formattedNotes: 'Note A' },
      {
        readTarget: async () => ({
          bot: 'ReviewBot',
          itemNumber: 15,
          updatedAt: '2026-01-01T00:00:00.000Z'
        }),
        resolveBotMailSession: async (_rt, _bot, chatId) => chatId,
        resolveBotHomeSession: async () => 'home-session'
      }
    )
    expect(byItem).toMatchObject({ ok: true, sessionId: 'chat-of-item-15' })

    const fallbackHome = await sendReviewNotesToBotTarget(
      runtime,
      { worktreePath: '/ws/review', formattedNotes: 'Note B' },
      {
        readTarget: async () => ({
          bot: 'ReviewBot',
          updatedAt: '2026-01-01T00:00:00.000Z'
        }),
        resolveBotMailSession: async (_rt, _bot, chatId) => chatId,
        resolveBotHomeSession: async () => 'home-session'
      }
    )
    expect(fallbackHome).toMatchObject({ ok: true, sessionId: 'home-session' })
    expect(notified.map((n) => n.to)).toEqual([
      'orca_session_id:chat-of-item-15',
      'orca_session_id:home-session'
    ])
  })

  it('returns clear error codes for empty notes, missing runtime, unbound workspace, or unknown bot', async () => {
    const { runtime } = makeFakeRuntime({ bots: [] })
    expect(
      await sendReviewNotesToBotTarget(runtime, { worktreePath: '/ws', formattedNotes: '   ' })
    ).toMatchObject({ ok: false, code: 'empty_notes' })
    expect(
      await sendReviewNotesToBotTarget(null, { worktreePath: '/ws', formattedNotes: 'Note' })
    ).toMatchObject({ ok: false, code: 'runtime_unavailable' })
    expect(
      await sendReviewNotesToBotTarget(
        runtime,
        { worktreePath: '/ws', formattedNotes: 'Note' },
        { readTarget: async () => null }
      )
    ).toMatchObject({ ok: false, code: 'no_target' })
    expect(
      await sendReviewNotesToBotTarget(
        runtime,
        { worktreePath: '/ws', formattedNotes: 'Note' },
        {
          readTarget: async () => ({ bot: 'GhostBot', updatedAt: '2026-01-01T00:00:00.000Z' })
        }
      )
    ).toMatchObject({ ok: false, code: 'bot_not_found' })
  })

  it('refuses to silently fall back to Home Chat when bound itemNumber is missing or owned by another bot', async () => {
    const { runtime, inserted, notified } = makeFakeRuntime({
      itemByNumber: { 99: { ownerBotId: 'other-bot', chatId: 'other-chat' } }
    })

    const missing = await sendReviewNotesToBotTarget(
      runtime,
      { worktreePath: '/ws/review', formattedNotes: 'Note' },
      {
        readTarget: async () => ({
          bot: 'ReviewBot',
          itemNumber: 404,
          updatedAt: '2026-01-01T00:00:00.000Z'
        }),
        resolveBotHomeSession: async () => 'home-session'
      }
    )
    expect(missing).toMatchObject({ ok: false, code: 'item_mismatch' })

    const wrongOwner = await sendReviewNotesToBotTarget(
      runtime,
      { worktreePath: '/ws/review', formattedNotes: 'Note' },
      {
        readTarget: async () => ({
          bot: 'ReviewBot',
          itemNumber: 99,
          updatedAt: '2026-01-01T00:00:00.000Z'
        }),
        resolveBotHomeSession: async () => 'home-session'
      }
    )
    expect(wrongOwner).toMatchObject({ ok: false, code: 'item_mismatch' })
    expect(inserted).toHaveLength(0)
    expect(notified).toHaveLength(0)
  })

  it('verifies itemNumber ownership even when chatId is also present', async () => {
    const { runtime, inserted, notified } = makeFakeRuntime({
      itemByNumber: { 99: { ownerBotId: 'other-bot', chatId: 'other-chat' } }
    })

    const missingWithChat = await sendReviewNotesToBotTarget(
      runtime,
      { worktreePath: '/ws/review', formattedNotes: 'Note' },
      {
        readTarget: async () => ({
          bot: 'ReviewBot',
          chatId: 'chat-side-1',
          itemNumber: 404,
          updatedAt: '2026-01-01T00:00:00.000Z'
        }),
        resolveBotMailSession: async (_rt, _bot, chatId) => chatId
      }
    )
    expect(missingWithChat).toMatchObject({ ok: false, code: 'item_mismatch' })

    const wrongOwnerWithChat = await sendReviewNotesToBotTarget(
      runtime,
      { worktreePath: '/ws/review', formattedNotes: 'Note' },
      {
        readTarget: async () => ({
          bot: 'ReviewBot',
          chatId: 'chat-side-1',
          itemNumber: 99,
          updatedAt: '2026-01-01T00:00:00.000Z'
        }),
        resolveBotMailSession: async (_rt, _bot, chatId) => chatId
      }
    )
    expect(wrongOwnerWithChat).toMatchObject({ ok: false, code: 'item_mismatch' })
    expect(inserted).toHaveLength(0)
    expect(notified).toHaveLength(0)
  })

  it('rejects delivery with target_changed when on-disk binding mutated after the menu snapshot', async () => {
    const { runtime, inserted, notified } = makeFakeRuntime()
    const res = await sendReviewNotesToBotTarget(
      runtime,
      {
        worktreePath: '/ws/review',
        formattedNotes: 'Note',
        expectedTarget: {
          bot: 'ReviewBot',
          itemNumber: 7,
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      },
      {
        readTarget: async () => ({
          bot: 'ReviewBot',
          itemNumber: 8,
          updatedAt: '2026-01-02T00:00:00.000Z'
        })
      }
    )
    expect(res).toMatchObject({ ok: false, code: 'target_changed' })
    expect(inserted).toHaveLength(0)
    expect(notified).toHaveLength(0)
  })
})
