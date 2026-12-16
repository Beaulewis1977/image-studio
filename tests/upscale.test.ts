// Upscale with Nano Banana 3 (1.10.0): Google's upscaling, from an image
// card on the PC. Images only (no prompt), one per send, as a PNG; an image
// that can't go as it is, is refused before anything is held or sent (it's
// never made smaller); 8K needs a 2K-tier image; Regenerate refuses an
// upscaled image; the phone can't run it. Fake servers only: nothing real
// is called or charged.

import { appendFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { imageRequestBytes, twoKTier, upscaleProblem } from '../src/shared/upscale'
import { runImages } from '../src/main/providers/gemini/interactions'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { FAKE_GEMINI_KEY, startFakeGemini } from '../tools/fake-gemini/server'
import { fakePng } from '../tools/fake-openai/responses'
import { UPSCALE_PC_ONLY } from '../src/main/chat/service'
import { chatHarness, type ChatHarness } from './chat-harness'

const NB3 = { provider: 'google', model: 'gemini-nano-banana-3' }

describe('Google’s upscaling rules (1.10.0)', () => {
  it('a 2K-tier image: more than 2,048 patches of 32 px, or a long side of 4,096 px', () => {
    expect(twoKTier({ width: 2048, height: 2048 })).toBe(true)
    expect(twoKTier({ width: 1448, height: 1448 })).toBe(true) // 46×46 = 2,116 patches
    expect(twoKTier({ width: 1024, height: 2048 })).toBe(false) // 2,048 exactly
    expect(twoKTier({ width: 1024, height: 1024 })).toBe(false)
    expect(twoKTier({ width: 600, height: 4096 })).toBe(true)
  })

  it('refused as it is (never shrunk): sides, total, shape, 20 MB, and 8K from under 2K', () => {
    const ok = { width: 1024, height: 1024, bytes: 2_000_000, mime: 'image/png' }
    expect(upscaleProblem(ok, '2K')).toBeNull()
    expect(upscaleProblem(ok, '4K')).toBeNull()
    expect(upscaleProblem(ok, '8K')).toMatch(
      /8K \(upscaled by Google\) needs an image of at least 2K/
    )
    expect(upscaleProblem({ ...ok, width: 2048, height: 2048 }, '8K')).toBeNull()
    expect(upscaleProblem({ ...ok, width: 12, height: 100 }, '2K')).toMatch(/16 to 16,384 px/)
    expect(upscaleProblem({ ...ok, width: 16_400, height: 2000 }, '2K')).toMatch(/16,384/)
    expect(upscaleProblem({ ...ok, width: 9000, height: 9000 }, '2K')).toMatch(/8192×8192/)
    expect(upscaleProblem({ ...ok, width: 1800, height: 200 }, '2K')).toMatch(/8:1/)
    // Google's 20 MB, counted as the provider counts the request (imageRequestBytes).
    const fits = (bytes: number) =>
      imageRequestBytes('', [{ mime: 'image/png', bytes }]) <= 20_000_000
    expect(fits(14_990_000)).toBe(true)
    expect(upscaleProblem({ ...ok, bytes: 14_990_000 }, '2K')).toBeNull()
    expect(fits(15_000_000)).toBe(false)
    expect(upscaleProblem({ ...ok, bytes: 15_000_000 }, '2K')).toMatch(
      /at most 20 MB in one request.*never shrinks it.*JPEG copy/
    )
    expect(upscaleProblem({ width: 0, height: 0, bytes: 1, mime: 'image/png' }, '2K')).toMatch(
      /size couldn’t be read/
    )
  })
})

describe('what an Upscale sends (1.10.0)', () => {
  it('the image only, the task, the size and PNG; no aspect ratio or thinking; 300 s', async () => {
    const server = await startFakeGemini()
    const c = new GeminiClient({
      base: server.base,
      fetcher: createFetcher(),
      streamFetcher: createStreamFetcher(),
      getKey: async () => FAKE_GEMINI_KEY
    })
    const timeouts: (number | undefined)[] = []
    const read = c.requestDecoding.bind(c)
    c.requestDecoding = (path, opts) => {
      timeouts.push(opts?.timeoutMs)
      return read(path, opts)
    }
    const png = fakePng('source', 48, false)
    try {
      const out = await runImages(
        c,
        {
          model: NB3.model,
          // Never sent with an upscale (Google refuses any text).
          prompt: 'ignored',
          options: {
            count: 1,
            partialImages: 0,
            size: '1:1',
            format: 'png',
            background: 'transparent',
            extras: { image_size: '4K', thinking_level: 'high' }
          },
          inputs: [
            {
              assetId: 'a',
              handle: 'img_1',
              mime: 'image/png',
              load: async () => new Uint8Array(png)
            }
          ],
          task: 'upscale'
        },
        { signal: new AbortController().signal, onJob: async () => undefined }
      )
      const body = server.bodies.at(-1)!
      const content = (body.input as { content: { type: string }[] }[])[0].content
      expect(content.map((x) => x.type)).toEqual(['image'])
      expect(body.response_format).toEqual({
        type: 'image',
        image_size: '4K',
        mime_type: 'image/png'
      })
      expect(body.generation_config).toEqual({ image_config: { task: 'upscale' } })
      expect(timeouts).toEqual([300_000])
      expect(out.results).toHaveLength(1)
    } finally {
      await server.close()
    }
  })
})

describe('Upscale in the app (1.10.0)', () => {
  let h: ChatHarness | undefined
  afterEach(async () => {
    await h?.close()
    h = undefined
  })

  /** A chat with one Nano Banana 3 image (the fake's 48×48 PNG). */
  async function withImage() {
    h = await chatHarness('upscale', { spending: { askAboveUsd: 100 } })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a glass apple', { mode: 'direct', imageModel: NB3 }))
    await h.idle(s.id)
    const made = h.db.assets.list().find((a) => a.sessionId === s.id)!
    return { s, made, base: h.chat.defaults(s.id) }
  }

  it('runs as a Direct message with no words; the new image is "Upscaled" from its source', async () => {
    const { s, made, base } = await withImage()
    const est = await h!.chat.estimateAction(
      s.id,
      base,
      { kind: 'upscale', sourceId: made.id },
      { target: '4K' }
    )
    // 1,120 input tokens for the image, and the 4K tier's output.
    expect(est.cost.lines.find((l) => l.unit === 'image_output_token')?.quantity).toBe(3780)
    const posts = h!.gemini.bodies.length
    await h!.chat.runAction(s.id, base, { kind: 'upscale', sourceId: made.id }, { target: '4K' })
    await h!.idle(s.id)
    const body = h!.gemini.bodies.at(-1)!
    expect(h!.gemini.bodies.length).toBe(posts + 1)
    expect(body.model).toBe(NB3.model)
    expect(JSON.stringify(body.input)).not.toMatch(/"type":"text"/)
    expect(body.generation_config).toEqual({ image_config: { task: 'upscale' } })
    const up = h!.db.assets.list().find((a) => a.lineage?.kind === 'upscale')!
    expect(up.lineage).toMatchObject({ kind: 'upscale', parentId: made.id, inputIds: [made.id] })
    // The source stays as it was: the same file, at the same size.
    expect(h!.db.assets.get(made.id)).toMatchObject({
      path: made.path,
      width: made.width,
      height: made.height,
      bytes: made.bytes
    })
    // And an upscaled image can't be regenerated (it has no prompt).
    await expect(
      h!.chat.estimateAction(s.id, base, { kind: 'regenerate', sourceId: up.id })
    ).rejects.toThrow(/upscaled image can’t be regenerated: use Upscale on the image it came from/)
  })

  it('refused before anything is held or sent: 8K from under 2K, or too large to send as it is', async () => {
    const { s, made, base } = await withImage()
    const posts = h!.gemini.bodies.length
    const rows = () => h!.spend.rowsIn({ start: 0, end: Number.POSITIVE_INFINITY }).length
    const spent = rows()
    const action = { kind: 'upscale' as const, sourceId: made.id }
    await expect(h!.chat.runAction(s.id, base, action, { target: '8K' })).rejects.toThrow(
      /8K \(upscaled by Google\) needs an image of at least 2K \(this one is 48×48\)/
    )
    // A file too big to go in one request (its real size: the facts are read from it).
    appendFileSync(made.path, Buffer.alloc(15_000_000))
    await expect(h!.chat.runAction(s.id, base, action, { target: '2K' })).rejects.toThrow(
      /Google takes at most 20 MB in one request/
    )
    expect(h!.gemini.bodies.length).toBe(posts)
    expect(rows()).toBe(spent)
  })

  it('the phone can’t run it, and an upscale message never carries words', async () => {
    const { s, made, base } = await withImage()
    const action = { kind: 'upscale' as const, sourceId: made.id }
    await expect(h!.chat.estimateAction(s.id, base, action, {}, 'phone')).rejects.toThrow(
      UPSCALE_PC_ONLY
    )
    await expect(h!.chat.runAction(s.id, base, action, {}, 'phone')).rejects.toThrow(
      UPSCALE_PC_ONLY
    )
    await expect(
      h!.chat.send(
        s.id,
        h!.draft('make it sharper', {
          mode: 'direct',
          imageModel: NB3,
          action,
          attachments: [{ assetId: made.id, role: 'edit' }]
        })
      )
    ).rejects.toThrow(/Upscale sends one image in Direct mode, with no words/)
  })
})
