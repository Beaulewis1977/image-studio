// Large images (1.10.0): over 40 MP, the file is kept exactly as it is and
// only what's shown changes. Here: the line itself, Copy image (refused
// before anything is decoded or downloaded), and a chat model
// getting a large image's text line, never its pixels (OpenAI, Gemini and a
// custom endpoint alike). No network: nothing is sent or charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Asset } from '../src/shared/entities'
import { copyRefusal, isLargeImage, LARGE_IMAGE_PIXELS, largeSize } from '../src/shared/edits'
import { copyAsPicture } from '../src/main/gallery/open-copy'
import type { ContextImage, ContextItem } from '../src/main/providers/types'
import { imageLine, pixelsToSend } from '../src/main/providers/context-images'
import { toInput as openaiInput } from '../src/main/providers/openai/responses'
import { toInput as geminiInput } from '../src/main/providers/gemini/interactions'
import { buildContext, type ImageLoader } from '../src/main/chat/context'
import type { Message } from '../src/shared/chat'
import { chatHarness, OPENAI_CHAT, type ChatHarness } from './chat-harness'

const img = (handle: string, o: Partial<ContextImage> = {}): ContextImage => ({
  assetId: handle,
  handle,
  mime: 'image/png',
  load: async () => new Uint8Array([1, 2, 3]),
  ...o
})
const asset = (o: Partial<Asset>): Asset =>
  ({
    id: 'a1',
    name: 'apple',
    path: 'C:/lib/apple.png',
    format: 'png',
    mime: 'image/png',
    createdAt: 1,
    ...o
  }) as Asset

describe('the line (1.10.0)', () => {
  it('over 40 MP is large; at 40 MP or with no size it isn’t', () => {
    expect(LARGE_IMAGE_PIXELS).toBe(40_000_000)
    expect(isLargeImage({ width: 8192, height: 8192 })).toBe(true)
    expect(isLargeImage({ width: 22528, height: 2816 })).toBe(true)
    expect(isLargeImage({ width: 8000, height: 5000 })).toBe(false)
    expect(isLargeImage({ width: 8000, height: 5001 })).toBe(true)
    // Nano Banana 2.1's biggest 4K (8:1): as before.
    expect(isLargeImage({ width: 12288, height: 1536 })).toBe(false)
    expect(isLargeImage({})).toBe(false)
    expect(isLargeImage(null)).toBe(false)
    expect(largeSize({ width: 8192, height: 8192 })).toBe('8192×8192, 67 MP')
  })
})

describe('Copy image (1.10.0)', () => {
  const decoder = () => {
    const decoded: string[] = []
    const written: Buffer[] = []
    return {
      decoded,
      written,
      d: {
        decode: (path: string) => {
          decoded.push(path)
          return { isEmpty: () => false, toPNG: () => Buffer.from('png') }
        },
        write: async (png: Buffer) => {
          written.push(png)
        }
      }
    }
  }

  it('a large image is refused before it’s decoded; others are copied', async () => {
    const big = decoder()
    await expect(copyAsPicture(asset({ width: 8192, height: 8192 }), big.d)).rejects.toThrow(
      /too large to copy as a picture \(8192×8192, 67 MP\)\. Use Save a copy or Show in folder\.$/
    )
    expect(big.decoded).toEqual([])
    expect(big.written).toEqual([])
    const small = decoder()
    await copyAsPicture(asset({ width: 4096, height: 4096 }), small.d)
    expect(small.decoded).toEqual(['C:/lib/apple.png'])
    expect(small.written).toHaveLength(1)
  })

  it('the phone refuses an image whose size can’t be read, before anything is downloaded (round 2)', () => {
    const unknown =
      'This image’s size couldn’t be read, so it isn’t copied (it could be too large). Use Save to phone.'
    // No record (the size lookup failed), or none on it.
    for (const a of [
      null,
      undefined,
      {},
      { width: 1024 },
      { height: 1024 },
      { width: 0, height: 0 }
    ])
      expect(copyRefusal(a, true), JSON.stringify(a)).toBe(unknown)
    expect(copyRefusal({ width: 1024, height: 1024 }, true)).toBeNull()
    expect(copyRefusal({ width: 8192, height: 8192 }, true)).toMatch(/too large to copy/)
    // The PC reads the file itself: as before.
    expect(copyRefusal(null, false)).toBeNull()
    expect(copyRefusal({}, false)).toBeNull()
  })

  // Show in folder (which file, checked on disk): see
  // high-res-review.test.ts (round 1 of the review).
})

describe('a large image goes to a chat model as its text line (1.10.0)', () => {
  it('never as pixels, even one attached to the message being answered', () => {
    const big = img('img_2', { tooLarge: true, facts: 'still PNG, 8192×8192' })
    const items: ContextItem[] = [
      { key: 'u1', role: 'user', text: 'look', images: [img('img_1'), big] }
    ]
    const pixels = pixelsToSend(items, 8)
    expect(pixels.has(items[0].images[0])).toBe(true)
    expect(pixels.has(big)).toBe(false)
    expect(imageLine(big, 'the user')).toBe(
      '[Image img_2 (still PNG, 8192×8192; too large to send as a picture)]'
    )
  })

  it('OpenAI: its line, no input_image for it', async () => {
    const big = img('img_2', { tooLarge: true })
    const input = await openaiInput([{ key: 'u1', role: 'user', text: 'look', images: [big] }])
    const text = JSON.stringify(input)
    expect(text).not.toMatch(/input_image/)
    expect(text).toMatch(/too large to send as a picture/)
  })

  it('Gemini: a tool result’s large image is its line, not a request over 20 MB', async () => {
    const big = img('img_1', { tooLarge: true, load: async () => new Uint8Array(64) })
    const items: ContextItem[] = [
      { key: 'u1', role: 'user', text: 'Draw it at 8K', images: [] },
      {
        key: 'a1',
        role: 'assistant',
        text: '',
        images: [],
        toolCalls: [{ id: 'fc1', name: 'create_image', args: { prompt: 'fox' } }]
      },
      {
        key: 't1',
        role: 'tool',
        callId: 'fc1',
        name: 'create_image',
        output: 'Made img_1',
        images: [big]
      }
    ]
    // A budget the picture alone is over: it used to be refused ("20 MB").
    const input = await geminiInput(items, {}, 8)
    const text = JSON.stringify(input)
    expect(text).not.toMatch(/"type":"image"/)
    expect(text).toMatch(/too large to send as a picture/)
  })

  it('the chat context marks the file that goes: a reply image, or an attachment by its copy', () => {
    const large = new Set(['big', 'big-original'])
    const loader: ImageLoader = {
      bytesOf: async () => ({ bytes: new Uint8Array(1), mime: 'image/png' }),
      mimeOf: () => 'image/png',
      largeOf: (id) => large.has(id)
    }
    const messages = [
      {
        id: 'u1',
        sessionId: 's',
        role: 'user',
        createdAt: 1,
        updatedAt: 1,
        status: 'done',
        text: 'edit these',
        attachments: [
          // The original is large, but a smaller copy is what goes.
          { assetId: 'big-original', role: 'edit', sendAssetId: 'small-copy' },
          { assetId: 'big', role: 'reference' }
        ]
      },
      {
        id: 'r1',
        sessionId: 's',
        role: 'assistant',
        createdAt: 2,
        updatedAt: 2,
        status: 'done',
        text: '',
        items: [{ type: 'image', key: 'k1', status: 'done', assetId: 'big' }]
      }
    ] as unknown as Message[]
    const ctx = buildContext(messages, 'r1', loader)
    const [copy, ref] = ctx[0].images
    expect(copy.tooLarge).toBeUndefined()
    expect(ref.tooLarge).toBe(true)
    expect(ctx[1].images[0].tooLarge).toBe(true)
  })
})

describe('in a chat (1.10.0)', () => {
  let h: ChatHarness | undefined
  afterEach(async () => {
    await h?.close()
    h = undefined
  })

  it('the next message sends an 8K image the chat made as its text line, not its pixels', async () => {
    h = await chatHarness('large-context', { spending: { askAboveUsd: 100 } })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a glass apple', {
        mode: 'direct',
        imageModel: { provider: 'google', model: 'gemini-nano-banana-3' }
      })
    )
    await h.idle(s.id)
    const made = h.db.assets.list().find((a) => a.sessionId === s.id)!
    // Its record says 8K (the fake's file stays small).
    h.db.assets.put({ ...made, width: 8192, height: 8192 })
    const from = h.fake.responses.bodies.length
    await h.chat.send(s.id, h.draft('What is in it?', { mode: 'chat', chatModel: OPENAI_CHAT }))
    await h.idle(s.id)
    const sent = JSON.stringify(
      h.fake.responses.bodies.slice(from).find((b) => b.path === '/v1/responses')!.body
    )
    expect(sent).not.toMatch(/input_image/)
    expect(sent).toMatch(/8192×8192; too large to send as a picture/)
  })
})
