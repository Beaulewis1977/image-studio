// Files attached to discuss (Phase 11): checked from their bytes, copied in
// (the original only read), never served to a window or the phone.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeFile, MAX_PDF_BYTES, MAX_TEXT_FILE_BYTES } from '../src/shared/documents'
import { decodeText, pdfPages, sniffDocument } from '../src/main/edits/documents'
import { UploadError, UploadStore, type AttachedDoc } from '../src/main/edits/uploads'
import { ImageStore } from '../src/main/chat/image-store'
import { Database } from '../src/main/services/db'
import { runQuery } from '../src/main/gallery/query'
import { pdf, utf16be, utf16le, utf8 } from './doc-fixtures'

describe('sniffing documents', () => {
  it('a PDF by its header, pages counted only when plain', () => {
    expect(sniffDocument(pdf(3), 'whatever.bin')).toEqual({
      kind: 'pdf',
      mime: 'application/pdf',
      bytes: pdf(3).byteLength,
      pages: 3
    })
    // "/Type /Pages" (the page tree) isn't a page.
    expect(pdfPages(pdf(1))).toBe(1)
    // Compressed object streams could hold more pages: unknown, nothing decompressed.
    const hidden = sniffDocument(pdf(4, { objStm: true }), 'a.pdf')!
    expect(hidden.kind).toBe('pdf')
    expect(hidden.pages).toBeUndefined()
  })

  it('text by its extension and its bytes', () => {
    expect(sniffDocument(utf8('a,b\n1,2\n'), 'data.csv')).toMatchObject({
      kind: 'text',
      mime: 'text/csv',
      chars: 8
    })
    expect(sniffDocument(utf8('print(1)'), 'C:\\x\\run.PY')).toMatchObject({
      mime: 'text/x-python'
    })
    expect(decodeText(utf16le('héllo'))).toBe('héllo')
    expect(decodeText(utf16be('héllo'))).toBe('héllo')
    expect(decodeText(utf8('\ufeffbom'))).toBe('bom')
  })

  it('not a document: other extensions go to the image checks', () => {
    expect(sniffDocument(utf8('hello'), 'notes.docx')).toBeNull()
    expect(sniffDocument(utf8('hello'), 'image.png')).toBeNull()
    expect(sniffDocument(utf8('hello'), undefined)).toBeNull()
  })

  it('refuses binary, bad text and files over the limits', () => {
    expect(() => sniffDocument(new Uint8Array([0x61, 0xff, 0xfe, 0x62]), 'a.txt')).toThrow(
      UploadError
    )
    expect(() => sniffDocument(utf8('a\u0000b'), 'a.txt')).toThrow(/binary/)
    expect(() =>
      sniffDocument(new Uint8Array(MAX_TEXT_FILE_BYTES + 1).fill(0x61), 'big.txt')
    ).toThrow(/too large/)
    const big = new Uint8Array(MAX_PDF_BYTES + 1)
    big.set(pdf(1))
    expect(() => sniffDocument(big, 'big.pdf')).toThrow(/too large/)
  })

  it('describes a file for its chip', () => {
    expect(describeFile({ kind: 'pdf', bytes: 2048, pages: 1 })).toBe('PDF, 1 page, 2 KB')
    expect(describeFile({ kind: 'pdf', bytes: 3 * 1024 * 1024 })).toBe('PDF, 3.0 MB')
    expect(describeFile({ kind: 'text', bytes: 10 })).toBe('Text, 1 KB')
  })
})

describe('the upload store and the image store', () => {
  let dir: string
  let db: Database
  let store: UploadStore
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'is-docs-'))
    db = new Database(join(dir, 'data'), [join(dir, 'data')])
    await db.load()
    store = new UploadStore({ dataDir: join(dir, 'data'), db })
  })
  afterEach(async () => {
    await db.flush()
    await rm(dir, { recursive: true, force: true })
  })

  it('copies a PDF in (the original only read); the same file twice is one copy', async () => {
    const src = join(dir, 'Report 2026.pdf')
    await writeFile(src, pdf(2))
    const r = (await store.addFromPath(src)) as AttachedDoc
    expect(r.doc).toMatchObject({ kind: 'pdf', pages: 2 })
    expect(r.asset).toMatchObject({
      media: 'document',
      source: 'upload',
      mime: 'application/pdf',
      format: 'pdf',
      originalName: 'Report 2026.pdf',
      name: 'Report 2026'
    })
    expect(basename(r.asset.path)).toBe(`${r.asset.id}.pdf`)
    expect(r.asset.path.startsWith(join(dir, 'data', 'uploads'))).toBe(true)
    expect(Buffer.compare(await readFile(src), Buffer.from(pdf(2)))).toBe(0)
    const again = (await store.add(pdf(2), 'copy.pdf')) as AttachedDoc
    expect(again.asset.id).toBe(r.asset.id)
  })

  it('a text file is saved as .txt, its type and name kept', async () => {
    const r = (await store.add(utf8('fn main() {}'), 'main.rs')) as AttachedDoc
    expect(basename(r.asset.path)).toBe(`${r.asset.id}.txt`)
    expect(r.asset).toMatchObject({ mime: 'text/x-rust', originalName: 'main.rs' })
  })

  it('the gallery shows documents only under Uploaded, never in All', async () => {
    const r = (await store.add(pdf(1), 'a.pdf')) as AttachedDoc
    const q = (filters: Record<string, unknown>): string[] =>
      runQuery(
        {
          assets: db.assets.list(),
          sessions: new Map(),
          projects: new Map(),
          collections: [],
          fileState: () => 'ok'
        },
        { filters }
      ).cards.map((x) => x.id)
    expect(q({})).not.toContain(r.asset.id)
    expect(q({ includeUploads: true })).not.toContain(r.asset.id)
    expect(q({ origins: ['upload'] })).toContain(r.asset.id)
    expect(q({ origins: ['upload'], media: ['document'] })).toEqual([r.asset.id])
  })

  it('a document is never served (fileOf), only read to send it', async () => {
    const r = (await store.add(utf8('<script>alert(1)</script>'), 'page.html')) as AttachedDoc
    const images = new ImageStore({
      dataDir: join(dir, 'data'),
      libraryDir: () => join(dir, 'lib'),
      db
    } as unknown as ConstructorParameters<typeof ImageStore>[0])
    expect(await images.fileOf(r.asset.id)).toBeNull()
    const bytes = await images.documentBytes(r.asset.id)
    expect(Buffer.from(bytes!).toString('utf8')).toBe('<script>alert(1)</script>')
  })
})
