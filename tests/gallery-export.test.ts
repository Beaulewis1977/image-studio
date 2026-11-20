// Export (Phase 4) and the app's metadata: copies only (the originals' bytes
// and times unchanged), never over a file (a taken name gets a suffix, for
// the sidecar too), location removed by default (and kept only when asked),
// the sidecar and the PNG text exactly what the preview showed, only the
// chosen fields, JPEG/WebP with "In the PNG" getting a sidecar, and the
// auto-save writing PNG text when that's the setting.

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Asset } from '../src/shared/entities'
import type { ExportOptions } from '../src/shared/gallery'
import { DEFAULT_EXPORT_FIELDS, EXPORT_FIELDS } from '../src/shared/gallery'
import { Database } from '../src/main/services/db'
import { previewExport, runExport } from '../src/main/gallery/export'
import { buildMeta, readPngText, withPngText } from '../src/main/gallery/metadata'
import { inspectImage } from '../src/main/edits/inspect'
import { pngChunks } from '../src/main/edits/png'
import { ImageStore } from '../src/main/chat/image-store'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { photo } from './edit-fixtures'
import { makeTemp, removeTemp } from './helpers'

let dir: string
let data: string
let library: string
let out: string
let db: Database

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')
const deps = () => ({
  db,
  fileOf: async (id: string) => {
    const a = db.assets.get(id)
    return a ? { path: a.path, mime: 'image/png' } : null
  }
})
const opts = (o: Partial<ExportOptions> = {}): ExportOptions => ({
  metadata: 'sidecar',
  fields: [...DEFAULT_EXPORT_FIELDS],
  removeLocation: true,
  ...o
})

async function add(
  id: string,
  file: string,
  bytes: Buffer,
  over: Partial<Asset> = {}
): Promise<Asset> {
  const path = join(library, file)
  await writeFile(path, bytes)
  const a: Asset = {
    id,
    path,
    name: id,
    format: file.split('.').pop()!,
    prompt: 'a red fox',
    revisedPrompt: 'a red fox in snow, soft light',
    imageRef: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
    options: { size: '1024x1024', quality: 'low' },
    cost: { lines: [], usd: 0.01, unknown: false },
    costUsd: 0.01,
    tags: ['fox'],
    rating: 4,
    sessionId: 's1',
    createdAt: Date.UTC(2026, 10, 19, 12),
    ...over
  }
  db.assets.put(a)
  return a
}

beforeEach(async () => {
  dir = await makeTemp('export')
  data = join(dir, 'data')
  library = join(dir, 'library')
  out = join(dir, 'out')
  for (const d of [data, library, out]) await mkdir(d, { recursive: true })
  db = new Database(data, [data, library])
  await db.load()
  db.sessions.put({
    id: 's1',
    title: 'Secret plans',
    projectId: 'p1',
    createdAt: 1,
    updatedAt: 1,
    messageCount: 1
  })
  db.projects.put({ id: 'p1', name: 'Client X', order: 0, createdAt: 1, updatedAt: 1 })
})
afterEach(async () => {
  await db.flush().catch(() => undefined)
  await removeTemp(dir)
})

describe('export', () => {
  it('copies only: the original is untouched; a taken name gets a suffix (its sidecar too)', async () => {
    const bytes = photo(16, 16)
    const a = await add('a', 'fox.png', bytes)
    const before = await stat(a.path)
    await writeFile(join(out, 'fox.png'), 'ALREADY HERE')
    await writeFile(join(out, 'fox (2).json'), 'ALSO HERE')
    const r = await runExport(deps(), ['a'], opts(), out)
    expect(r).toMatchObject({ written: 1, skipped: [] })
    expect((await readdir(out)).sort()).toEqual([
      'fox (2).json',
      'fox (3).json',
      'fox (3).png',
      'fox.png'
    ])
    expect(await readFile(join(out, 'fox.png'), 'utf8')).toBe('ALREADY HERE')
    expect(await readFile(join(out, 'fox (2).json'), 'utf8')).toBe('ALSO HERE')
    expect(sha(await readFile(a.path))).toBe(sha(bytes))
    expect((await stat(a.path)).mtimeMs).toBe(before.mtimeMs)
  })
  it('the sidecar is exactly the preview, with only the chosen fields', async () => {
    await add('a', 'fox.png', photo(16, 16))
    const p = await previewExport(deps(), ['a'], opts())
    expect(p).toMatchObject({ count: 1, missing: 0, more: 0 })
    const item = p.items[0]
    expect(item.metadataAs).toBe('sidecar')
    await runExport(deps(), ['a'], opts(), out)
    expect(await readFile(join(out, 'fox.json'), 'utf8')).toBe(item.metadata)
    const meta = JSON.parse(item.metadata!)
    expect(Object.keys(meta).sort()).toEqual(
      ['app', 'createdAt', 'model', 'options', 'prompt', 'provider', 'revisedPrompt'].sort()
    )
    // Off by default: cost, chat and project names, tags and rating.
    expect(item.metadata).not.toMatch(/Secret plans|Client X|costUsd|rating|"fox"\]/)
    const all = buildMeta(db.assets.get('a')!, EXPORT_FIELDS, {
      chat: 'Secret plans',
      project: 'Client X',
      collections: ['Picks']
    })
    expect(all).toMatchObject({
      costUsd: 0.01,
      chat: 'Secret plans',
      project: 'Client X',
      tags: ['fox'],
      rating: 4,
      collections: ['Picks']
    })
  })
  it('location is removed by default, kept only when asked; the preview says which', async () => {
    const gps = photo(16, 16, { gps: true })
    expect(inspectImage(gps).location).toBe(true)
    await add('a', 'trip.png', gps)
    const p = await previewExport(deps(), ['a'], opts())
    expect(p.items[0].locationRemoved.join()).toMatch(/GPS/)
    await runExport(deps(), ['a'], opts(), out)
    expect(inspectImage(await readFile(join(out, 'trip.png'))).location).toBe(false)
    const kept = join(dir, 'kept')
    await runExport(deps(), ['a'], opts({ removeLocation: false }), kept)
    expect(inspectImage(await readFile(join(kept, 'trip.png'))).location).toBe(true)
  })
  it('“In the PNG”: valid PNG text that reads back as the preview; no sidecar', async () => {
    await add('a', 'fox.png', photo(16, 16))
    const p = await previewExport(deps(), ['a'], opts({ metadata: 'png-text' }))
    expect(p.items[0].metadataAs).toBe('png-text')
    await runExport(deps(), ['a'], opts({ metadata: 'png-text' }), out)
    expect(await readdir(out)).toEqual(['fox.png'])
    const written = await readFile(join(out, 'fox.png'))
    // pngChunks checks the structure; every CRC is recomputed by pngChunk.
    expect(pngChunks(written).at(-1)!.type).toBe('IEND')
    expect(JSON.stringify(readPngText(written))).toBe(p.items[0].metadata)
    // Writing it twice keeps one text chunk.
    const again = withPngText(written, { app: 'Image Studio', prompt: 'x' })
    expect(pngChunks(again).filter((c) => c.type === 'iTXt')).toHaveLength(1)
  })
  it('“In the PNG” for a JPEG: a sidecar instead, and the preview says so', async () => {
    await add('j', 'photo.jpg', photo(8, 8), { format: 'jpg' })
    // (The bytes are a PNG named .jpg here; what counts is the file's real type.)
    const p = await previewExport(deps(), ['j'], opts({ metadata: 'png-text' }))
    expect(p.items[0].metadataAs).toBe('png-text')
    const realJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9])
    await add('k', 'real.jpg', realJpeg, { format: 'jpg' })
    const q = await previewExport(deps(), ['k'], opts({ metadata: 'png-text' }))
    expect(q.items[0].metadataAs).toBe('sidecar')
    await runExport(deps(), ['k'], opts({ metadata: 'png-text' }), out)
    expect((await readdir(out)).sort()).toEqual(['real.jpg', 'real.json'])
  })
  it('a missing file is skipped and named; the rest are written', async () => {
    await add('a', 'fox.png', photo(8, 8))
    db.assets.put({ ...(await add('b', 'owl.png', photo(8, 8))), path: join(library, 'gone.png') })
    const r = await runExport(
      {
        db,
        fileOf: async (id) =>
          id === 'b' ? null : { path: db.assets.get(id)!.path, mime: 'image/png' }
      },
      ['a', 'b'],
      opts({ metadata: 'none' }),
      out
    )
    expect(r).toMatchObject({ written: 1, skipped: ['b'] })
    expect(await readdir(out)).toEqual(['fox.png'])
  })
})

describe('metadata saved with new images', () => {
  it('“In the PNG”: the saved file carries the text, and no sidecar is written', async () => {
    const store = new ImageStore({
      dataDir: data,
      libraryDir: () => library,
      library: () => ({ ...DEFAULT_SETTINGS.library, metadata: 'png-text' }),
      db
    })
    const a = await store.save({
      bytes: photo(8, 8),
      mime: 'image/png',
      sessionId: 's1',
      messageId: 'm1',
      sessionTitle: 'Fox',
      n: 1,
      prompt: 'a red fox',
      imageRef: { provider: 'openai', model: 'gpt-image-2.5' }
    })
    const bytes = await readFile(a.path)
    expect(readPngText(bytes)).toMatchObject({
      app: 'Image Studio',
      prompt: 'a red fox',
      model: 'gpt-image-2.5'
    })
    expect(a.sha256).toBe(sha(bytes))
    expect((await readdir(join(a.path, '..'))).filter((n) => n.endsWith('.json'))).toEqual([])
  })
})
