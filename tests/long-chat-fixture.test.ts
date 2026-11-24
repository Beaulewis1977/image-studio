// The long sample chat for measuring (Phase 8): `--fixture-chat-messages=N`.

import { describe, expect, it } from 'vitest'
import { fixtureChatCount, LONG_CHAT_ID, longChat } from '../src/main/fixtures/long-chat'

describe('the long sample chat', () => {
  it('reads its size from the flag or the environment, within limits', () => {
    expect(fixtureChatCount(['--fixture-chat-messages=2000'], {})).toBe(2000)
    expect(fixtureChatCount([], { STUDIO_FIXTURE_CHAT_MESSAGES: '40' })).toBe(40)
    expect(fixtureChatCount([], {})).toBe(0)
    expect(fixtureChatCount(['--fixture-chat-messages=-3'], {})).toBe(0)
    expect(fixtureChatCount(['--fixture-chat-messages=999999'], {})).toBe(20_000)
  })

  it('alternates your messages and replies, oldest first, with an image every fifth reply', () => {
    const now = Date.UTC(2026, 10, 24)
    const { session, messages } = longChat(100, now, ['a-1', 'a-2'])
    expect(session).toMatchObject({ id: LONG_CHAT_ID, messageCount: 100, updatedAt: now })
    expect(messages).toHaveLength(100)
    expect(messages.map((m) => m.role).slice(0, 4)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant'
    ])
    expect(messages.every((m, i) => i === 0 || m.createdAt > messages[i - 1].createdAt)).toBe(true)
    expect(messages.filter((m) => m.items?.length)).toHaveLength(10)
    expect(messages[1].replyTo).toBe(messages[0].id)
    expect(session.costUsd).toBeCloseTo(50 * 0.0012, 6)
    expect(longChat(10, now, []).messages.some((m) => m.items)).toBe(false)
  })
})
