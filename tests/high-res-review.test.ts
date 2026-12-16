// Round 1 of the 1.10.0 review (Codex, at 0f2c74b): a test for each fix,
// each shown failing with its fix broken on purpose. Fake servers, temp
// folders and in-memory streams only: nothing real is called or charged.

import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** What Windows was asked to open or show, and the app's protocol handlers. */
const electron = vi.hoisted(() => ({
  open: [] as string[],
  show: [] as string[],
  protocols: new Map<string, (req: Request) => Promise<Response>>()
}))
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
  dialog: {},
  clipboard: {},
  ClipboardItem: class {},
  nativeImage: {},
  shell: {
    openPath: async (p: string) => {
      electron.open.push(p)
      return ''
    },
    showItemInFolder: (p: string) => {
      electron.show.push(p)
    }
  },
  protocol: {
    handle: (scheme: string, fn: (req: Request) => Promise<Response>) =>
      electron.protocols.set(scheme, fn),
    registerSchemesAsPrivileged: () => undefined
  },
  app: {}
}))

import type { Asset } from '../src/shared/entities'
import type { Message } from '../src/shared/chat'
import { imageRequestBytes, sizeLabel, upscaleProblem, upscaleTitle } from '../src/shared/upscale'
import { checkDraft } from '../src/main/chat/validate'
import { UPSCALE_PC_ONLY } from '../src/main/chat/service'
import { libraryFile } from '../src/main/gallery/open-copy'
import { callAsPhone } from '../src/main/ipc-guard'
import { registerIpc, type IpcDeps } from '../src/main/ipc'
import { handleAssetProtocol } from '../src/main/services/asset-protocol'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { IMAGE_TIMEOUT_MS, runImages } from '../src/main/providers/gemini/interactions'
import { estimateImage } from '../src/main/providers/gemini/prices'
import { PART_PREFIX, readDecoding } from '../src/main/providers/gemini/reply-stream'
import { toInput as openaiInput } from '../src/main/providers/openai/responses'
import { imageAnswer, type ImageArgs, type ImageToolDeps } from '../src/main/tools/image-tools'
import type { ToolCallCtx } from '../src/main/tools/types'
import { ProviderError, type ContextItem, type ImageRequest } from '../src/main/providers/types'
import { createFetcher, createStreamFetcher, type StreamFetcher } from '../src/main/net/http'
import { FAKE_GEMINI_KEY, startFakeGemini } from '../tools/fake-gemini/server'
import { fakePng } from '../tools/fake-openai/responses'
import { chatHarness, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'
import { harnessChanged, until } from './until'

const NB3 = { provider: 'google', model: 'gemini-nano-banana-3' }

// ─── Reading Google's image answers (P1 2, P1 3) ───────────────────────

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
const utf8 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'utf8'))
/** `text` cut into pieces of `n` bytes. */
const pieces = (text: string, n: number): Uint8Array[] => {
  const b = utf8(text)
  const out: Uint8Array[] = []
  for (let i = 0; i < b.length; i += n) out.push(b.subarray(i, i + n))
  return out
}

const RED = Buffer.from('a red apple, pixel by pixel')
const BLUE = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 9, 63])
const GREEN = Buffer.from('green: the third picture!')

/** A client whose every image answer is `answer` (as Google would stream it, in small pieces). */
function answering(answer: string): GeminiClient {
  const streamFetcher: StreamFetcher = async () => ({
    ok: true,
    status: 200,
    header: () => null,
    body: body(pieces(answer, 7))
  })
  return new GeminiClient({
    base: 'http://127.0.0.1:9/v1beta',
    fetcher: createFetcher(),
    streamFetcher,
    getKey: async () => FAKE_GEMINI_KEY
  })
}
const request = (o: Partial<ImageRequest> = {}): ImageRequest => ({
  model: NB3.model,
  prompt: 'an apple',
  options: { count: 1, partialImages: 0, format: 'png', extras: {} },
  inputs: [],
  ...o
})
const ctx = () => ({ signal: new AbortController().signal, onJob: async () => undefined })
/** What a request's error says (its kind, whether it may have been charged, its words). */
async function failure(
  p: Promise<unknown>
): Promise<{ kind: string; charged: string; message: string }> {
  try {
    await p
  } catch (err) {
    expect(err).toBeInstanceOf(ProviderError)
    const e = err as ProviderError
    return { kind: e.info.kind, charged: e.charged, message: e.info.message }
  }
  throw new Error('It didn’t fail')
}
const steps = (content: string): string =>
  `{"status":"completed","steps":[{"type":"model_output","content":[${content}]}],"usage":{"total_output_tokens":1120}}`

describe('a Google image answer: every image is read, or nothing is saved (P1 2)', () => {
  it('JSON whitespace around the colon is decoded on the way, as the compact form is', async () => {
    const answer = steps(
      [
        `{"type":"image","data" : "${RED.toString('base64')}"}`,
        `{"type":"image","data"\t:\n "${BLUE.toString('base64')}"}`,
        `{"type":"image",\r\n "data":"${GREEN.toString('base64')}"}`
      ].join(',')
    )
    for (const n of [1, 3, 64]) {
      const out = await readDecoding(body(pieces(answer, n)), 1 << 20)
      expect(out.parts.map((p) => Buffer.from(p).toString('hex'))).toEqual([
        RED.toString('hex'),
        BLUE.toString('hex'),
        GREEN.toString('hex')
      ])
      const content = (out.json as { steps: { content: { data: string }[] }[] }).steps[0].content
      expect(content.map((c) => c.data)).toEqual([0, 1, 2].map((i) => `${PART_PREFIX}${i}`))
    }
  })

  it('"data" that is text, a value, or not a string is left alone', async () => {
    const answer = steps(
      [
        `{"type":"text","text":"the \\"data\\" : \\"QUJD\\" here, and data"}`,
        `{"type":"text","text":"data"}`,
        `{"type":"image","note":"data","data":"${RED.toString('base64')}"}`
      ].join(',') + `,{"type":"x","data":null}`
    )
    const out = await readDecoding(body(pieces(answer, 5)), 1 << 20)
    expect(out.parts).toHaveLength(1)
    const content = (out.json as { steps: { content: Record<string, unknown>[] }[] }).steps[0]
      .content
    expect(content[0].text).toBe('the "data" : "QUJD" here, and data')
    expect(content[2]).toEqual({ type: 'image', note: 'data', data: `${PART_PREFIX}0` })
    expect(content[3]).toEqual({ type: 'x', data: null })
  })

  it('a reply with pictures written three ways saves all three, in order, at their usage', async () => {
    // Compact, spaced, and a key written with an escape (the decoder doesn't
    // take that one: it stays base64 in the answer, and the reader decodes it).
    const answer = steps(
      [
        `{"type":"image","mime_type":"image/png","data":"${RED.toString('base64')}"}`,
        `{"type":"image","mime_type":"image/png","data" : "${BLUE.toString('base64')}"}`,
        `{"type":"image","mime_type":"image/png","d\\u0061ta":"${GREEN.toString('base64')}"}`
      ].join(',')
    )
    const out = await runImages(answering(answer), request(), ctx())
    expect(
      out.results.map((r) => (r.kind === 'bytes' ? Buffer.from(r.image.bytes).toString() : ''))
    ).toEqual([RED.toString(), BLUE.toString(), GREEN.toString()])
    expect(out.usage.length).toBeGreaterThan(0)
  })

  it('an image part that can’t be read (no data) fails the reply as maybe charged', async () => {
    const answer = steps(
      [
        `{"type":"image","data":"${RED.toString('base64')}"}`,
        `{"type":"image","uri":"https://example.invalid/x.png"}`
      ].join(',')
    )
    expect(await failure(runImages(answering(answer), request(), ctx()))).toEqual({
      kind: 'unknown',
      charged: 'maybe',
      message: 'Google’s answer had 2 images and 1 could be read, so nothing in it was saved.'
    })
  })
})

describe('strict base64: a damaged picture is never saved (P1 3)', () => {
  const bad: [string, string][] = [
    ['a character not in base64', 'QU!JDRA=='],
    ['bytes after the padding', 'QUJDRA==QUJD'],
    ['an unfinished group', 'QUJDR'],
    ['padding in the wrong place', 'QR==QUJD'],
    ['three padding characters', 'Q==='],
    ['unused bits that aren’t zero', 'QUJDRB=='],
    ['a JSON escape that isn’t base64', 'QUJD\\nRA=='],
    ['a raw newline in the string', 'QUJD\nRA=='],
    ['a raw tab in the string', 'QUJD\tRA=='],
    ['a space in the string', 'QUJD RA=='],
    // Each of these is the right length, so only that one rule catches it.
    ['a character not in base64, at a length that looks right', 'QU!JRA=='],
    ['a space, at a length that looks right', 'QUJ RA=='],
    ['a control character, at a length that looks right', 'QUJ\u0001RA=='],
    ['a last group with its padding left off', 'QUJDQUI']
  ]
  for (const [why, data] of bad)
    it(`${why}: the answer can’t be read, and no image is saved`, async () => {
      const answer = steps(`{"type":"image","data":"${data}"}`)
      await expect(readDecoding(body(pieces(answer, 3)), 1 << 20)).rejects.toBeInstanceOf(
        SyntaxError
      )
      expect(await failure(runImages(answering(answer), request(), ctx()))).toEqual({
        kind: 'unknown',
        charged: 'maybe',
        message: 'Google’s answer couldn’t be read, so nothing in it was saved.'
      })
      // The same base64, read as it is in the answer (a key the decoder
      // doesn't take): the same strict rule, so no image either.
      const inline = steps(`{"type":"image","d\\u0061ta":"${data}"}`)
      expect((await failure(runImages(answering(inline), request(), ctx()))).charged).toBe('maybe')
    })

  it('good base64 (padding split anywhere, "\\/" and "\\u003d" escapes) is read exactly', async () => {
    for (const bytes of [Buffer.from('A'), Buffer.from('AB'), Buffer.from([255, 255, 254, 63])]) {
      const b64 = bytes.toString('base64').replace(/\//g, '\\/').replace(/=/g, '\\u003d')
      const answer = steps(`{"type":"image","data":"${b64}"}`)
      for (const n of [1, 2, 5]) {
        const out = await readDecoding(body(pieces(answer, n)), 1 << 20)
        expect(Buffer.from(out.parts[0]).equals(bytes)).toBe(true)
      }
    }
  })
})

// ─── 300 s (P1 4) ───────────────────────────────────────────────────────

describe('image requests promise no more than Electron’s fetch gives (P1 4)', () => {
  it('8K and Upscale wait 300 s, as every image request does', async () => {
    expect(IMAGE_TIMEOUT_MS).toBe(300_000)
    const server = await startFakeGemini()
    const c = new GeminiClient({
      base: server.base,
      fetcher: createFetcher(),
      streamFetcher: createStreamFetcher(),
      getKey: async () => FAKE_GEMINI_KEY
    })
    const timeouts: (number | undefined)[] = []
    const read = c.requestDecoding.bind(c)
    c.requestDecoding = (path, o) => {
      timeouts.push(o?.timeoutMs)
      return read(path, o)
    }
    const png = fakePng('source', 48, false)
    try {
      await runImages(
        c,
        request({
          options: { count: 1, partialImages: 0, format: 'png', extras: { image_size: '8K' } }
        }),
        ctx()
      )
      await runImages(
        c,
        request({
          prompt: '',
          options: { count: 1, partialImages: 0, format: 'png', extras: { image_size: '4K' } },
          inputs: [
            {
              assetId: 'a',
              handle: 'img_1',
              mime: 'image/png',
              load: async () => new Uint8Array(png)
            }
          ],
          task: 'upscale'
        }),
        ctx()
      )
      expect(timeouts).toEqual([300_000, 300_000])
    } finally {
      await server.close()
    }
  })
})

// ─── One request-size sum (P2 8) ────────────────────────────────────────

describe('Upscale’s size check and the provider’s are one sum (P2 8)', () => {
  /** The biggest PNG the Upscale check lets go. */
  function largest(): number {
    let lo = 0
    let hi = 20_000_000
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (upscaleProblem({ width: 1024, height: 1024, bytes: mid, mime: 'image/png' }, '2K'))
        hi = mid - 1
      else lo = mid
    }
    return lo
  }

  it('what the check lets go, the provider sends; a byte more is refused by both, before anything is sent', async () => {
    const max = largest()
    expect(max).toBeGreaterThan(14_000_000)
    expect(imageRequestBytes('', [{ mime: 'image/png', bytes: max }])).toBeLessThanOrEqual(
      20_000_000
    )
    const posts: string[] = []
    const c = new GeminiClient({
      base: 'http://127.0.0.1:9/v1beta',
      fetcher: createFetcher(),
      streamFetcher: async (url) => {
        posts.push(url)
        throw new Error('nothing is sent in this test')
      },
      getKey: async () => FAKE_GEMINI_KEY
    })
    // Stopped already: once the size check has passed it stops there (not charged).
    const stopped = new AbortController()
    stopped.abort()
    const upscale = (bytes: number) =>
      runImages(
        c,
        request({
          prompt: '',
          options: { count: 1, partialImages: 0, format: 'png', extras: { image_size: '2K' } },
          inputs: [
            {
              assetId: 'a',
              handle: 'img_1',
              mime: 'image/png',
              load: async () => new Uint8Array(bytes)
            }
          ],
          task: 'upscale'
        }),
        { signal: stopped.signal, onJob: async () => undefined }
      )
    expect(await failure(upscale(max))).toMatchObject({ kind: 'cancelled', charged: 'no' })
    expect(
      upscaleProblem({ width: 1024, height: 1024, bytes: max + 1, mime: 'image/png' }, '2K')
    ).toMatch(/Google takes at most 20 MB in one request/)
    expect(await failure(upscale(max + 1))).toMatchObject({ kind: 'bad_request', charged: 'no' })
    expect(posts).toEqual([])
  })
})

// ─── The phone and the queue (P1 1), its estimate (P3 14), its text (P2 12) ─

describe('an Upscale goes only from the PC, as its image is now (P1 1)', () => {
  let h: ChatHarness | undefined
  afterEach(async () => {
    vi.restoreAllMocks()
    await h?.close()
    h = undefined
  })

  /** A chat with one Nano Banana 3 image (the fake's 48×48 PNG). */
  async function withImage() {
    h = await chatHarness('upscale-review', { spending: { askAboveUsd: 100 } })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a glass apple', { mode: 'direct', imageModel: NB3 }))
    await h.idle(s.id)
    const made = h.db.assets.list().find((a) => a.sessionId === s.id)!
    return { s, made, base: h.chat.defaults(s.id) }
  }
  const replyTo = (list: Message[], userId: string): Message | undefined =>
    list.find((m) => m.role === 'assistant' && m.replyTo === userId)
  /** A Direct image under way, held at Google once it's written down and held here. */
  async function busy(sid: string): Promise<void> {
    h!.gemini.hold()
    const pear = await h!.chat.send(sid, h!.draft('a pear', { mode: 'direct', imageModel: NB3 }))
    await until(
      'the pear is written down',
      async () => !!replyTo(await h!.messages(sid), pear.id)?.jobId,
      harnessChanged(h!)
    )
  }

  it('chat:send never carries an Upscale (from the window or the phone)', () => {
    const draft = {
      mode: 'direct',
      chatModel: { provider: 'openai', model: 'gpt-6.2-sol' },
      imageModel: NB3,
      videoModel: null,
      image: {
        size: 'auto',
        quality: 'auto',
        count: 1,
        format: 'png',
        background: 'auto',
        partialImages: 0,
        extras: { image_size: '8K' }
      },
      reasoningEffort: 'default',
      stream: false,
      text: '',
      attachments: [{ assetId: 'img1', role: 'edit' }]
    }
    expect(() => checkDraft({ ...draft, action: { kind: 'upscale', sourceId: 'img1' } })).toThrow(
      /Invalid message: action/
    )
    expect(() =>
      checkDraft({ ...draft, text: 'x', action: { kind: 'variation', sourceId: 'img1' } })
    ).not.toThrow()
  })

  it('Retry from the phone is refused before anything is held, written down or sent', async () => {
    const { s, made, base } = await withImage()
    const action = { kind: 'upscale' as const, sourceId: made.id }
    // An Upscale on the PC that Google turns down (busy: not charged).
    h!.gemini.setScenario('busy')
    const user = await h!.chat.runAction(s.id, base, action, { target: '2K' })
    await h!.idle(s.id)
    h!.gemini.setScenario('ok')
    const failed = replyTo(await h!.messages(s.id), user.id)!
    expect(failed.status).toBe('failed')
    const posts = h!.gemini.bodies.length
    const jobs = h!.jobs.all().length
    const reserve = vi.spyOn(h!.spend, 'reserve')
    await h!.chat.retry(s.id, failed.id, 'phone')
    await h!.idle(s.id)
    expect(h!.gemini.bodies.length).toBe(posts)
    expect(h!.jobs.all().length).toBe(jobs)
    expect(reserve).not.toHaveBeenCalled()
    expect(replyTo(await h!.messages(s.id), user.id)!.confirm).toMatchObject({
      reason: 'upscale',
      blocked: true,
      message: UPSCALE_PC_ONLY
    })
    // On the PC it goes.
    await h!.chat.confirmRetry(s.id, failed.id, false)
    await h!.chat.retry(s.id, failed.id)
    await h!.idle(s.id)
    expect(h!.gemini.bodies.length).toBe(posts + 1)
    expect(h!.db.assets.list().some((a) => a.lineage?.kind === 'upscale')).toBe(true)
    // Retry estimated it as an Upscale too (no thinking: P3 14).
    const sentAgain = (await h!.messages(s.id)).find((m) => m.id === user.id)!
    expect(sentAgain.estimate!.lines.some((l) => l.unit === 'output_token' && l.quantity > 0)).toBe(
      false
    )
  })

  it('a queued Upscale from the phone, or whose image is now too big to send, waits refused: nothing held, written down or sent', async () => {
    const { s, made, base } = await withImage()
    const action = { kind: 'upscale' as const, sourceId: made.id }
    const reserve = vi.spyOn(h!.spend, 'reserve')
    const begin = vi.spyOn(h!.jobs, 'begin')
    const posts = h!.gemini.bodies.length
    // Sent as the phone (the queue's own way in: chat:send can't carry one).
    const fromPhone = await h!.chat.send(
      s.id,
      await h!.chat.actionDraft(base, action, { target: '2K' }),
      'phone'
    )
    await h!.idle(s.id)
    let mine = (await h!.messages(s.id)).find((m) => m.id === fromPhone.id)!
    expect(mine.status).toBe('waiting')
    expect(mine.confirm).toMatchObject({
      reason: 'upscale',
      blocked: true,
      message: UPSCALE_PC_ONLY
    })
    expect(replyTo(await h!.messages(s.id), fromPhone.id)).toBeUndefined()
    await h!.chat.removeQueued(s.id, fromPhone.id)

    // From the PC, queued behind a reply; its image's record changes meanwhile.
    await busy(s.id)
    const queued = await h!.chat.runAction(s.id, base, action, { target: '2K' })
    expect((await h!.messages(s.id)).find((m) => m.id === queued.id)!.status).toBe('queued')
    const now = h!.db.assets.get(made.id)!
    h!.db.assets.put({
      ...now,
      bytes: 25_000_000,
      ...(now.facts ? { facts: { ...now.facts, bytes: 25_000_000 } } : {})
    })
    reserve.mockClear()
    begin.mockClear()
    h!.gemini.release()
    await h!.idle(s.id)
    mine = (await h!.messages(s.id)).find((m) => m.id === queued.id)!
    expect(mine.status).toBe('waiting')
    expect(mine.confirm).toMatchObject({ reason: 'upscale', blocked: true })
    // The queue estimated it as an Upscale (no thinking: P3 14).
    expect(mine.estimate!.lines.find((l) => l.unit === 'image_output_token')?.quantity).toBe(1680)
    expect(mine.estimate!.lines.some((l) => l.unit === 'output_token' && l.quantity > 0)).toBe(
      false
    )
    expect(mine.confirm!.message).toMatch(/This image is 25\.0 MB.*at most 20 MB in one request/)
    expect(replyTo(await h!.messages(s.id), queued.id)).toBeUndefined()
    // Only the pear went; the Upscale held nothing and wrote nothing down.
    expect(h!.gemini.bodies.length).toBe(posts + 1)
    expect(reserve).not.toHaveBeenCalled()
    expect(begin).not.toHaveBeenCalled()
  })

  it('its estimate counts no thinking (P3 14), and a queued one has no words to change (P2 12)', async () => {
    const { s, made, base } = await withImage()
    const action = { kind: 'upscale' as const, sourceId: made.id }
    const est = await h!.chat.estimateAction(s.id, base, action, { target: '2K' })
    expect(est.cost.lines.some((l) => l.unit === 'output_token' && l.quantity > 0)).toBe(false)
    expect(est.cost.lines.find((l) => l.unit === 'image_output_token')?.quantity).toBe(1680)
    // An image Google makes (not an Upscale) still counts its thinking.
    const made2 = estimateImage(
      NB3.model,
      { count: 1, partialImages: 0, extras: { image_size: '2K' } },
      10,
      1
    )!
    expect(made2.find((l) => l.unit === 'output_token')?.quantity).toBe(1000)
    // Queued behind a reply: its text can't be edited.
    await busy(s.id)
    const queued = await h!.chat.runAction(s.id, base, action, { target: '2K' })
    await expect(h!.chat.editQueued(s.id, queued.id, 'sharper')).rejects.toThrow(
      'An Upscale has no words to change.'
    )
    h!.gemini.release()
    await h!.idle(s.id)
  })
})

// ─── Tool results over 40 MP (P2 7) ─────────────────────────────────────

describe('a fresh 8K tool result goes to the chat model as its text line (P2 7)', () => {
  it('the app’s image tool builds it as every chat image is built: marked too large', () => {
    const big = {
      id: 'big',
      name: 'apple',
      path: 'x.png',
      format: 'png',
      mime: 'image/png',
      width: 8192,
      height: 8192,
      createdAt: 1
    } as Asset
    const small = { ...big, id: 'small', width: 1024, height: 1024 } as Asset
    const assets = new Map([big, small].map((a) => [a.id, a]))
    const d = {
      db: { assets: { get: (id: string) => assets.get(id) } },
      loader: {
        bytesOf: async () => ({ bytes: new Uint8Array(3), mime: 'image/png' }),
        mimeOf: (id: string) => assets.get(id)?.mime,
        largeOf: (id: string) => (assets.get(id)?.width ?? 0) > 6000
      }
    } as unknown as ImageToolDeps
    const c = { turn: { chatInfo: { chat: { imageInput: true } } } } as unknown as ToolCallCtx
    const a = { info: { label: 'Nano Banana 3' } } as unknown as ImageArgs
    const out = imageAnswer(d, c, [], a, ['big', 'small'])
    expect(out.images.map((i) => [i.assetId, !!i.tooLarge])).toEqual([
      ['big', true],
      ['small', false]
    ])
  })

  it('OpenAI: a tool result’s image over 40 MP is its line, never an input_image', async () => {
    const big = {
      assetId: 'big',
      handle: 'img_1',
      mime: 'image/png',
      tooLarge: true,
      load: async (): Promise<Uint8Array> => {
        throw new Error('A large image was loaded')
      }
    }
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
    const text = JSON.stringify(await openaiInput(items))
    expect(text).not.toMatch(/input_image/)
    expect(text).toMatch(/too large to send as a picture/)
  })
})

// ─── Open with Windows and Show in folder (P1 5) ────────────────────────

describe('Open with Windows and Show in folder: a library file only (P1 5)', () => {
  let dir: string | undefined
  let lib: string
  let data: string
  let old: string
  beforeEach(async () => {
    dir = await makeTemp('open-file')
    lib = join(dir, 'library')
    data = join(dir, 'data')
    old = join(dir, 'old-library')
    for (const d of [lib, join(lib, '.trash'), join(data, 'uploads'), old, join(dir, 'outside')])
      await mkdir(d, { recursive: true })
    for (const f of [
      join(lib, 'apple.png'),
      join(lib, 'clip.mp4'),
      join(lib, 'drawing.svg'),
      join(lib, 'run.exe'),
      join(lib, '.trash', 'old.png'),
      join(data, 'uploads', 'u.png'),
      join(old, 'kept.png'),
      join(dir, 'outside', 'x.png')
    ])
      await writeFile(f, 'x')
    // A folder in the library that leads outside it (a junction: no admin needed).
    await symlink(join(dir, 'outside'), join(lib, 'linked'), 'junction')
  })
  afterEach(async () => {
    await removeTemp(dir)
    dir = undefined
  })

  const asset = (o: Partial<Asset>): Asset =>
    ({
      id: 'a1',
      name: 'apple',
      format: 'png',
      mime: 'image/png',
      createdAt: 1,
      path: '',
      ...o
    }) as Asset
  const roots = () => ({ dataDir: data, library: lib })

  it('an image or a video in its library folder (now, or the one it was saved to): its real path', async () => {
    expect(await libraryFile(asset({ path: join(lib, 'apple.png') }), roots(), 'open')).toBe(
      await realpath(join(lib, 'apple.png'))
    )
    expect(
      await libraryFile(
        asset({ path: join(lib, 'clip.mp4'), format: 'mp4', media: 'video' }),
        roots(),
        'open'
      )
    ).toBe(await realpath(join(lib, 'clip.mp4')))
    expect(
      await libraryFile(asset({ path: join(old, 'kept.png'), libraryRoot: old }), roots(), 'show')
    ).toBe(await realpath(join(old, 'kept.png')))
    // An SVG: shown in its folder, never opened (a browser would run it).
    const svg = asset({ path: join(lib, 'drawing.svg'), format: 'svg', mime: 'image/svg+xml' })
    expect(await libraryFile(svg, roots(), 'show')).toBe(await realpath(join(lib, 'drawing.svg')))
    await expect(libraryFile(svg, roots(), 'open')).rejects.toThrow(/saved in your library folder/)
  })

  it('never anything else: uploads, layers, waiting files, the Trash, another type, a link out, outside', async () => {
    const refused: Partial<Asset>[] = [
      { path: join(data, 'uploads', 'u.png'), source: 'upload' },
      { path: join(data, 'uploads', 'u.png') },
      { path: join(data, 'uploads', 'u.png'), source: 'mask' },
      { path: join(lib, 'apple.png'), pending: true },
      { path: join(lib, '.trash', 'old.png') },
      { path: join(lib, 'run.exe') },
      { path: join(lib, 'apple.png'), format: 'jpg' },
      { path: join(lib, 'clip.mp4'), media: 'document', format: 'mp4' },
      { path: join(lib, 'linked', 'x.png') },
      { path: join(dir!, 'outside', 'x.png') },
      { path: join(old, 'kept.png') }
    ]
    for (const o of refused)
      for (const action of ['open', 'show'] as const)
        await expect(libraryFile(asset(o), roots(), action), JSON.stringify(o)).rejects.toThrow(
          /saved in your library folder/
        )
  })

  it('both buttons go through it, by id only (the IPC handlers)', async () => {
    const h = await chatHarness('open-file-ipc')
    try {
      await mkdir(h.library, { recursive: true })
      const inLib = join(h.library, 'apple.png')
      await writeFile(inLib, 'x')
      h.db.assets.put(asset({ id: 'lib1', path: inLib }))
      const upload = join(h.dataDir, 'uploads', 'u.png')
      await mkdir(join(h.dataDir, 'uploads'), { recursive: true })
      await writeFile(upload, 'x')
      h.db.assets.put(asset({ id: 'up1', path: upload, source: 'upload' }))
      registerIpc({
        info: () => ({ version: '1.10.0' }),
        fixtures: false,
        dataDir: h.dataDir,
        logsDir: join(h.dataDir, 'logs'),
        libraryDir: () => h.library,
        settings: { value: h.settings, update: () => h.settings },
        secrets: {},
        account: {},
        registry: h.registry,
        chat: h.chat,
        db: h.db,
        uploads: h.uploads,
        trash: {},
        spend: h.spend,
        costs: {},
        window: () => undefined,
        applyTheme: () => undefined
      } as unknown as IpcDeps)
      electron.open.length = 0
      electron.show.length = 0
      await callAsPhone('assets:openFile', ['lib1'])
      await callAsPhone('assets:show', ['lib1'])
      expect(electron.open).toEqual([await realpath(inLib)])
      expect(electron.show).toEqual([await realpath(inLib)])
      await expect(callAsPhone('assets:openFile', ['up1'])).rejects.toThrow(/library folder/)
      await expect(callAsPhone('assets:show', ['up1'])).rejects.toThrow(/library folder/)
      expect(electron.open).toHaveLength(1)
      expect(electron.show).toHaveLength(1)
    } finally {
      await h.close()
    }
  })
})

// ─── Thumbnails never fall back to the full file (P2 9) ─────────────────

describe('a thumbnail address never serves the full file (P2 9)', () => {
  it('an SVG (which has no thumbnail) is its own small file; anything else without one is not found', async () => {
    const dir = await makeTemp('thumb-svg')
    try {
      const files: Record<string, { path: string; mime: string }> = {
        svg: { path: join(dir, 'drawing.svg'), mime: 'image/svg+xml' },
        png: { path: join(dir, 'huge.png'), mime: 'image/png' }
      }
      await writeFile(files.svg.path, '<svg xmlns="http://www.w3.org/2000/svg"/>')
      await writeFile(files.png.path, 'a huge picture')
      handleAssetProtocol(
        async (id) => files[id] ?? null,
        async () => null
      )
      const serve = electron.protocols.get('studio-asset')!
      const svg = await serve(new Request('studio-asset://svg/thumb-512'))
      expect(svg.status).toBe(200)
      expect(svg.headers.get('Content-Type')).toBe('image/svg+xml')
      expect(svg.headers.get('Content-Security-Policy')).toMatch(/sandbox/)
      expect(await svg.text()).toMatch(/^<svg/)
      // A PNG whose thumbnail can't be made: not found, never its full file.
      const png = await serve(new Request('studio-asset://png/thumb-512'))
      expect(png.status).toBe(404)
      expect(await png.text()).not.toMatch(/huge picture/)
      // Its full address still serves it (the viewer, Save…).
      expect((await serve(new Request('studio-asset://png'))).status).toBe(200)
    } finally {
      await removeTemp(dir)
    }
  })
})

describe('labels (P3 13, P2 12)', () => {
  it('8K is “8K (upscaled by Google)” wherever it’s shown, Upscale’s title too', () => {
    expect(sizeLabel('8K')).toBe('8K (upscaled by Google)')
    expect(sizeLabel('4K')).toBe('4K')
    expect(upscaleTitle('8K')).toBe('Upscale to 8K (upscaled by Google), no prompt')
    expect(upscaleTitle(undefined)).toBe('Upscale to 2K, no prompt')
  })
})
