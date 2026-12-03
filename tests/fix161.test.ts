// Fix release 1.6.1 (the follow-ups from PR #34). Fake servers only: no test
// here calls a real API.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { chatHarness, FAKECO_CHAT, FAKECO_IMAGE, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
/** The day's allowance as the daily cap counts it: spent, and held for requests. */
const allowance = (x: ChatHarness): { spent: number; reserved: number } => x.spend.today()
const CAP = { spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 100 } } }

describe('fix 2: an image in the Trash fails the request as "not charged", holding nothing', () => {
  it.each([undefined, 'phone'] as const)(
    'a chat request whose history has an image in the Trash (from %s)',
    async (origin) => {
      h = await chatHarness('f161-trash-history', CAP)
      const s = h.chat.createSession()
      await h.chat.send(s.id, h.draft('a red kite', { mode: 'direct' }), origin)
      const made = images(reply(await h.idle(s.id)))[0]
      expect(made.status).toBe('done')
      h.db.assets.remove(made.assetId!)
      const before = allowance(h)
      const sent = h.fake.responses.bodies.filter((b) => b.path === '/v1/responses').length
      // General mode sends the whole chat (nothing to chain to), so the image is read.
      await h.chat.send(s.id, h.draft('what is in it?', { mode: 'general' }), origin)
      const r = reply(await h.idle(s.id))
      expect(r.status).toBe('failed')
      // Nothing was sent, nothing is "may have been charged", nothing is held.
      expect(h.fake.responses.bodies.filter((b) => b.path === '/v1/responses')).toHaveLength(sent)
      expect(allowance(h)).toEqual(before)
      expect(h.jobs.all().some((j) => j.maybeCharged)).toBe(false)
      expect(r.charged).toBe('no')
      expect(r.error?.message).toMatch(/img_1 can’t be sent: it’s in the Trash or gone/)
    }
  )

  it.each([undefined, 'phone'] as const)(
    'an edit_image call on an image in the Trash (from %s)',
    async (origin) => {
      h = await chatHarness('f161-trash-tool', CAP)
      const s = h.chat.createSession()
      // Fakeco's chat reads images by name only (no pixels), so the call is what reads it.
      const draft = (text: string) =>
        h!.draft(text, { chatModel: FAKECO_CHAT, imageModel: FAKECO_IMAGE })
      await h.chat.send(s.id, draft('Make a picture of a cabin'), origin)
      const made = images(reply(await h.idle(s.id)))[0]
      expect(made.status).toBe('done')
      h.db.assets.remove(made.assetId!)
      const jobs = h.fakeco.jobs.size
      await h.chat.send(s.id, draft('Change it: make it darker'), origin)
      const r = reply(await h.idle(s.id))
      const [t] = tools(r)
      expect(t).toMatchObject({ name: 'edit_image', status: 'failed' })
      // The edit never reached Fakeco, and nothing is held for it.
      expect(h.fakeco.jobs.size).toBe(jobs)
      expect(allowance(h).reserved).toBe(0)
      expect(h.jobs.all().some((j) => j.maybeCharged)).toBe(false)
      expect(t.charged).toBe('no')
      expect(t.error?.message).toMatch(/img_1 can’t be sent: it’s in the Trash or gone/)
    }
  )
})
