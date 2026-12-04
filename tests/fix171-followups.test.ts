// 1.7.1 follow-ups, with the fake servers only (no real API, $0):
// C1: in Chat mode with the app's image tools, a follow-up with nothing
//     attached in a chat with an earlier image counts one input image, priced
//     by that image model's own figure, and only when the model can edit.
// C2: an edit_image call on an image in the Trash says so ("Restore it, or
//     start a new chat"), free, instead of "can't take it (its type)".

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import type { CostLine } from '../src/shared/providers/types'
import { GPT_IMAGE_INPUT_TOKENS } from '../src/main/providers/openai/prices'
import {
  chatHarness,
  FAKECO_CHAT,
  FAKECO_LITE,
  GEMINI_IMAGE,
  OPENAI_IMAGE,
  type ChatHarness
} from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image' && i.status === 'done')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const APP_TOOLS = { appImageTools: true }

/** The image model's lines of an estimate. */
const imageLines = (lines: CostLine[], model: string): CostLine[] =>
  lines.filter((l) => l.category === 'image' && l.model.model === model)
const qty = (lines: CostLine[], unit: string): number =>
  lines.filter((l) => l.unit === unit).reduce((n, l) => n + l.quantity, 0)

describe('C1: the estimate counts an earlier image a follow-up may edit (the app’s image tools)', () => {
  /** A chat with one image in it, and one without. */
  async function chats(): Promise<{ withImage: string; plain: string }> {
    const withImage = h!.chat.createSession()
    await h!.chat.send(withImage.id, h!.draft('a lighthouse', { mode: 'direct' }))
    expect(images(reply(await h!.idle(withImage.id)))).toHaveLength(1)
    return { withImage: withImage.id, plain: h!.chat.createSession().id }
  }

  it('GPT Image: one input image at 1,536 tokens; none in a chat without an image', async () => {
    h = await chatHarness('f171-c1-openai')
    const { withImage, plain } = await chats()
    const draft = h.draft('make the sky darker', { ...APP_TOOLS, imageModel: OPENAI_IMAGE })
    const est = await h.chat.estimate(withImage, draft)
    const none = await h.chat.estimate(plain, draft)
    expect(qty(imageLines(est.cost.lines, OPENAI_IMAGE.model), 'image_input_token')).toBe(
      GPT_IMAGE_INPUT_TOKENS
    )
    expect(qty(imageLines(none.cost.lines, OPENAI_IMAGE.model), 'image_input_token')).toBe(0)
    expect(est.cost.usd).toBeGreaterThan(none.cost.usd)
  })

  it('Nano Banana: its own figure for one input image (1,120 tokens)', async () => {
    h = await chatHarness('f171-c1-gemini')
    const { withImage, plain } = await chats()
    const draft = h.draft('make the sky darker', { ...APP_TOOLS, imageModel: GEMINI_IMAGE })
    const est = imageLines((await h.chat.estimate(withImage, draft)).cost.lines, GEMINI_IMAGE.model)
    const none = imageLines((await h.chat.estimate(plain, draft)).cost.lines, GEMINI_IMAGE.model)
    // Gemini 3 models: about 1,120 tokens an input image (gemini/prices.ts, media-resolution.md).
    expect(qty(est, 'image_input_token') - qty(none, 'image_input_token')).toBe(1_120)
  })

  it('an image model that can’t edit: nothing added', async () => {
    h = await chatHarness('f171-c1-noedit')
    const { withImage, plain } = await chats()
    const draft = h.draft('make the sky darker', { imageModel: FAKECO_LITE })
    const est = await h.chat.estimate(withImage, draft)
    const none = await h.chat.estimate(plain, draft)
    expect(imageLines(est.cost.lines, FAKECO_LITE.model)).toEqual(
      imageLines(none.cost.lines, FAKECO_LITE.model)
    )
  })
})

describe('C2: edit_image on an image in the Trash', () => {
  it('GPT Image (which checks input types): the Trash message, free, nothing sent or held', async () => {
    h = await chatHarness('f171-c2-trash', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    const s = h.chat.createSession()
    // Fakeco's chat reads images by name only (no pixels), so the call is what reads it.
    const draft = (text: string) =>
      h!.draft(text, { chatModel: FAKECO_CHAT, imageModel: OPENAI_IMAGE })
    await h.chat.send(s.id, draft('Make a picture of a cabin'))
    const made = images(reply(await h.idle(s.id)))[0]
    h.db.assets.remove(made.assetId!)
    const edits = h.fake.calls.filter((c) => c.path.startsWith('/v1/images')).length
    const spent = h.spend.today().spent
    await h.chat.send(s.id, draft('Change it: make it darker'))
    const r = reply(await h.idle(s.id))
    const t = tools(r).find((x) => x.name === 'edit_image')!
    expect(t.status).toBe('refused')
    expect(t.note).toMatch(
      /img_1 can’t be sent: it’s in the Trash or gone\. Restore it, or start a new chat\./
    )
    expect(t.note).not.toMatch(/type/)
    // Nothing went to the image API; only the chat's own steps cost anything.
    expect(h.fake.calls.filter((c) => c.path.startsWith('/v1/images')).length).toBe(edits)
    expect(h.jobs.forMessage(r.id).some((j) => j.op === 'image')).toBe(false)
    expect(h.spend.today().reserved).toBe(0)
    expect(h.jobs.all().some((j) => j.maybeCharged)).toBe(false)
    expect(h.spend.today().spent).toBeGreaterThanOrEqual(spent)
  })
})
