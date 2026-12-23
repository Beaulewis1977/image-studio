// The chat model is told each image's facts (animated or still, format,
// frames, length, size), and convert_media's card shows every step it will
// do (real-data check of PR #20: the model took a 3-frame GIF for a still,
// and a conversion it was asked for came out rotated and cropped unasked,
// while the card said only "MP4 (H.264)").

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { checkRecipe } from '../src/shared/recipe'
import { describeRecipe } from '../src/shared/recipe-plan'
import { imageFacts } from '../src/main/chat/context'
import { CONVERT_MEDIA, mediaTools } from '../src/main/tools/media-tools'
import type { FfmpegTool } from '../src/main/media/ffmpeg-tool'
import type { ToolCallCtx } from '../src/main/tools/types'
import { sampleGif } from '../src/main/fixtures/gif'
import { drawsFine } from './helpers'
import { chatHarness, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

describe('an image’s facts for the chat model', () => {
  it('animated or still, format, frames, length, rate and size', () => {
    expect(
      imageFacts({
        format: 'gif',
        width: 1024,
        height: 640,
        animated: true,
        frames: 3,
        durationMs: 600
      })
    ).toBe('animated GIF, 3 frames, 0.6 s, 1024×640')
    expect(imageFacts({ format: 'png', width: 1024, height: 1024 })).toBe('still PNG, 1024×1024')
    expect(
      imageFacts({
        format: 'mp4',
        media: 'video',
        width: 512,
        height: 512,
        durationMs: 3000,
        fps: 30,
        frames: 90
      })
    ).toBe('MP4 video, 3 s, 30 fps, 512×512')
    expect(
      imageFacts({
        format: 'svg',
        width: 36,
        height: 12,
        lineage: { kind: 'animate', parentId: null, inputIds: [] }
      })
    ).toBe('animated SVG, 36×12')
    expect(imageFacts({ format: 'jpg', width: 10, height: 20 })).toBe('still JPEG, 10×20')
  })

  it('every image in the request says what it is, the ones attached as pictures too', async () => {
    h = await chatHarness('facts-request')
    const gif = await h.images.save({
      bytes: sampleGif('kite', 3, 200, 32),
      mime: 'image/gif',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'a kite'
    })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('turn this into an MP4', { attachments: [{ assetId: gif.id, role: 'reference' }] })
    )
    await h.idle(s.id)
    const body = h.fake.responses.bodies.find((b) => b.path === '/v1/responses')!.body as {
      input: { role?: string; content?: string | { type: string; text?: string }[] }[]
    }
    const texts = body.input.flatMap((i) =>
      Array.isArray(i.content) ? i.content.map((c) => c.text ?? '') : [i.content ?? '']
    )
    expect(texts).toContain('[Image img_1 (animated GIF, 3 frames, 0.6 s, 32×32)]')
  })
})

describe('convert_media shows every step it will do', () => {
  const READY = {
    status: () => ({
      state: 'ready',
      encoders: { gif: true, webp: true, h264: true, vp9: true, av1: true }
    })
  } as unknown as FfmpegTool
  // A clip with no sound to drop (the service's sound check, Phase 9b).
  const convert = { soundNote: async () => null, findAudio: () => undefined }
  const tool = mediaTools({
    convert: () => convert as never,
    ffmpeg: () => READY,
    checkSvg: drawsFine
  }).find((t) => t.name === CONVERT_MEDIA)!
  const user: Message = {
    id: 'u-1',
    sessionId: 's',
    role: 'user',
    createdAt: 1,
    updatedAt: 1,
    status: 'done',
    text: 'make it an MP4',
    attachments: [{ assetId: 'gif-1', role: 'reference' }]
  }
  const ctx = {
    sessionId: 's',
    messageId: 'a-1',
    call: { id: 'c', name: CONVERT_MEDIA, args: {} },
    turn: {},
    user,
    messages: [user],
    signal: new AbortController().signal
  } as unknown as ToolCallCtx

  it('the card lists each step, so one nobody asked for can’t hide', async () => {
    const r = await tool.check(
      { image_ids: ['img_1'], what: 'convert', format: 'mp4', rotate: 90, crop: '9:16', loop: 2 },
      ctx
    )
    expect(r).toMatchObject({
      ok: true,
      card: { summary: 'MP4 (H.264) · crop 9:16 · rotate 90° · repeats 2× · free, on this PC' }
    })
    const plain = await tool.check(
      { image_ids: ['img_1'], what: 'convert', format: 'mp4', rotate: null, crop: null },
      ctx
    )
    expect(plain).toMatchObject({ card: { summary: 'MP4 (H.264) · free, on this PC' } })
  })

  it('its guidance: only what the user asked for, every other setting null', () => {
    const d = tool.description({} as never)
    expect(d).toMatch(/Apply only what the user asked for: set every other setting to null/)
    expect(d).toMatch(/whether it’s animated or still/)
  })

  it('every step and output setting in words, in the order they’re done', () => {
    expect(
      describeRecipe(
        checkRecipe({
          inputs: ['a'],
          steps: [
            { op: 'fade', inMs: 200, outMs: 0 },
            { op: 'caption', text: 'Hello there', position: 'top' },
            { op: 'look', grayscale: true, blur: 2 },
            { op: 'flip', h: true, v: false },
            { op: 'scale', width: 480 },
            { op: 'boomerang' },
            { op: 'trim', startMs: 500, endMs: 2000 },
            { op: 'interpolate', fps: 24, mode: 'motion' }
          ],
          output: { format: 'gif', plays: 0, colors: 64, maxMb: 1 }
        })
      )
    ).toBe(
      'GIF · trim 0.5 s–2 s · boomerang · smooth to 24 fps (motion) · flip left ↔ right · width 480 px · black and white · blur 2 px · caption “Hello there” · fade in 200 ms · loops forever · 64 colours · under 1 MB'
    )
  })
})
