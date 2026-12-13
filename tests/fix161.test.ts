// Fix release 1.6.1 (the follow-ups from PR #34). Fake servers only: no test
// here calls a real API.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { costOf, usage } from '../src/shared/pricing'
import type { UsageLine } from '../src/shared/providers/types'
import type { ImageDims, ImageOptions } from '../src/main/providers/types'
import {
  boundImage,
  estimateImage,
  GPT_IMAGE_INPUT_TOKENS,
  openaiPrices
} from '../src/main/providers/openai/prices'
import {
  chatHarness,
  FAKECO_CHAT,
  FAKECO_IMAGE,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  OPENAI_IMAGE,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, until } from './until'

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
      // 1.7.1: refused when the call is checked (free, nothing written down or held).
      expect(t).toMatchObject({ name: 'edit_image', status: 'refused' })
      // The edit never reached Fakeco, and nothing is held for it.
      expect(h.fakeco.jobs.size).toBe(jobs)
      expect(allowance(h).reserved).toBe(0)
      expect(h.jobs.all().some((j) => j.maybeCharged)).toBe(false)
      expect(t.note).toMatch(
        /img_1 can’t be sent: it’s in the Trash or gone. Restore it, or start a new chat/
      )
    }
  )
})

describe('fix 1: an edit’s estimate and the cap’s bound are never below what OpenAI bills', () => {
  const FLARE = 'gpt-image-2.6-flare'
  const px = (width: number, height: number): ImageDims => ({ width, height })
  // No partial previews asked for: the closest the estimate can come.
  const LOW: ImageOptions = {
    size: '1024x1024',
    quality: 'low',
    count: 1,
    format: 'png',
    partialImages: 0,
    extras: {}
  }
  const PROMPT_1 =
    'put the hat on the dog\n\nImage 1 is the image to edit.\nImage 2 is a reference for an item to copy: copy only the hat.'
  // Your usage records (GPT Image 2.6 Flare, low, 1024×1024, 2026-12-02): what was billed.
  const BILLED = [
    {
      name: 'two 512×512 images, Direct',
      chars: PROMPT_1.length,
      inputs: [px(512, 512), px(512, 512)],
      in: 2048,
      text: 59,
      out: 824
    },
    {
      name: 'two 512×512 images, edit_image',
      chars: 681,
      inputs: [px(512, 512), px(512, 512)],
      in: 2048,
      text: 172,
      out: 824
    },
    {
      name: '512×512 with its mask',
      chars: 34,
      inputs: [px(512, 512), px(512, 512)],
      in: 1024,
      text: 22,
      out: 824
    },
    // The 1.6.1 check (RC161): one 2048×2048 input was billed 1,521 tokens
    // (1.6.0 counted 4,916, so it asked too often for large inputs).
    {
      name: 'one 2048×2048 image, Direct (RC161)',
      chars: 'RC161: make the sky orange'.length,
      inputs: [px(2048, 2048)],
      in: 1521,
      text: 23,
      out: 824
    }
  ]
  const qty = (lines: UsageLine[], unit: string): number =>
    lines.filter((l) => l.unit === unit).reduce((n, l) => n + l.quantity, 0)
  const usd = (lines: UsageLine[]): number => costOf(lines, { openai: openaiPrices() }).usd

  it.each(BILLED)('$name: each part and the total', (b) => {
    const billed = usage(
      'image',
      { provider: 'openai', model: FLARE },
      { image_input_token: b.in, image_text_input_token: b.text, image_output_token: b.out }
    )
    const est = estimateImage(FLARE, LOW, b.chars, b.inputs)!
    const bound = boundImage(FLARE, LOW, Buffer.byteLength('x'.repeat(b.chars)), b.inputs)!
    for (const lines of [est, bound]) {
      expect(qty(lines, 'image_input_token')).toBeGreaterThanOrEqual(b.in)
      expect(qty(lines, 'image_text_input_token')).toBeGreaterThanOrEqual(b.text)
      expect(qty(lines, 'image_output_token')).toBeGreaterThanOrEqual(b.out)
      expect(usd(lines)).toBeGreaterThanOrEqual(usd(billed))
    }
  })

  it('any input image counts 1,536 tokens: the most one was billed (2.5 Flare 1254×1254: 1,521)', () => {
    for (const d of [px(512, 512), px(1254, 1254), px(2048, 2048), {}]) {
      expect(qty(estimateImage(FLARE, LOW, 10, [d])!, 'image_input_token')).toBe(
        GPT_IMAGE_INPUT_TOKENS
      )
      const bound = boundImage('gpt-image-2.5-flare', LOW, 10, [d])!
      expect(qty(bound, 'image_input_token')).toBeGreaterThanOrEqual(1521)
    }
  })

  it('OpenAI’s built-in tool, nothing attached in a chat with an image: one input image counted', async () => {
    h = await chatHarness('f161-native-input')
    // What the round holds for its image (with the cap off: its estimate).
    const imageHold = async (sid: string): Promise<number> => {
      await h!.chat.send(sid, h!.draft('make the sky darker'))
      const r = reply(await h!.idle(sid))
      const job = h!.jobs.forMessage(r.id).find((j) => j.op === 'chat')!
      return job.holdParts?.image ?? 0
    }
    const plain = h.chat.createSession()
    const withImage = h.chat.createSession()
    await h.chat.send(withImage.id, h.draft('a lighthouse', { mode: 'direct' }))
    expect(images(reply(await h.idle(withImage.id)))[0].status).toBe('done')
    // The estimate shown before sending.
    const est = await h.chat.estimate(withImage.id, h.draft('make the sky darker'))
    const line = est.cost.lines.find(
      (l) => l.unit === 'image_input_token' && l.model.model === OPENAI_IMAGE.model
    )
    expect(line?.quantity).toBe(GPT_IMAGE_INPUT_TOKENS)
    // And what each step holds: exactly one input image more than a chat without one.
    const diff = (await imageHold(withImage.id)) - (await imageHold(plain.id))
    expect(diff).toBeCloseTo((GPT_IMAGE_INPUT_TOKENS * 8) / 1e6, 9)
  })

  it('the built-in tool’s follow-up in a chat whose only earlier media is a clip: no input image', async () => {
    h = await chatHarness('f161-native-clip')
    const s = h.chat.createSession()
    const user = await h.chat.send(
      s.id,
      h.draft('A paper boat drifting on a pond', {
        mode: 'direct',
        directVideo: true,
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
      })
    )
    // A clip always asks first.
    await until(
      "const m = (await h!.messages(s.id)).find((x) => x.id === user.id) m?.status !== 'waiting' → false",
      async () => {
        const m = (await h!.messages(s.id)).find((x) => x.id === user.id)
        if (m?.status !== 'waiting') throw new Error('not waiting')
      },
      harnessChanged(h!)
    )
    await h.chat.confirm(s.id, user.id, null, true)
    let clip: ReplyImage | undefined
    await until(
      'the clip saved',
      async () => {
        const c = images(reply(await h!.messages(s.id))).find((i) => i.status === 'done')
        if (!c?.assetId) throw new Error('no clip yet')
        clip = c
      },
      harnessChanged(h)
    )
    expect(h.db.assets.get(clip!.assetId!)?.mime).toMatch(/^video\//)
    const est = await h.chat.estimate(s.id, h.draft('now an illustration of it'))
    const line = est.cost.lines.find(
      (l) => l.unit === 'image_input_token' && l.model.model === OPENAI_IMAGE.model
    )
    expect(line?.quantity ?? 0).toBe(0)
  })
})
