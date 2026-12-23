// Every nullable field of every registered tool accepts null (real-data
// re-check of PR #20: convert_media's nullable enums didn't list null, so
// strict mode made the model pick a value, and conversions came out rotated
// 90°, cropped 1:1 and flipped though nobody asked).

import { drawsFine } from './helpers'
import { afterEach, describe, expect, it } from 'vitest'
import type { SendOptions } from '../src/shared/chat'
import type { ModelInfo } from '../src/shared/providers/types'
import { imageTools, type ImageToolDeps } from '../src/main/tools/image-tools'
import { CONVERT_MEDIA, mediaTools } from '../src/main/tools/media-tools'
import { strictProblem, ToolRegistry } from '../src/main/tools/registry'
import type { TurnInfo } from '../src/main/tools/types'
import { ConvertService } from '../src/main/media/convert'
import { FfmpegTool } from '../src/main/media/ffmpeg-tool'
import { sampleGif } from '../src/main/fixtures/gif'
import { chatHarness, type ChatHarness } from './chat-harness'
import { FAKE_FFMPEG } from './convert-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const READY = {
  status: () => ({
    state: 'ready',
    encoders: { gif: true, webp: true, h264: true, vp9: true, av1: true }
  })
} as unknown as FfmpegTool

const turn = {
  send: {
    mode: 'chat',
    chatModel: { provider: 'p', model: 'chat' },
    imageModel: { provider: 'p', model: 'img' },
    videoModel: { provider: 'p', model: 'vid' }
  } as unknown as SendOptions,
  chatInfo: {
    ref: { provider: 'p', model: 'chat' },
    label: 'Chat',
    known: true,
    chat: { streaming: true, functionTools: true, imageInput: true }
  } as unknown as ModelInfo,
  imageInfo: {
    ref: { provider: 'p', model: 'img' },
    label: 'Img',
    known: true,
    image: { generate: true, edit: true, maxInputImages: 4, maxCount: 8 }
  } as unknown as ModelInfo,
  imagePath: 'tools',
  capTool: false,
  animate: true
} as unknown as TurnInfo

/** Every place in a schema where null is allowed by its type, and whether null really passes. */
function nullableFields(s: unknown, at: string, out: { at: string; ok: boolean }[] = []) {
  if (!s || typeof s !== 'object') return out
  const o = s as Record<string, unknown>
  const types = Array.isArray(o.type) ? o.type : [o.type]
  if (types.includes('null'))
    out.push({
      at,
      ok: (!Array.isArray(o.enum) || o.enum.includes(null)) && (!('const' in o) || o.const === null)
    })
  for (const [k, v] of Object.entries((o.properties ?? {}) as Record<string, unknown>))
    nullableFields(v, `${at}.${k}`, out)
  if (o.items) nullableFields(o.items, `${at}[]`, out)
  for (const [i, v] of ((o.anyOf ?? []) as unknown[]).entries())
    nullableFields(v, `${at}.anyOf[${i}]`, out)
  return out
}

describe('every registered tool’s nullable fields accept null', () => {
  const deps = { registry: { get: () => undefined } } as unknown as ImageToolDeps
  const all = new ToolRegistry([
    ...imageTools(deps),
    ...mediaTools({ convert: () => undefined as never, ffmpeg: () => READY, checkSvg: drawsFine })
  ]).all()

  it('the image tools, convert_media and animate_svg', () => {
    expect(all.map((t) => t.name).sort()).toEqual(
      ['animate_svg', 'convert_media', 'create_image', 'create_video', 'edit_image'].sort()
    )
    let count = 0
    for (const t of all) {
      const schema = t.parameters(turn)
      expect(strictProblem(schema), t.name).toBeNull()
      for (const f of nullableFields(schema, t.name)) {
        count++
        expect(f.ok, f.at).toBe(true)
      }
    }
    // convert_media alone has 20 nullable settings (6 of them lists).
    expect(count).toBeGreaterThanOrEqual(20)
  })

  it('the registry’s strict check refuses a nullable list without null', () => {
    const bad = (prop: object) => ({
      type: 'object',
      properties: { x: prop },
      required: ['x'],
      additionalProperties: false
    })
    expect(strictProblem(bad({ type: ['string', 'null'], enum: ['a', 'b'] }))).toBe(
      'parameters.x is nullable but its enum has no null'
    )
    expect(strictProblem(bad({ type: ['string', 'null'], enum: ['a', null] }))).toBeNull()
    expect(strictProblem(bad({ type: ['integer', 'null'], const: 3 }))).toBe(
      'parameters.x is nullable but its const isn’t null'
    )
  })
})

describe('convert_media through the chat (fake OpenAI sends what strict mode allows)', () => {
  it('“convert this GIF to MP4” adds no steps; “…, rotate 90°” adds only the rotation', async () => {
    const svc = { current: undefined as ConvertService | undefined }
    const ffmpeg = { current: undefined as FfmpegTool | undefined }
    h = await chatHarness(
      'null-enums',
      {},
      {
        tools: mediaTools({
          convert: () => svc.current!,
          ffmpeg: () => ffmpeg.current!,
          checkSvg: drawsFine
        })
      }
    )
    ffmpeg.current = new FfmpegTool({
      dataDir: h.dataDir,
      allowDownload: () => () => undefined,
      fixtures: {
        exe: { file: process.execPath, prefix: [FAKE_FFMPEG] },
        path: 'C:\\fake\\ffmpeg.exe'
      }
    })
    svc.current = new ConvertService({
      dataDir: h.dataDir,
      db: h.db,
      images: h.images,
      ffmpeg: ffmpeg.current,
      timeoutMs: 10_000
    })
    const gif = await h.images.save({
      bytes: sampleGif('kite', 3, 200, 32),
      mime: 'image/gif',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'a kite'
    })
    const s = h.chat.createSession()
    const ask = async (text: string, attach: boolean) => {
      const before = svc.current!.list().length
      await h!.chat.send(
        s.id,
        h!.draft(text, attach ? { attachments: [{ assetId: gif.id, role: 'reference' }] } : {})
      )
      const msgs = await h!.idle(s.id)
      const reply = msgs.filter((m) => m.role === 'assistant').at(-1)!
      const card = reply.items?.find((i) => i.type === 'tool' && i.name === CONVERT_MEDIA)
      const job = svc.current!.list()[before]
      return { card, steps: job ? h!.db.assets.get(job.assetId!)!.options?.convert : undefined }
    }
    const plain = await ask('convert this GIF to MP4', true)
    expect(plain.card).toMatchObject({ status: 'done', summary: 'MP4 (H.264) · free, on this PC' })
    expect(plain.steps).toMatchObject({ steps: [] })
    const rotated = await ask('convert it to MP4, rotate 90°', false)
    expect(rotated.card).toMatchObject({
      status: 'done',
      summary: 'MP4 (H.264) · rotate 90° · free, on this PC'
    })
    expect(rotated.steps).toMatchObject({ steps: [{ op: 'rotate', deg: 90 }] })
  })
})
