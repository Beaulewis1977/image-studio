// Google answers read as they arrive (1.10.0): every image's base64 is
// decoded on the way and only the rest of the answer is parsed, so an 8K
// picture is never held as the answer's text or inside its parsed JSON.
// Pure functions over in-memory streams: no network, nothing charged.

import { describe, expect, it } from 'vitest'
import { BodyTooLargeError } from '../src/main/net/http'
import { PART_PREFIX, readDecoding } from '../src/main/providers/gemini/reply-stream'
import {
  imageTimeoutMs,
  MAX_IMAGE_ANSWER_BYTES,
  runImages
} from '../src/main/providers/gemini/interactions'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { createStreamFetcher } from '../src/main/net/http'
import { FAKE_GEMINI_KEY, startFakeGemini } from '../tools/fake-gemini/server'

/** A body that arrives in these pieces. */
function body(pieces: Uint8Array[]): ReadableStream<Uint8Array> {
  let i = 0
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < pieces.length) c.enqueue(pieces[i++])
      else c.close()
    }
  })
}
const bytesOf = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'utf8'))
/** `text` split at these offsets. */
function split(text: string, at: number[]): Uint8Array[] {
  const b = bytesOf(text)
  const cuts = [0, ...at, b.length]
  return cuts.slice(1).map((end, i) => b.subarray(cuts[i], end))
}

const RED = Buffer.from('a red apple, pixel by pixel'.repeat(3))
const BLUE = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 9])
/** An image answer as Google sends it: two pictures, some text, usage after them. */
const ANSWER = JSON.stringify({
  id: 'v1_x',
  status: 'completed',
  steps: [
    { type: 'thought', signature: 'c2ln' },
    {
      type: 'model_output',
      content: [
        { type: 'text', text: 'Here: {\\"data\\":\\"not an image\\"} and "data":"quoted"' },
        { type: 'image', mime_type: 'image/png', data: RED.toString('base64') },
        { type: 'image', data: BLUE.toString('base64'), mime_type: 'image/jpeg' }
      ]
    }
  ],
  usage: { total_output_tokens: 11340 }
})

describe('readDecoding (1.10.0)', () => {
  it('decodes each picture and parses the rest, split at every byte', async () => {
    for (let cut = 1; cut < ANSWER.length; cut++) {
      const out = await readDecoding(body(split(ANSWER, [cut])), 1 << 20)
      const it = out.json as { steps: { content?: { data?: string; text?: string }[] }[] }
      const content = it.steps[1].content!
      expect(content[0].text).toBe('Here: {\\"data\\":\\"not an image\\"} and "data":"quoted"')
      expect(content[1].data).toBe(`${PART_PREFIX}0`)
      expect(content[2].data).toBe(`${PART_PREFIX}1`)
      expect(Buffer.from(out.parts[0]).equals(RED)).toBe(true)
      expect(Buffer.from(out.parts[1]).equals(BLUE)).toBe(true)
      expect(out.parts).toHaveLength(2)
      expect((out.json as { usage: unknown }).usage).toEqual({ total_output_tokens: 11340 })
    }
  })

  it('one byte at a time', async () => {
    const b = bytesOf(ANSWER)
    const out = await readDecoding(body([...b].map((x) => Uint8Array.of(x))), 1 << 20)
    expect(Buffer.from(out.parts[0]).equals(RED)).toBe(true)
    expect(Buffer.from(out.parts[1]).equals(BLUE)).toBe(true)
  })

  it('JSON escapes inside the base64 (\\/ and \\u003d) are read as their characters', async () => {
    // Bytes whose base64 has both "/" and "=" in it.
    const b64 = Buffer.from([255, 255, 254, 63, 1, 250, 251, 7]).toString('base64')
    expect(b64).toMatch(/\//)
    expect(b64).toMatch(/=/)
    const escaped = b64.replace(/\//g, '\\/').replace(/=/g, '\\u003d')
    const text = `{"steps":[{"type":"model_output","content":[{"type":"image","data":"${escaped}"}]}]}`
    for (let cut = 1; cut < text.length; cut++) {
      const out = await readDecoding(body(split(text, [cut])), 1 << 20)
      expect(Buffer.from(out.parts[0]).toString('base64')).toBe(b64)
    }
  })

  it('stops at its limit: too large (as an answer read whole)', async () => {
    await expect(
      readDecoding(body(split(ANSWER, [100])), ANSWER.length - 1)
    ).rejects.toBeInstanceOf(BodyTooLargeError)
    // Exactly at the limit is read.
    await expect(readDecoding(body(split(ANSWER, [100])), ANSWER.length)).resolves.toBeTruthy()
  })

  it('an answer that ends inside a picture, or with something not base64 in it, is not an answer', async () => {
    const cut = ANSWER.indexOf(RED.toString('base64')) + 8
    await expect(
      readDecoding(body([bytesOf(ANSWER.slice(0, cut))]), 1 << 20)
    ).rejects.toBeInstanceOf(SyntaxError)
    const bad = '{"steps":[{"content":[{"type":"image","data":"QUJD\\n"}]}]}'
    await expect(readDecoding(body([bytesOf(bad)]), 1 << 20)).rejects.toBeInstanceOf(SyntaxError)
  })

  it('an answer with no pictures parses as it is', async () => {
    const text = JSON.stringify({
      status: 'completed',
      steps: [],
      usage: { total_output_tokens: 1 }
    })
    const out = await readDecoding(body(split(text, [7])), 1 << 20)
    expect(out.json).toEqual(JSON.parse(text))
    expect(out.parts).toEqual([])
  })
})

describe('image answers and their time (1.10.0)', () => {
  it('reads an answer up to 400 MB, as OpenAI’s image answers', () => {
    expect(MAX_IMAGE_ANSWER_BYTES).toBe(400 * 1024 * 1024)
  })

  it('8K gets 600 s (Google asks for 300 s or more at 4K and 8K); others 300 s', () => {
    expect(imageTimeoutMs('8K')).toBe(600_000)
    for (const s of ['4K', '2K', '1K', '512', undefined]) expect(imageTimeoutMs(s)).toBe(300_000)
  })
})

describe('an image request reads its answer as it arrives (1.10.0)', () => {
  it('goes through the decoding read, never an answer read whole', async () => {
    const server = await startFakeGemini()
    // The plain fetcher (an answer read whole, as text) refuses: only the
    // streamed read can bring the picture back.
    const c = new GeminiClient({
      base: server.base,
      fetcher: async () => {
        throw new Error('An image answer was read whole')
      },
      streamFetcher: createStreamFetcher(),
      getKey: async () => FAKE_GEMINI_KEY
    })
    try {
      const out = await runImages(
        c,
        {
          model: 'gemini-nano-banana-3',
          prompt: 'a red apple',
          options: { count: 1, partialImages: 0, format: 'png', extras: {} },
          inputs: []
        },
        { signal: new AbortController().signal, onJob: async () => undefined }
      )
      expect(out.results).toHaveLength(1)
      const r = out.results[0]
      expect(r.kind).toBe('bytes')
      if (r.kind === 'bytes') {
        expect(r.image.mime).toBe('image/png')
        expect(Buffer.from(r.image.bytes).subarray(1, 4).toString('latin1')).toBe('PNG')
      }
      expect(out.usage.length).toBeGreaterThan(0)
    } finally {
      await server.close()
    }
  })
})
