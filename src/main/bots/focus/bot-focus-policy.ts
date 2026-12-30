import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { Bot } from '#shared/bot-types'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { botFocusEnabled } from './bot-focus-rules'

export function normalizeFocusChatId(sessionId: string): string {
  return isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
}

export type BotFocusHomes = Pick<Bot, 'shares'> & Partial<Pick<Bot, 'chatSessionId'>>

/** Side chats get their canonical root for activeWork isolation; Home Chats keep global visibility (undefined). */
export function resolveFocusChatId(
  sessionId: string,
  bot: BotFocusHomes | null,
  enabled = botFocusEnabled()
): string | undefined {
  if (!enabled || !bot) {
    return undefined
  }
  const homes = new Set<string>()
  if (bot.chatSessionId) {
    homes.add(normalizeFocusChatId(bot.chatSessionId))
  }
  for (const share of bot.shares ?? []) {
    if (share.kind === 'account' && share.homeSessionId) {
      homes.add(normalizeFocusChatId(share.homeSessionId))
    }
  }
  if (homes.size === 0) {
    return undefined
  }
  const root = normalizeFocusChatId(sessionId)
  return homes.has(root) ? undefined : root
}
