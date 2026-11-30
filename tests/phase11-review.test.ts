// Review of PR #31 (Codex on c3321af): each test fails without its fix.
// Fake servers and temp folders only: no real API is called.

import { mkdir, open, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { readPickedFile } from '../src/main/core/picked-file'
import {
  UploadError,
  USE_ATTACH_FILE,
  type Attached,
  type AttachedDoc
} from '../src/main/edits/uploads'
import { tooManyFiles } from '../src/shared/documents'
import { photo } from './edit-fixtures'
import { fitRequest, toInput, bodyBytes } from '../src/main/providers/gemini/interactions'
import { requestSize } from '../src/main/chat/service'
import type { ContextItem } from '../src/main/providers/types'
import { chatHarness, GEMINI_CHAT, GEMINI_IMAGE, type ChatHarness } from './chat-harness'
import { pdf, utf8 } from './doc-fixtures'
import { makeTemp, removeTemp } from './helpers'

let h: ChatHarness | undefined
let dir: string | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
  await removeTemp(dir)
  dir = undefined
})

type Json = Record<string, unknown>
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const attach = async (x: ChatHarness, bytes: Uint8Array, name: string): Promise<string> =>
  ((await x.uploads.add(bytes, name)) as AttachedDoc).asset.id
const GEMINI = { mode: 'general' as const, chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE }

describe('P1-1: the pickers read a file by its real place', () => {
  it('a junction into the data folder is refused (one shared helper)', async () => {
    h = await chatHarness('p11-junction')
    dir = await makeTemp('p11-junction-src')
    await mkdir(h.dataDir, { recursive: true })
    await writeFile(join(h.dataDir, 'secrets.json'), '{"k":"v"}')
    const link = join(dir, 'looks-fine')
    await symlink(h.dataDir, link, 'junction')
    await expect(h.uploads.addFromPath(join(link, 'secrets.json'))).rejects.toThrow(
      /can’t be attached/
    )
    await expect(
      readPickedFile(join(link, 'secrets.json'), {
        dataDir: h.dataDir,
        fail: (m) => new Error(m),
        refused: 'refused',
        maxBytes: () => 1e6,
        tooLarge: () => 'too large'
      })
    ).rejects.toThrow('refused')
    expect(h.db.assets.list().some((a) => a.media === 'document')).toBe(false)
  })
})

describe('P1-2: a stored file is checked before it goes again', () => {
  it('changed in the uploads (same size, other bytes): refused, nothing sent', async () => {
    h = await chatHarness('p11-changed')
    const s = h.chat.createSession()
    const id = await attach(h, utf8('secret plan v1'), 'plan.txt')
    await h.chat.send(s.id, h.draft('read it', { ...GEMINI, files: [id] }))
    await h.idle(s.id)
    expect(h.gemini.bodies).toHaveLength(1)
    await writeFile(h.db.assets.get(id)!.path, 'secret plan v2')
    await h.chat.send(s.id, h.draft('again', GEMINI))
    const r = reply(await h.idle(s.id))
    expect(r.status).toBe('failed')
    expect(r.error?.message).toMatch(/isn’t the file you attached/)
    expect(h.gemini.bodies).toHaveLength(1)
  })
})

describe('P1-3: queued files and later steps are counted', () => {
  it('a queued message’s files are in its send-time estimate (it asks over the limit)', async () => {
    h = await chatHarness('p11-queued', { spending: { askAboveUsd: 0.1 } })
    const s = h.chat.createSession()
    const id = await attach(h, utf8('a'.repeat(1000 * 1000)), 'big.txt')
    await h.chat.send(s.id, h.draft('summarize', { mode: 'general', files: [id] }))
    await expect.poll(async () => (await h!.messages(s.id))[0]?.status).toBe('waiting')
    expect((await h.messages(s.id))[0].confirm?.reason).toBe('over-limit')
    expect(posts(h)).toHaveLength(0)
  })

  it('a later step’s estimate counts text files’ characters', () => {
    const size = requestSize({
      model: 'm',
      instructions: '',
      tools: [],
      resumable: false,
      context: [
        {
          key: 'u1',
          role: 'user',
          text: 'hi',
          images: [],
          files: [
            {
              assetId: 'f',
              name: 'a.txt',
              kind: 'text',
              mime: 'text/plain',
              bytes: 5000,
              chars: 5000,
              load: async () => new Uint8Array()
            }
          ]
        }
      ]
    })
    expect(size.chars).toBeGreaterThanOrEqual(5002)
  })
})

describe('P1-4: "at most" includes the most the reply can cost', () => {
  it('with a PDF: the model’s output limit (or the request’s max_output_tokens)', async () => {
    h = await chatHarness('p11-atmost')
    const s = h.chat.createSession()
    const id = await attach(h, pdf(2), 'x.pdf')
    const e = await h.chat.estimate(s.id, h.draft('hi', { ...GEMINI, files: [id] }))
    expect(e.atMost).toBe(true)
    const out = e.cost.lines.find((l) => l.unit === 'output_token')!
    expect(out.quantity).toBe(65_536)
    const lines = (
      h.chat as unknown as {
        chatLines: (
          r: unknown,
          c: number,
          i: number,
          f: unknown,
          m?: number
        ) => { lines: { unit: string; quantity: number }[] }
      }
    ).chatLines(GEMINI_CHAT, 0, 0, { chars: 0, pdfs: 1 }, 1234)
    expect(lines.lines.find((l) => l.unit === 'output_token')!.quantity).toBe(1234)
  })
})

describe('P2-1: limits before reading', () => {
  it('the PC picker refuses a file over its type’s limit from its size, before reading it', async () => {
    h = await chatHarness('p11-size')
    dir = await makeTemp('p11-size-src')
    const big = join(dir, 'notes.txt')
    const fh = await open(big, 'w')
    await fh.truncate(30 * 1024 * 1024)
    await fh.close()
    // Refused by its size (the shared message), not after reading 30 MB
    // ("The text file is too large", from the bytes).
    const err = await h.uploads.addFromPath(big).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(UploadError)
    expect((err as Error).message).toMatch(/^The file is too large \(31 MB; at most 1 MB\)/)
  })
})

describe('a chat with a file is never chained (review 2, item 3)', () => {
  it('the next OpenAI request is whole (no previous_response_id), the file sent again', async () => {
    h = await chatHarness('p11-nochain')
    const s = h.chat.createSession()
    const id = await attach(h, utf8('hello there'), 'a.txt')
    await h.chat.send(s.id, h.draft('read', { mode: 'general', files: [id] }))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    await h.chat.send(s.id, h.draft('again', { mode: 'general' }))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    const second = posts(h)[1]
    expect(second.previous_response_id).toBeUndefined()
    expect(JSON.stringify(second.input)).toMatch(/\[File: a\.txt\]\\nhello there/)
  })

  it('in the Trash: the next OpenAI request isn’t chained, and is refused before sending', async () => {
    h = await chatHarness('p11-chain')
    const s = h.chat.createSession()
    const id = await attach(h, utf8('hello'), 'a.txt')
    await h.chat.send(s.id, h.draft('read', { mode: 'general', files: [id] }))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    h.db.assets.remove(id)
    await h.chat.send(s.id, h.draft('again', { mode: 'general' }))
    const r = reply(await h.idle(s.id))
    expect(r.status).toBe('failed')
    expect(r.error?.message).toMatch(/isn’t available any more/)
    expect(posts(h)).toHaveLength(1)
  })
})

describe('P2-3: Gemini drops whole older images until the real body fits', () => {
  it('a 10 MB PDF and an older 4.65 MB image: the image goes as a line, the PDF goes', async () => {
    const pdfBytes = new Uint8Array(10 * 1024 * 1024).fill(0x20)
    pdfBytes.set(pdf(1))
    const items: ContextItem[] = [
      {
        key: 'u1',
        role: 'user',
        text: 'look',
        images: [
          {
            assetId: 'i1',
            handle: 'img_1',
            mime: 'image/png',
            load: async () => new Uint8Array(4_650_000).fill(7)
          }
        ]
      },
      { key: 'a1', role: 'assistant', text: 'ok', images: [], toolCalls: [] },
      {
        key: 'u2',
        role: 'user',
        text: 'and this',
        images: [],
        files: [
          {
            assetId: 'f',
            name: 'big.pdf',
            kind: 'pdf',
            mime: 'application/pdf',
            bytes: pdfBytes.byteLength,
            load: async () => pdfBytes
          }
        ]
      }
    ]
    let builds = 0
    const body = await fitRequest((drops) => {
      builds++
      return toInput(items, {}, Number.MAX_SAFE_INTEGER, drops).then((input) => ({ input }))
    })
    expect(builds).toBe(1)
    expect(bodyBytes(body)).toBeLessThanOrEqual(20_000_000)
    const sent = JSON.stringify(body)
    expect(sent).not.toMatch(/"type":"image"/)
    expect(sent).toMatch(/\[Image img_1/)
    expect((sent.match(/"type":"document"/g) ?? []).length).toBe(1)
  })
})

describe('review 2: documents only through the picker on the PC', () => {
  it('pasted or dropped bytes that are a document are refused on the PC (the phone still takes them)', async () => {
    h = await chatHarness('p11-bytes')
    await expect(h.uploads.add(pdf(1), 'a.pdf', false)).rejects.toThrow(USE_ATTACH_FILE)
    await expect(h.uploads.add(utf8('x'), 'a.txt', false)).rejects.toThrow(USE_ATTACH_FILE)
    expect(h.db.assets.list().some((a) => a.media === 'document')).toBe(false)
    // Images still go; the phone's route (documents allowed) still takes a file.
    expect(((await h.uploads.add(photo(4, 4), 'p.png', false)) as Attached).facts.width).toBe(4)
    expect(((await h.uploads.add(pdf(1), 'a.pdf')) as AttachedDoc).doc.kind).toBe('pdf')
  })
})

describe('review 2: the 10-file limit counts files already attached', () => {
  it('a selection bigger than the room left is refused (nothing read)', () => {
    expect(tooManyFiles(3, 8)).toBeNull()
    expect(tooManyFiles(8, 8)).toBeNull()
    expect(tooManyFiles(9, 8)).toMatch(/room for 8 more files/)
    expect(tooManyFiles(1, 0)).toMatch(/already has 10 files/)
  })
})

describe('review 2: a damaged copy is never reused on attach', () => {
  it('a document whose stored copy changed: a new copy, new id; the old file untouched', async () => {
    h = await chatHarness('p11-dedupe')
    const first = (await h.uploads.add(pdf(1), 'a.pdf')) as AttachedDoc
    await writeFile(first.asset.path, 'damaged')
    const again = (await h.uploads.add(pdf(1), 'a.pdf')) as AttachedDoc
    expect(again.asset.id).not.toBe(first.asset.id)
    expect(again.asset.path).not.toBe(first.asset.path)
    expect(await readFile(first.asset.path, 'utf8')).toBe('damaged')
    expect(Buffer.compare(await readFile(again.asset.path), Buffer.from(pdf(1)))).toBe(0)
  })

  it('an image whose stored copy changed: the same', async () => {
    h = await chatHarness('p11-dedupe-img')
    const bytes = photo(6, 6)
    const first = (await h.uploads.add(bytes, 'p.png')) as Attached
    await writeFile(first.asset.path, 'damaged')
    const again = (await h.uploads.add(bytes, 'p.png')) as Attached
    expect(again.asset.id).not.toBe(first.asset.id)
    expect(await readFile(first.asset.path, 'utf8')).toBe('damaged')
  })
})
