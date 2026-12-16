// 8K on Nano Banana 3 (1.10.0): offered on that model only, labelled as
// upscaled (Google says 8K outputs "require additional upsampling time"),
// billed as 11,340 image tokens ($0.3402), sent as "8K" with 300 s to
// answer (Electron's fetch gives no more: round 1 of the review), PNG with a
// transparent background as at every other size. Fake
// server only: nothing real is called or charged.

import { describe, expect, it } from 'vitest'
import { costOf } from '../src/shared/pricing'
import {
  imageSizeToSend,
  modelInfo,
  imageMaxOutput
} from '../src/main/providers/gemini/capabilities'
import { boundImage, estimateImage, geminiPrices } from '../src/main/providers/gemini/prices'
import { runImages } from '../src/main/providers/gemini/interactions'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { FAKE_GEMINI_KEY, startFakeGemini } from '../tools/fake-gemini/server'

const NB3 = 'gemini-nano-banana-3'
const o = (size: string, extra: Record<string, unknown> = {}) => ({
  count: 1,
  partialImages: 0,
  extras: { image_size: size },
  ...extra
})
const sizes = (model: string) => {
  const x = modelInfo(model, () => undefined)!.image!.extras.find((e) => e.id === 'image_size')
  if (!x || x.kind !== 'choice') throw new Error('no Resolution')
  return x
}

describe('8K on Nano Banana 3 (1.10.0)', () => {
  it('offered on Nano Banana 3 only, labelled as upscaled by Google', () => {
    const r = sizes(NB3)
    expect(r.choices).toEqual([
      { value: '1K', label: '1K' },
      { value: '2K', label: '2K' },
      { value: '4K', label: '4K' },
      { value: '8K', label: '8K (upscaled by Google)' }
    ])
    expect(r.help).toMatch(
      /8K \(upscaled by Google\) is about 67 megapixels.*upscaling step at Google/
    )
    for (const m of ['gemini-nano-banana-2.1', 'gemini-3.1-flash-image', 'gemini-3-pro-image']) {
      expect(sizes(m).choices.map((c) => c.value)).not.toContain('8K')
      expect(imageSizeToSend(m, '8K')).toBeUndefined()
    }
    expect(imageSizeToSend(NB3, '8K')).toBe('8K')
  })

  it('billed as 11,340 image tokens ($0.3402); its bound adds the whole output limit', () => {
    const prices = geminiPrices(new Date('2026-12-15T12:00:00'))
    const est = estimateImage(NB3, o('8K'), 0, 0)!
    const image = est.find((l) => l.unit === 'image_output_token')!
    expect(image.quantity).toBe(11340)
    // $30 per million image tokens: the image alone is $0.3402 (pricing.md).
    const rate = prices.entries.find((e) => e.model === NB3 && e.unit === 'image_output_token')!
    expect((image.quantity * rate.usd!) / rate.per).toBeCloseTo(0.3402, 6)
    expect(costOf(est, { google: prices }, true).usd).toBeGreaterThan(0.3402)
    const bound = boundImage(NB3, o('8K'), 0, [])!
    expect(bound.find((l) => l.unit === 'image_output_token')?.quantity).toBe(11340)
    expect(bound.find((l) => l.unit === 'output_token')?.quantity).toBe(imageMaxOutput(NB3))
  })

  it('sent as "8K" with 300 s to answer (as every size); a transparent PNG as at every size', async () => {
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
    try {
      const run = (size: string) =>
        runImages(
          c,
          {
            model: NB3,
            prompt: 'a glass apple',
            options: o(size, { format: 'png', background: 'transparent', size: '1:1' }),
            inputs: []
          },
          { signal: new AbortController().signal, onJob: async () => undefined }
        )
      const out = await run('8K')
      expect(server.bodies.at(-1)!.response_format).toEqual({
        type: 'image',
        aspect_ratio: '1:1',
        image_size: '8K',
        mime_type: 'image/png',
        background: 'transparent'
      })
      expect(out.usage.find((l) => l.unit === 'image_output_token')?.quantity).toBe(11340)
      await run('4K')
      expect(timeouts).toEqual([300_000, 300_000])
    } finally {
      await server.close()
    }
  })
})
