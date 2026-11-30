// Files in a chat (Phase 11): text goes as text, a PDF as each provider's
// documented block (OpenAI input_file, Gemini document), with every later
// message; estimates count pages, and a PDF's bound is the model's input
// limit. Against the fake servers only.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { costOf } from '../src/shared/pricing'
import { boundChat as openaiBound } from '../src/main/providers/openai/prices'
import { openaiPrices } from '../src/main/providers/openai/prices'
import { boundChat as geminiBound, geminiPrices } from '../src/main/providers/gemini/prices'
import { toInput, FILES_LIMIT_BYTES } from '../src/main/providers/openai/responses'
import type { ContextItem } from '../src/main/providers/types'
import type { AttachedDoc } from '../src/main/edits/uploads'
import {
  chatHarness,
  FAKECO_CHAT,
  FAKECO_IMAGE,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  type ChatHarness
} from './chat-harness'
import { pdf, utf8 } from './doc-fixtures'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

type Json = Record<string, unknown>
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const parts = (body: Json): Json[] =>
  ((body.input as Json[]) ?? []).flatMap((m) =>
    Array.isArray(m.content) ? (m.content as Json[]) : []
  )

async function attach(x: ChatHarness, bytes: Uint8Array, name: string): Promise<string> {
  return ((await x.uploads.add(bytes, name)) as AttachedDoc).asset.id
}

describe('files in a chat', () => {
  it('OpenAI: a text file as text, a PDF as input_file with its name', async () => {
    h = await chatHarness('files-openai')
    const s = h.chat.createSession()
    const txt = await attach(h, utf8('alpha,beta\n1,2\n'), 'C:\\Users\\me\\data.csv')
    const doc = await attach(h, pdf(2), 'Report.pdf')
    const m = await h.chat.send(
      s.id,
      h.draft('What is in these?', { mode: 'general', files: [txt, doc] })
    )
    expect(m.files?.map((f) => [f.name, f.kind, f.pages])).toEqual([
      ['data.csv', 'text', undefined],
      ['Report.pdf', 'pdf', 2]
    ])
    expect(reply(await h.idle(s.id)).status).toBe('done')
    const p = parts(posts(h)[0])
    expect(
      p.some(
        (c) => c.type === 'input_text' && /\[File: data\.csv\]\nalpha,beta/.test(String(c.text))
      )
    ).toBe(true)
    const file = p.find((c) => c.type === 'input_file')!
    expect(file.filename).toBe('Report.pdf')
    expect(String(file.file_data)).toBe(
      `data:application/pdf;base64,${Buffer.from(pdf(2)).toString('base64')}`
    )
    // detail left at its default (auto): not sent.
    expect(file.detail).toBeUndefined()
  })

  it('Gemini: a PDF as a document block, text as text, both again with the next message', async () => {
    h = await chatHarness('files-gemini')
    const s = h.chat.createSession()
    const txt = await attach(h, utf8('print("hi")'), 'run.py')
    const doc = await attach(h, pdf(1), 'one.pdf')
    const d = { mode: 'general' as const, chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE }
    await h.chat.send(s.id, h.draft('read these', { ...d, files: [txt, doc] }))
    await h.idle(s.id)
    await h.chat.send(s.id, h.draft('and again?', d))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(h.gemini.bodies).toHaveLength(2)
    for (const b of h.gemini.bodies) {
      const all = parts(b)
      const docs = all.filter((c) => c.type === 'document')
      expect(docs).toEqual([
        {
          type: 'document',
          data: Buffer.from(pdf(1)).toString('base64'),
          mime_type: 'application/pdf'
        }
      ])
      expect(
        all.some(
          (c) => c.type === 'text' && /\[File: run\.py\]\nprint\("hi"\)/.test(String(c.text))
        )
      ).toBe(true)
    }
  })

  it('switching provider mid-chat: the files go to the new provider from the app’s own copy', async () => {
    h = await chatHarness('files-switch')
    const s = h.chat.createSession()
    const doc = await attach(h, pdf(3), 'deck.pdf')
    await h.chat.send(s.id, h.draft('summarize', { mode: 'general', files: [doc] }))
    await h.idle(s.id)
    await h.chat.send(
      s.id,
      h.draft('now you', { mode: 'general', chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE })
    )
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(parts(h.gemini.bodies[0]).filter((c) => c.type === 'document')).toHaveLength(1)
  })

  it('files work in Chat mode too, never in Direct', async () => {
    h = await chatHarness('files-modes')
    const s = h.chat.createSession()
    const txt = await attach(h, utf8('notes'), 'notes.md')
    await h.chat.send(s.id, h.draft('hello', { files: [txt] }))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    await expect(
      h.chat.send(s.id, h.draft('draw', { mode: 'direct', files: [txt] }))
    ).rejects.toThrow(/Chat or General mode/)
    const est = await h.chat.estimate(s.id, h.draft('draw', { mode: 'direct', files: [txt] }))
    expect(est.inputProblem).toMatch(/Chat or General mode/)
  })

  it('a chat model that can’t read PDFs: the estimate says so and nothing is sent', async () => {
    h = await chatHarness('files-nopdf')
    const s = h.chat.createSession()
    const doc = await attach(h, pdf(1), 'a.pdf')
    const d = h.draft('read', {
      mode: 'general',
      chatModel: FAKECO_CHAT,
      imageModel: FAKECO_IMAGE,
      files: [doc]
    })
    expect((await h.chat.estimate(s.id, d)).inputProblem).toMatch(/can’t read PDFs/)
    await expect(h.chat.send(s.id, d)).rejects.toThrow(/can’t read PDFs/)
    expect(h.fakeco.chats).toHaveLength(0)
  })

  it('at most 10 files a message; an unknown id is refused', async () => {
    h = await chatHarness('files-limits')
    const s = h.chat.createSession()
    const ids = await Promise.all(
      Array.from({ length: 11 }, (_, i) => attach(h!, utf8(`file ${i}`), `f${i}.txt`))
    )
    await expect(h.chat.send(s.id, h.draft('x', { mode: 'general', files: ids }))).rejects.toThrow(
      /At most 10 files/
    )
    await expect(
      h.chat.send(s.id, h.draft('x', { mode: 'general', files: ['nope'] }))
    ).rejects.toThrow(/isn’t available/)
  })

  it('estimates: Gemini counts 560 tokens a page; uncounted pages show the bound, "at most"', async () => {
    h = await chatHarness('files-estimate')
    const s = h.chat.createSession()
    const d = { mode: 'general' as const, chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE }
    const plain = await h.chat.estimate(s.id, h.draft('hi', d))
    const two = await attach(h, pdf(2), 'two.pdf')
    const counted = await h.chat.estimate(s.id, h.draft('hi', { ...d, files: [two] }))
    const tokens = (e: typeof plain) =>
      e.cost.lines.filter((l) => l.unit === 'input_token').reduce((n, l) => n + l.quantity, 0)
    expect(tokens(counted) - tokens(plain)).toBe(2 * 560)
    expect(counted.atMost).toBeUndefined()
    const hidden = await attach(h, pdf(2, { objStm: true }), 'hidden.pdf')
    const bound = await h.chat.estimate(s.id, h.draft('hi', { ...d, files: [hidden] }))
    expect(bound.atMost).toBe(true)
    expect(tokens(bound)).toBe(1_048_576)
    expect(bound.cost.unknown).toBeFalsy()
  })

  it('Gemini: files over its 20 MB request limit are refused before anything is sent', async () => {
    h = await chatHarness('files-gemini-big')
    const s = h.chat.createSession()
    const big = (n: number): Uint8Array => {
      const b = new Uint8Array(9 * 1024 * 1024).fill(0x20)
      b.set(pdf(1))
      b[b.length - 1] = n
      return b
    }
    const a = await attach(h, big(1), 'a.pdf')
    const b = await attach(h, big(2), 'b.pdf')
    await h.chat.send(
      s.id,
      h.draft('both', {
        mode: 'general',
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        files: [a, b]
      })
    )
    const r = reply(await h.idle(s.id))
    expect(r.status).toBe('failed')
    expect(r.error?.message).toMatch(/20 MB/)
    expect(r.charged).not.toBe('maybe')
    expect(h.gemini.bodies).toHaveLength(0)
  })
})

describe('bounds and request limits', () => {
  it('a request with a PDF is bounded by the model’s input limit (long-context rate on OpenAI)', () => {
    const o = openaiBound('gpt-6-luna', { bytes: 100, items: 1, images: [], pdfs: 1 })!
    const input = o.find((l) => l.unit === 'input_token' || l.unit === 'cache_write_token')!
    expect(input.quantity).toBe(922_000)
    const priced = costOf(o, { openai: openaiPrices() }, true)
    // Held at GPT-6 Luna's cache-write rate over 272K: $0.25 / 1M (long), not $0.125.
    expect(input.unit).toBe('cache_write_token')
    expect(priced.lines.find((l) => l.unit === input.unit)!.usd).toBeCloseTo(0.2305, 6)
    const g = geminiBound('gemini-3.5-flash-lite', { bytes: 100, items: 1, images: [], pdfs: 2 })!
    expect(g.find((l) => l.unit === 'input_token')!.quantity).toBe(1_048_576)
    expect(costOf(g, { google: geminiPrices() }, true).unknown).toBeFalsy()
    // A model the app has no input limit for can't be bounded with a PDF.
    expect(geminiBound('gemini-unknown', { bytes: 1, items: 1, images: [], pdfs: 1 })).toBeNull()
  })

  it('OpenAI: PDFs over 50 MB in one request are refused before sending', async () => {
    const half = new Uint8Array(FILES_LIMIT_BYTES / 2 + 1)
    const item = (key: string): ContextItem => ({
      key,
      role: 'user',
      text: 'x',
      images: [],
      files: [
        {
          assetId: key,
          name: `${key}.pdf`,
          kind: 'pdf',
          mime: 'application/pdf',
          bytes: half.byteLength,
          load: async () => half
        }
      ]
    })
    await expect(toInput([item('a')])).resolves.toBeTruthy()
    await expect(toInput([item('a'), item('b')])).rejects.toThrow(/50 MB/)
  })
})
