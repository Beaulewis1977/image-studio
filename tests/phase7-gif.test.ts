// Phase 7: animated GIF output from the image models. Checked against the
// docs on 2026-11-21: only GPT-Image 2.6 (Sunburst, Flare) on the Images API,
// frame_count 2–16 (9), frame_duration_ms 20–2000 (200, rounded to 10 ms), no
// streaming, partials, masks or compression; it may need preview access.
// Fake servers only (never a real API).

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { appliedExtras, coerceImageOptions } from '../src/shared/options'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { buildCatalog } from '../src/main/providers/openai/catalog'
import { catalogInfo } from '../src/main/providers/openai/model-info'
import { requestBody } from '../src/main/providers/openai/images'
import {
  boundImage,
  estimateImage,
  framesOf,
  GIF_FRAME_BOUND,
  GIF_FRAME_ESTIMATE
} from '../src/main/providers/openai/prices'
import { gifRefusal } from '../src/main/providers/openai/effort-memory'
import { animFields, animInfo } from '../src/main/media/anim-info'
import { encodeGif, sampleGif } from '../src/main/fixtures/gif'
import { encodePng } from '../src/main/fixtures/png'
import { inspectImage } from '../src/main/edits/inspect'
import type { ImageOptions } from '../src/main/providers/types'
import { chatHarness, OPENAI_IMAGE, type ChatHarness } from './chat-harness'
import { harnessChanged, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const FLARE = { provider: 'openai', model: 'gpt-image-2.6-flare' }
const SUNBURST_25 = { provider: 'openai', model: 'gpt-image-2.5-sunburst' }
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const imageBodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images/')).map((b) => b.body)
const responseBodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const capsOf = (id: string) => {
  const m = (n: string) => ({ id: n, created: 0, owned_by: 'system' })
  return catalogInfo(
    buildCatalog([m(id)] as never, new Date(Date.UTC(2026, 10, 21))),
    () => undefined
  )[0].image!
}
const gifImage = (x: ChatHarness, frames = 3, duration = 200) => ({
  ...x.draft('').image,
  size: '1024x1024',
  quality: 'low',
  format: 'gif',
  partialImages: 2,
  extras: { moderation: 'auto', frameCount: frames, frameDuration: duration }
})
const opts = (o: Partial<ImageOptions>): ImageOptions => ({
  count: 1,
  partialImages: 0,
  extras: {},
  size: '1024x1024',
  quality: 'low',
  ...o
})

describe('the capability map: GIF and its frames only where the docs confirm them', () => {
  it('2.6 offers GIF with Frames and Frame length (shown only with GIF)', () => {
    for (const id of ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare']) {
      const caps = capsOf(id)
      expect(caps.formats).toContain('gif')
      expect(caps.previewFormats).toContain('gif')
      expect(caps.noMaskFormats).toContain('gif')
      expect(caps.noPreviewFormats).toContain('gif')
      const count = caps.extras.find((x) => x.id === 'frameCount')
      const len = caps.extras.find((x) => x.id === 'frameDuration')
      expect(count).toMatchObject({ kind: 'number', min: 2, max: 16, default: 9 })
      expect(len).toMatchObject({ kind: 'number', min: 20, max: 2000, step: 10, default: 200 })
      expect(count?.when).toEqual({ format: ['gif'] })
    }
  })

  it('2.5 and older models: no GIF, no frame options (never sent)', () => {
    for (const id of ['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2']) {
      const caps = capsOf(id)
      expect(caps.formats).not.toContain('gif')
      expect(caps.extras.some((x) => x.id === 'frameCount' || x.id === 'frameDuration')).toBe(false)
    }
    const values = {
      ...DEFAULT_SETTINGS.generation,
      format: 'gif',
      extras: { frameCount: 4, frameDuration: 100 }
    }
    const r = coerceImageOptions(values, capsOf('gpt-image-2.5-sunburst'), 'GPT-Image 2.5 Sunburst')
    expect(r.value.format).not.toBe('gif')
    expect(r.value.extras.frameCount).toBeUndefined()
    expect(r.changes.some((c) => c.startsWith('Format: GIF →'))).toBe(true)
  })

  it('frame options apply only with GIF output, clamped to the documented range', () => {
    const caps = capsOf('gpt-image-2.6-flare')
    const base = { ...DEFAULT_SETTINGS.generation, extras: { frameCount: 40, frameDuration: 5 } }
    expect(appliedExtras({ ...base, format: 'png' }, caps).frameCount).toBeUndefined()
    const gif = appliedExtras({ ...base, format: 'gif' }, caps)
    expect(gif.frameCount).toBe(16)
    expect(gif.frameDuration).toBe(20)
  })
})

describe('the request', () => {
  it('GIF on 2.6: frame_count and frame_duration_ms (rounded to 10 ms), never streamed', async () => {
    const r = await requestBody({
      model: 'gpt-image-2.6-flare',
      prompt: 'a spinning top',
      inputs: [],
      options: opts({
        format: 'gif',
        partialImages: 3,
        extras: { frameCount: 4, frameDuration: 123, compression: 50 }
      })
    } as never)
    expect(r.path).toBe('/images/generations')
    expect(r.streams).toBe(false)
    expect(r.body).toMatchObject({
      output_format: 'gif',
      frame_count: 4,
      frame_duration_ms: 120
    })
    expect(r.body.stream).toBeUndefined()
    expect(r.body.partial_images).toBeUndefined()
    expect(r.body.output_compression).toBeUndefined()
  })

  it('never with another format or on a model without GIF', async () => {
    const png = await requestBody({
      model: 'gpt-image-2.6-flare',
      prompt: 'x',
      inputs: [],
      options: opts({ format: 'png', extras: { frameCount: 4, frameDuration: 100 } })
    } as never)
    expect(png.body.frame_count).toBeUndefined()
    expect(png.body.frame_duration_ms).toBeUndefined()
    const old = await requestBody({
      model: 'gpt-image-2.5-flare',
      prompt: 'x',
      inputs: [],
      options: opts({ format: 'gif', extras: { frameCount: 4 } })
    } as never)
    expect(old.body.frame_count).toBeUndefined()
  })
})

describe('cost: each frame against one image (OpenAI doesn’t publish how frames are billed)', () => {
  const out = (l: { unit: string; quantity: number }[]) =>
    l.find((x) => x.unit === 'image_output_token')!.quantity

  it('estimate: 1.25× the still image a frame; upper bound: 1.5×', () => {
    const still = estimateImage('gpt-image-2.6-flare', opts({ format: 'png' }), 20, 0)!
    const gif = estimateImage(
      'gpt-image-2.6-flare',
      opts({ format: 'gif', extras: { frameCount: 3 } }),
      20,
      0
    )!
    expect(out(gif)).toBe(Math.ceil(out(still) * 3 * GIF_FRAME_ESTIMATE))
    const b1 = boundImage('gpt-image-2.6-flare', opts({ format: 'png' }), 20, [])!
    const b3 = boundImage(
      'gpt-image-2.6-flare',
      opts({ format: 'gif', count: 2, extras: { frameCount: 3 } }),
      20,
      []
    )!
    expect(out(b3)).toBe(Math.ceil(out(b1) * 3 * GIF_FRAME_BOUND) * 2)
  })

  // Real usage (2026-11-23): 3 frames, Flare, low, 1024×640 → 1,584 output
  // tokens; the old estimate (and the cap's bound) said 1,347, 18 % low.
  it('the real-data GIF: neither the estimate nor the bound is below what it used', () => {
    const o = opts({ format: 'gif', size: '1024x640', quality: 'low', extras: { frameCount: 3 } })
    const est = out(estimateImage('gpt-image-2.6-flare', o, 80, 0)!)
    const bound = out(boundImage('gpt-image-2.6-flare', o, 80, [])!)
    expect(est).toBeGreaterThanOrEqual(1584)
    // Close, not wildly over (within 10 %).
    expect(est).toBeLessThanOrEqual(1584 * 1.1)
    expect(bound).toBeGreaterThan(est)
    // "auto" (it came back 512×512 and used 555): counted at the largest size, far over.
    const auto = opts({ format: 'gif', size: 'auto', quality: 'low', extras: { frameCount: 3 } })
    expect(out(estimateImage('gpt-image-2.6-flare', auto, 80, 0)!)).toBeGreaterThanOrEqual(555)
  })

  it('frames: the default 9 when not sent, 1 for stills', () => {
    expect(framesOf(opts({ format: 'gif' }))).toBe(9)
    expect(framesOf(opts({ format: 'gif', extras: { frameCount: 4 } }))).toBe(4)
    expect(framesOf(opts({ format: 'png', extras: { frameCount: 4 } }))).toBe(1)
  })
})

describe('reading animations', () => {
  it('GIF: frames, delays, length and loop', () => {
    const a = animInfo(sampleGif('x', 5, 120))!
    expect(a).toMatchObject({ frames: 5, durationMs: 600, plays: 0 })
    expect(a.delaysMs).toEqual([120, 120, 120, 120, 120])
    // A delay of 0 shows as 100 ms; no loop block plays once.
    const once = encodeGif({
      width: 4,
      height: 4,
      frames: 2,
      delayMs: 0,
      loop: null,
      palette: [[0, 0, 0]],
      pixel: () => 0
    })
    expect(animInfo(once)).toMatchObject({ frames: 2, durationMs: 200, plays: 1 })
    // A loop count n plays n + 1 times.
    const twice = encodeGif({
      width: 4,
      height: 4,
      frames: 2,
      delayMs: 50,
      loop: 1,
      palette: [[0, 0, 0]],
      pixel: () => 0
    })
    expect(animInfo(twice)?.plays).toBe(2)
    // One frame: a still.
    expect(animInfo(sampleGif('y', 1))).toBeNull()
    expect(inspectImage(sampleGif('z', 3)).animated).toBe(true)
  })

  it('animated WebP and APNG', () => {
    const chunk = (fourcc: string, data: Buffer) => {
      const head = Buffer.alloc(8)
      head.write(fourcc, 0, 'latin1')
      head.writeUInt32LE(data.length, 4)
      return Buffer.concat([head, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)])
    }
    const anim = Buffer.alloc(6)
    anim.writeUInt16LE(3, 4)
    const anmf = (ms: number) => {
      const d = Buffer.alloc(16)
      d.writeUIntLE(ms, 12, 3)
      return chunk('ANMF', d)
    }
    const body = Buffer.concat([
      Buffer.from('WEBP', 'latin1'),
      chunk('VP8X', Buffer.from([0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
      chunk('ANIM', anim),
      anmf(100),
      anmf(250)
    ])
    const riff = Buffer.alloc(8)
    riff.write('RIFF', 0, 'latin1')
    riff.writeUInt32LE(body.length, 4)
    expect(animInfo(Buffer.concat([riff, body]))).toMatchObject({
      frames: 2,
      durationMs: 350,
      plays: 3
    })
    // APNG: acTL + two fcTL (1/10 s, 1/4 s).
    const png = encodePng(2, 2, () => [0, 0, 0, 255])
    const pchunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4)
      len.writeUInt32BE(data.length)
      return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)])
    }
    const actl = Buffer.alloc(8)
    actl.writeUInt32BE(2, 0)
    const fctl = (num: number, den: number) => {
      const d = Buffer.alloc(26)
      d.writeUInt16BE(num, 20)
      d.writeUInt16BE(den, 22)
      return pchunk('fcTL', d)
    }
    const apng = Buffer.concat([
      png.subarray(0, 33),
      pchunk('acTL', actl),
      fctl(1, 10),
      fctl(1, 4),
      png.subarray(33)
    ])
    expect(animInfo(apng)).toMatchObject({ frames: 2, durationMs: 350, plays: 0 })
    expect(animFields(png)).toEqual({})
  })
})

describe('GIF refusals', () => {
  it('names GIF (no preview access) or the pixel budget; other refusals are left alone', () => {
    const r = (status: number, param: string, message: string, kind = 'bad_request') =>
      gifRefusal({ kind, status, param, message }, 'gif')
    expect(r(403, 'output_format', 'No access to the GIF preview', 'permission')).toBe('gif')
    expect(r(400, 'frame_count', 'frame_count is not supported')).toBe('gif')
    expect(r(400, 'frame_count', 'The GIF exceeds the total request pixel budget')).toBe('pixels')
    expect(r(400, 'size', 'Too many pixels for a GIF')).toBe('pixels')
    expect(r(400, 'prompt', 'Your prompt was refused')).toBeNull()
    expect(r(429, 'output_format', 'gif', 'rate_limit')).toBeNull()
    expect(
      gifRefusal({ kind: 'bad_request', status: 400, param: 'output_format' }, 'png')
    ).toBeNull()
  })
})

describe('making GIFs (fake OpenAI)', () => {
  it('Direct: saved as an animated .gif with its frames; cost from usage, frames counted', async () => {
    h = await chatHarness('gif-direct')
    const s = h.chat.createSession()
    const est = await h.chat.estimate(
      s.id,
      h.draft('a kite looping', { mode: 'direct', imageModel: FLARE, image: gifImage(h, 3) })
    )
    const still = await h.chat.estimate(
      s.id,
      h.draft('a kite looping', {
        mode: 'direct',
        imageModel: FLARE,
        image: { ...gifImage(h, 3), format: 'png' }
      })
    )
    expect(est.cost.usd).toBeGreaterThan(still.cost.usd * 2)
    await h.chat.send(
      s.id,
      h.draft('a kite looping', { mode: 'direct', imageModel: FLARE, image: gifImage(h, 3) })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const body = imageBodies(h)[0]
    expect(body).toMatchObject({ output_format: 'gif', frame_count: 3, frame_duration_ms: 200 })
    expect(body.stream).toBeUndefined()
    const asset = h.db.assets.get(images(a)[0].assetId!)!
    expect(asset).toMatchObject({
      format: 'gif',
      mime: 'image/gif',
      animated: true,
      frames: 3,
      durationMs: 600,
      plays: 0
    })
    expect(asset.path).toMatch(/\.gif$/)
    // The fake bills 1,056 image tokens per frame: three frames' worth.
    const line = asset.cost?.lines.find((l) => l.unit === 'image_output_token')
    expect(line?.quantity).toBe(1056 * 3)
  })

  it('Chat mode: GIFs use the app’s image tool (the built-in tool doesn’t document GIF)', async () => {
    h = await chatHarness('gif-chat')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('make an image of a kite looping', { imageModel: OPENAI_IMAGE, image: gifImage(h) })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const toolTypes = (responseBodies(h)[0].tools as { type: string; name?: string }[]).map(
      (t) => t.name ?? t.type
    )
    expect(toolTypes).not.toContain('image_generation')
    expect(toolTypes).toContain('create_image')
    expect(tools(a)[0]).toMatchObject({ name: 'create_image', status: 'done' })
    expect(images(a)[0]).toMatchObject({ status: 'done', gifTool: true })
    expect(images(a)[0].capTool).toBeUndefined()
    expect(imageBodies(h)[0]).toMatchObject({ output_format: 'gif', frame_count: 3 })
    // The chat model is told it's an animated GIF, with its frames (1.7.1).
    const told = JSON.stringify((responseBodies(h)[1].input as unknown[]).at(-1))
    expect(told).toMatch(/Done: made img_1 \(animated GIF, 3 frames, [^)]*\) with /)
    // A still image in the same chat goes back to the built-in tool.
    await h.chat.send(
      s.id,
      h.draft('Draw a kite', { imageModel: OPENAI_IMAGE, image: { ...gifImage(h), format: 'png' } })
    )
    await h.idle(s.id)
    const last = responseBodies(h).at(-1)!.tools as { type: string }[]
    expect(last.some((t) => t.type === 'image_generation')).toBe(true)
  })

  it('no GIF preview on the account: nothing charged, said clearly, GIF not offered for a week', async () => {
    h = await chatHarness('gif-no-access')
    h.key.value = 'sk-fake-gif_no_access-gifgifgif001'
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a kite', { mode: 'direct', imageModel: FLARE, image: gifImage(h) })
    )
    const a = reply(await h.idle(s.id))
    expect(a).toMatchObject({ status: 'failed', charged: 'no' })
    expect(a.error).toMatchObject({
      title: 'GIF not available',
      optionRefused: { model: 'gpt-image-2.6-flare', option: 'gif' }
    })
    expect(a.error?.message).toMatch(/nothing was charged.*preview/)
    expect(h.spend.today()).toEqual({ spent: 0, reserved: 0 })
    const caps = h.openai.models().find((m) => m.ref.model === 'gpt-image-2.6-flare')!.image!
    expect(caps.formats).not.toContain('gif')
    expect(caps.refusedFormats?.gif).toMatch(/refused GIF output.*tried again after/)
    expect(h.openai.optionStatus()).toMatchObject([{ model: 'gpt-image-2.6-flare', effort: 'gif' }])
    // Sunburst wasn't refused: still offered.
    const sun = h.openai.models().find((m) => m.ref.model === 'gpt-image-2.6-sunburst')!.image!
    expect(sun.formats).toContain('gif')
    // Never retried as a still by itself.
    expect(imageBodies(h)).toHaveLength(1)

    // A GIF sent (or queued) after that stops: never made as a paid PNG.
    // Direct (only ever an image): stops before anything is sent.
    await h.chat.send(
      s.id,
      h.draft('a kite again', { mode: 'direct', imageModel: FLARE, image: gifImage(h) })
    )
    const direct = reply(await h.idle(s.id))
    expect(direct).toMatchObject({ status: 'failed', charged: 'no' })
    expect(direct.error?.message).toMatch(
      /GIF isn’t available on .*refused GIF output.*Pick another format.*Nothing was sent or charged/
    )
    expect(h.spend.today()).toEqual({ spent: 0, reserved: 0 })

    // Chat with GIF still picked: a text question is answered (fourth review)…
    // Its estimate (what the cap and the gate see) has no image in it: the
    // app's tool won't make one (fifth review: a $0.02 cap once held it).
    const est = await h.chat.estimate(
      s.id,
      h.draft('What is two plus two?', { imageModel: FLARE, image: gifImage(h) })
    )
    expect(est.includesImage).toBeUndefined()
    expect(est.cost.lines.every((l) => l.category === 'chat')).toBe(true)
    // A model that wasn't refused still counts its image.
    const sunburst = await h.chat.estimate(
      s.id,
      h.draft('What is two plus two?', {
        imageModel: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
        image: gifImage(h)
      })
    )
    expect(sunburst.includesImage).toBe(true)
    expect(sunburst.cost.usd).toBeGreaterThan(est.cost.usd)
    await h.chat.send(
      s.id,
      h.draft('What is two plus two?', { imageModel: FLARE, image: gifImage(h) })
    )
    const text = reply(await h.idle(s.id))
    expect(text.status).toBe('done')
    expect(responseBodies(h)).toHaveLength(1)
    // … not through the built-in tool, which would have made a PNG.
    const offered = (responseBodies(h)[0].tools as { type: string; name?: string }[]).map(
      (t) => t.name ?? t.type
    )
    expect(offered).not.toContain('image_generation')

    // … and an image asked for in the chat is refused by the app's tool, with why.
    await h.chat.send(
      s.id,
      h.draft('make an image of a kite again', { imageModel: FLARE, image: gifImage(h) })
    )
    const asked = reply(await h.idle(s.id))
    expect(asked.status).toBe('done')
    expect(tools(asked)[0]).toMatchObject({ name: 'create_image', status: 'refused' })
    expect(JSON.stringify(tools(asked)[0])).toMatch(/GIF isn’t available on .*Pick another format/)

    // Never made as a still by itself: no image request after the refusal, no PNG.
    expect(imageBodies(h)).toHaveLength(1)
    expect(h.db.assets.list().filter((x) => x.format === 'png' && x.source !== 'upload')).toEqual(
      []
    )
  })

  it('too many pixels: said with what to change, not remembered', async () => {
    h = await chatHarness('gif-too-big')
    h.key.value = 'sk-fake-gif_too_big-gifgifgif00002'
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a kite', { mode: 'direct', imageModel: FLARE, image: gifImage(h, 16) })
    )
    const a = reply(await h.idle(s.id))
    expect(a).toMatchObject({ status: 'failed', charged: 'no' })
    expect(a.error?.title).toBe('Too many pixels for one GIF')
    expect(a.error?.message).toMatch(/fewer frames, a smaller size or fewer images/)
    expect(h.openai.optionStatus()).toEqual([])
  })

  it('the daily cap counts every frame (a hard stop)', async () => {
    h = await chatHarness('gif-cap', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 0.2 } }
    })
    const s = h.chat.createSession()
    const still = await h.chat.estimate(
      s.id,
      h.draft('a kite', {
        mode: 'direct',
        imageModel: FLARE,
        image: { ...gifImage(h, 16), format: 'png' }
      })
    )
    expect(still.confirm).toBeUndefined()
    const m = await h.chat.send(
      s.id,
      h.draft('a kite', { mode: 'direct', imageModel: FLARE, image: gifImage(h, 16) })
    )
    await until(
      "(await h!.messages(s.id)).find((x) => x.id === m.id)?.status !== 'waiting' → false",
      async () => {
        if ((await h!.messages(s.id)).find((x) => x.id === m.id)?.status !== 'waiting')
          throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    const w = (await h.chat.waiting(s.id))[0]
    expect(w.confirm).toMatchObject({ reason: 'daily-cap', blocked: true })
    expect(imageBodies(h)).toHaveLength(0)
  })

  it('the phone’s estimate counts frames too (origin phone)', async () => {
    h = await chatHarness('gif-phone')
    const s = h.chat.createSession()
    const pc = await h.chat.estimate(
      s.id,
      h.draft('a kite', { mode: 'direct', imageModel: FLARE, image: gifImage(h, 4) })
    )
    const phone = await h.chat.estimate(
      s.id,
      h.draft('a kite', { mode: 'direct', imageModel: FLARE, image: gifImage(h, 4) }),
      'phone'
    )
    expect(phone.cost.usd).toBeCloseTo(pc.cost.usd, 10)
    expect(pc.cost.usd).toBeGreaterThan(0)
  })

  it('2.5 with GIF picked: made as a still (said), never sent as GIF', async () => {
    h = await chatHarness('gif-25')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a kite', { mode: 'direct', imageModel: SUNBURST_25, image: gifImage(h) })
    )
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(imageBodies(h)[0].output_format).not.toBe('gif')
    expect(imageBodies(h)[0].frame_count).toBeUndefined()
  })
})
