// Painted edits with Claude chat models (1.13.0): the edit tool is asked for
// by name only where the model takes that, and a reply that made no edit says
// so. And Animate SVG with a Claude model.

import { afterEach, describe, expect, it } from 'vitest'
import type { Draft, Message, ReplyImage } from '../src/shared/chat'
import { NO_EDIT } from '../src/main/providers/anthropic/messages'
import { maskPng, photo } from './edit-fixtures'
import { chatHarness, CLAUDE_CHAT, CLAUDE_HAIKU, type ChatHarness } from './chat-harness'

type Json = Record<string, unknown>

let h: ChatHarness | null = null
afterEach(async () => {
  await h?.close()
  h = null
})

const posts = (): Json[] =>
  h!.anthropic.calls.filter((c) => c.path === '/v1/messages').map((c) => c.body!)
const reply = (ms: Message[]): Message => ms.findLast((m) => m.role === 'assistant')!
const made = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image' && i.status === 'done')

async function painted(text: string, chatModel: Draft['chatModel']): Promise<Message> {
  h = await chatHarness('claude-mask', {}, { anthropic: true })
  const s = h.chat.createSession()
  const up = (await h.uploads.add(photo(64, 48), 'photo.png')).asset
  const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
  await h.chat.send(
    s.id,
    h.draft(text, { chatModel, attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }] })
  )
  return reply(await h.idle(s.id))
}

describe('a painted edit', () => {
  it('Sonnet 5.6 refuses a forced tool: it’s asked in the instructions, and the mask goes with the edit', async () => {
    const a = await painted('Put a boat here', CLAUDE_CHAT)
    expect(a.status).toBe('done')
    expect(posts()[0]).not.toHaveProperty('tool_choice')
    expect(String(posts()[0].system)).toMatch(/painted a mask/)
    expect(made(a)).toHaveLength(1)
    expect(h!.fake.responses.bodies.filter((b) => b.path === '/v1/images/edits')).toHaveLength(1)
    expect(a.notices ?? []).not.toContain(NO_EDIT)
  })

  it('it only talks: the reply says no edit was made', async () => {
    const a = await painted('Just talk about it', CLAUDE_CHAT)
    expect(made(a)).toHaveLength(0)
    expect(a.notices).toContain(NO_EDIT)
  })

  it('Haiku 5.5 takes a forced tool, once', async () => {
    const a = await painted('Put a boat here', CLAUDE_HAIKU)
    expect(made(a)).toHaveLength(1)
    expect(posts()[0].tool_choice).toEqual({ type: 'tool', name: 'edit_image' })
    expect(posts()[1]).not.toHaveProperty('tool_choice')
  })
})
