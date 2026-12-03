// 1.7.1 follow-ups, with the fake servers only (no real API, $0):
// C1: in Chat mode with the app's image tools, a follow-up with nothing
//     attached in a chat with an earlier image counts one input image, priced
//     by that image model's own figure, and only when the model can edit.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import type { CostLine } from '../src/shared/providers/types'
import { GPT_IMAGE_INPUT_TOKENS } from '../src/main/providers/openai/prices'
import {
  chatHarness,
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
