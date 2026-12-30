import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { botActiveWorkSection, NOTHING_LIVE_KEY } from '../chats/bot-active-work'
import type { BotItemRecord } from '../items/bot-items-schema'
import { BotItemsStore } from '../items/bot-items-store'
import { botRulesBlock } from '../turns/bot-preamble'
import { createBotTurnNotes } from '../turns/bot-turn-notes'
import { readBotActiveWork } from '../work/bot-active-work-read'
import {
  BOT_FOCUS_ENV,
  BOT_FOCUS_NEEDS_YOU_RULE,
  botFocusEnabled,
  type BotFocusWorkerSummary
} from './bot-focus-rules'
import { resolveFocusChatId } from './bot-focus-policy'

const HOME_CHAT = '11111111-1111-4111-8111-111111111111'
const SIDE_CHAT_A = '22222222-2222-4222-8222-222222222222'
const SIDE_CHAT_B = '33333333-3333-4333-8333-333333333333'
const SIDE_CHAT_C = '44444444-4444-4444-8444-444444444444'
const TEAMMATE_HOME = '55555555-5555-4555-8555-555555555555'
const NOW = 1_800_000_000_000

const ORIGINAL_ENV = process.env[BOT_FOCUS_ENV]

afterEach(() => {
  if (ORIGINAL_ENV === undefined) {
    delete process.env[BOT_FOCUS_ENV]
  } else {
    process.env[BOT_FOCUS_ENV] = ORIGINAL_ENV
  }
})

function makeItem(
  number: number,
  chatId: string,
  title: string,
  dispatchId?: string
): Parameters<typeof botActiveWorkSection>[0][number] {
  return {
    uid: `item-${number}`,
    number,
    title,
    status: 'working',
    lastActivityAt: NOW - number * 1000,
    lastEventId: `e${number}`,
    snoozedUntil: null,
    wait: null,
    chat: { id: chatId, kind: 'chat', title: null },
    links: dispatchId
      ? [
          {
            kind: 'dispatch',
            ref: dispatchId,
            latest: null,
            title,
            state: 'working',
            host: null,
            startedAt: NOW - 10_000,
            settledAt: null,
            report: null,
            pr: null
          }
        ]
      : []
  }
}

function makeWorker(dispatchId: string, title: string, chatId?: string): BotFocusWorkerSummary {
  return {
    id: `row-${dispatchId}`,
    title,
    agent: 'codex',
    state: 'working',
    dispatchId,
    workspace: 'wt-1',
    server: null,
    pr: null,
    startedAt: NOW - 5_000,
    source: { source: 'app', title: null },
    ...(chatId ? { chatId } : {})
  }
}

describe('bot focus policy', () => {
  it('enables focus mode by default and disables cleanly via ORCA_BOT_FOCUS', () => {
    expect(botFocusEnabled({})).toBe(true)
    expect(botFocusEnabled({ [BOT_FOCUS_ENV]: '1' })).toBe(true)
    expect(botFocusEnabled({ [BOT_FOCUS_ENV]: 'true' })).toBe(true)
    expect(botFocusEnabled({ [BOT_FOCUS_ENV]: '0' })).toBe(false)
    expect(botFocusEnabled({ [BOT_FOCUS_ENV]: 'false' })).toBe(false)
    expect(botFocusEnabled({ [BOT_FOCUS_ENV]: 'OFF' })).toBe(false)
  })

  it('appends the 4 Needs you hard boundaries only in needs-you mode when focus is enabled', () => {
    delete process.env[BOT_FOCUS_ENV]
    const needsYouRules = botRulesBlock('claude', {
      name: 'Scout',
      slack: null,
      choices: { codeWork: 'workers', questions: 'needs-you' }
    })
    expect(needsYouRules).toContain(BOT_FOCUS_NEEDS_YOU_RULE)

    const chatRules = botRulesBlock('claude', {
      name: 'Scout',
      slack: null,
      choices: { codeWork: 'workers', questions: 'chat' }
    })
    expect(chatRules).not.toContain(BOT_FOCUS_NEEDS_YOU_RULE)

    process.env[BOT_FOCUS_ENV] = '0'
    const disabledRules = botRulesBlock('claude', {
      name: 'Scout',
      slack: null,
      choices: { codeWork: 'workers', questions: 'needs-you' }
    })
    expect(disabledRules).not.toContain(BOT_FOCUS_NEEDS_YOU_RULE)
  })

  it('keeps Home Chats global while isolating Side Chats by canonical session root', () => {
    const bot = {
      chatSessionId: HOME_CHAT,
      shares: [
        {
          kind: 'account' as const,
          shareId: 's-1',
          accountId: 'acct-1',
          name: 'Alex',
          email: 'alex@example.com',
          addedAt: 1,
          homeSessionId: TEAMMATE_HOME
        }
      ]
    }
    expect(resolveFocusChatId(HOME_CHAT, bot, true)).toBeUndefined()
    expect(resolveFocusChatId(TEAMMATE_HOME, bot, true)).toBeUndefined()
    expect(resolveFocusChatId(SIDE_CHAT_A, bot, true)).toBe(SIDE_CHAT_A)
    expect(resolveFocusChatId(SIDE_CHAT_A, bot, false)).toBeUndefined()
    expect(resolveFocusChatId(SIDE_CHAT_A, { shares: [] }, true)).toBeUndefined()
  })

  it('isolates Side Chat activeWork items, workers, and unread counts while keeping Home Chat global', () => {
    const items = [
      makeItem(1, SIDE_CHAT_A, 'Feature A item', 'ctx_a_item'),
      makeItem(2, SIDE_CHAT_B, 'Feature B item', 'ctx_b_item')
    ]
    const workers = [
      makeWorker('ctx_a_item', 'Feature A linked worker', SIDE_CHAT_A),
      makeWorker('ctx_a_free', 'Feature A ad-hoc worker', SIDE_CHAT_A),
      makeWorker('ctx_b_item', 'Feature B linked worker', SIDE_CHAT_B),
      makeWorker('ctx_b_free', 'Feature B ad-hoc worker', SIDE_CHAT_B)
    ]

    const homeSection = botActiveWorkSection(items, workers, { now: NOW, unread: 3 })
    expect(homeSection.text).toContain('Feature A item')
    expect(homeSection.text).toContain('Feature B item')
    expect(homeSection.text).toContain('Feature A ad-hoc worker')
    expect(homeSection.text).toContain('Feature B ad-hoc worker')
    expect(homeSection.text).toContain('3 more')

    const sideA = botActiveWorkSection(items, workers, {
      now: NOW,
      unread: 3,
      focusChatId: SIDE_CHAT_A
    })
    expect(sideA.text).toContain('Feature A item')
    expect(sideA.text).toContain('Feature A ad-hoc worker')
    expect(sideA.text).not.toContain('Feature B item')
    expect(sideA.text).not.toContain('ctx_b_item')
    expect(sideA.text).not.toContain('Feature B ad-hoc worker')
    expect(sideA.text).not.toContain('more:')

    const sideC = botActiveWorkSection(items, workers, {
      now: NOW,
      unread: 3,
      focusChatId: SIDE_CHAT_C
    })
    expect(sideC.key).toBe(NOTHING_LIVE_KEY)
  })

  it('suppresses the every-5th-turn unanswered reminder text while preserving native turn counts', async () => {
    const items = [
      makeItem(1, SIDE_CHAT_A, 'Topic A task', 'ctx_a'),
      makeItem(2, SIDE_CHAT_B, 'Topic B task', 'ctx_b')
    ]
    const workers = [
      makeWorker('ctx_a', 'Topic A worker', SIDE_CHAT_A),
      makeWorker('ctx_b', 'Topic B worker', SIDE_CHAT_B)
    ]
    const notes = createBotTurnNotes({
      audience: () => ({ kind: 'owner' }),
      agent: () => 'claude',
      recentChats: async () => null,
      activeWork: async (_botId, _scope, turn) =>
        botActiveWorkSection(items, workers, { now: NOW, ...turn }),
      bot: () => ({ chatSessionId: HOME_CHAT, shares: [] }),
      choices: () => BOT_WORK_CHOICE_DEFAULTS,
      routeIdleItems: () => undefined
    })

    const userMsg: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'continue' }]
    }

    delete process.env[BOT_FOCUS_ENV]
    let lastTurns: string | undefined
    for (let turn = 1; turn <= 5; turn += 1) {
      const note = await notes.turnNote(SIDE_CHAT_A, 'bot-1', userMsg, undefined, {
        personTurns: lastTurns ?? null
      })
      expect(note?.turns).toBe(String(turn))
      expect(note?.text).toBe('')
      note?.given()
      lastTurns = note?.turns
    }
    expect(lastTurns).toBe('5')

    const sideALists = await notes.recentChats('bot-1', SIDE_CHAT_A)
    expect(sideALists?.work?.text).toContain('Topic A task')
    expect(sideALists?.work?.text).not.toContain('Topic B task')

    const homeLists = await notes.recentChats('bot-1', HOME_CHAT)
    expect(homeLists?.work?.text).toContain('Topic A task')
    expect(homeLists?.work?.text).toContain('Topic B task')

    process.env[BOT_FOCUS_ENV] = '0'
    const fifthUnfocused = await notes.turnNote(SIDE_CHAT_B, 'bot-1', userMsg, undefined, {
      personTurns: '4'
    })
    expect(fifthUnfocused?.turns).toBe('5')
    expect(fifthUnfocused?.text).toContain('still unanswered')
  })

  it('filters Side Chat items before applying the global 12-item read cap so sibling chats never crowd out own work', async () => {
    const store = BotItemsStore.open(':memory:')
    try {
      store.add(
        {
          ownerBotId: 'bot-1',
          chatId: SIDE_CHAT_A,
          source: { kind: 'home', title: null },
          actsForAccounts: null,
          title: 'Own Side Chat A task',
          status: 'working',
          links: []
        },
        { kind: 'bot', botId: 'bot-1', chatId: SIDE_CHAT_A }
      )
      for (let i = 1; i <= 15; i += 1) {
        store.add(
          {
            ownerBotId: 'bot-1',
            chatId: SIDE_CHAT_B,
            source: { kind: 'home', title: null },
            actsForAccounts: null,
            title: `Sibling B busy task ${i}`,
            status: 'working',
            links: []
          },
          { kind: 'bot', botId: 'bot-1', chatId: SIDE_CHAT_B }
        )
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBotActiveWork accesses only these bot store members
      const fakeRuntime = {
        parts: {
          bots: {
            botItems: {
              store: () => ({
                list: async (query: Parameters<BotItemsStore['list']>[0]) => store.list(query)
              }),
              views: async (records: BotItemRecord[]) =>
                records.map((record) => ({
                  ...record,
                  links: [],
                  wait: null,
                  chat: { id: record.chatId, kind: 'chat' as const, title: null }
                }))
            },
            botWork: { listActive: async () => [] },
            records: { list: () => [] }
          }
        }
      } as never
      const scope = { items: { kind: 'everyone' as const }, workers: true }

      const sideA = await readBotActiveWork(fakeRuntime, 'bot-1', scope, {
        focusChatId: SIDE_CHAT_A
      })
      expect(sideA.text).toContain('Own Side Chat A task')
      expect(sideA.text).not.toContain('Sibling B busy task')
      expect(sideA.text).not.toContain('more:')

      const home = await readBotActiveWork(fakeRuntime, 'bot-1', scope)
      expect(home.text).toContain('Sibling B busy task 15')
      expect(home.text).toContain('more:')
    } finally {
      store.dispose()
    }
  })
})
