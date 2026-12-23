// 1.12.1, item 3: a copy the app makes when you attach something, and its
// record, are saved together or not at all. Real files in a temp folder, the
// fake ffmpeg ($0). Your own file is never touched.

import { readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Asset } from '../src/shared/entities'
import { COPY_NOT_SAVED } from '../src/main/edits/save-copy'
import { encodePng } from '../src/main/fixtures/png'
import { photo } from './edit-fixtures'
import { convertHarness, type ConvertHarness } from './convert-harness'
import { makeTemp, removeTemp } from './helpers'

let c: ConvertHarness
let mine: string
beforeEach(async () => {
  c = await convertHarness('fix1121-copies')
  mine = await makeTemp('fix1121-mine')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await c.h.close()
  await removeTemp(mine)
})

const PNG = encodePng(20, 10, () => [10, 200, 30, 255])
const TEXT = new TextEncoder().encode('a small note')
const MASK = encodePng(32, 24, (x) => [0, 0, 0, x < 16 ? 0 : 255])
const MP3 = Buffer.concat([Buffer.from('ID3\x04\0\0\0\0\0\0', 'latin1'), Buffer.alloc(200, 1)])

const files = async (): Promise<string[]> =>
  (
    await Promise.all(
      ['uploads', 'layers'].map((d) => readdir(join(c.h.dataDir, d)).catch(() => []))
    )
  ).flat()
const copies = (): Asset[] =>
  c.h.db.assets.list().filter((a) => ['upload', 'mask', 'markup'].includes(a.source ?? ''))
/** The records as they are on disk. */
const onDisk = async (): Promise<string[]> =>
  (
    JSON.parse(await readFile(join(c.h.dataDir, 'db', 'assets.json'), 'utf8')) as {
      items: Asset[]
    }
  ).items.map((a) => a.id)
/** The next save of the records fails, as a locked file or a full disk would. */
const failOnce = (meanwhile: () => Promise<void> = async () => undefined): void => {
  vi.spyOn(c.h.db.assets, 'flush').mockImplementationOnce(async () => {
    await meanwhile()
    throw new Error('EPERM: operation not permitted, rename C:\\Users\\me\\assets.json')
  })
}

const KINDS: [string, () => Promise<Asset>][] = [
  ['an image', async () => (await c.h.uploads.add(PNG, 'mine.png')).asset],
  ['a file to discuss', async () => (await c.h.uploads.add(TEXT, 'note.txt')).asset],
  ['a mask', () => c.h.uploads.saveLayer('mask', c.still1.id, MASK)],
  [
    'an audio file',
    async () => {
      const p = join(mine, 'song.mp3')
      await writeFile(p, MP3)
      const a = await c.convert.addAudio(p)
      expect(await readFile(p)).toEqual(MP3)
      return a
    }
  ]
]

describe('the record can’t be saved', () => {
  for (const [what, attach] of KINDS)
    it(`${what}: nothing is left behind, and the next try is one copy with its record`, async () => {
      failOnce()
      await expect(attach()).rejects.toThrow(COPY_NOT_SAVED)
      expect(await files()).toEqual([])
      expect(copies()).toEqual([])
      const a = await attach()
      expect(await files()).toHaveLength(1)
      expect(copies().map((x) => x.id)).toEqual([a.id])
      expect(await onDisk()).toContain(a.id)
    })

  it('a copy that isn’t what the app wrote any more is never removed: it keeps its record', async () => {
    const path = async (): Promise<string> =>
      join(c.h.dataDir, 'uploads', (await readdir(join(c.h.dataDir, 'uploads')))[0])
    failOnce(async () => writeFile(await path(), 'something else'))
    await expect(c.h.uploads.add(PNG, 'mine.png')).rejects.toThrow(COPY_NOT_SAVED)
    expect(await readFile(await path(), 'utf8')).toBe('something else')
    expect(copies()).toHaveLength(1)
    await c.h.db.assets.flush()
    expect(await onDisk()).toContain(copies()[0].id)
  })

  it('a copy whose record is still only in memory is attached again only once it’s saved', async () => {
    const first = (await c.h.uploads.add(PNG, 'mine.png')).asset
    failOnce()
    await expect(c.h.uploads.add(PNG, 'mine.png')).rejects.toThrow()
    // It was there before: never taken away by an attach that failed.
    expect(await files()).toHaveLength(1)
    expect((await c.h.uploads.add(PNG, 'mine.png')).asset.id).toBe(first.id)
  })
})

describe('a copy the app made before (without location, a PNG copy, a smaller one)', () => {
  const original = async (): Promise<string> =>
    (await c.h.uploads.add(photo(20, 10, { gps: true }), 'gps.png')).asset.id
  const DERIVED: [string, (id: string) => Promise<Asset>][] = [
    ['without location', async (id) => (await c.h.uploads.withoutLocation(id))!.asset],
    ['a PNG copy', async (id) => (await c.h.uploads.addCopy(id, PNG, ['png'])).asset],
    [
      'a smaller copy',
      async (id) =>
        (
          await c.h.uploads.addCopy(
            id,
            encodePng(10, 5, () => [1, 2, 3, 255]),
            ['smaller']
          )
        ).asset
    ]
  ]
  for (const [what, make] of DERIVED) {
    it(`${what}: used again while its file is there, made again once it’s gone`, async () => {
      const id = await original()
      const first = await make(id)
      expect((await make(id)).id).toBe(first.id)
      await unlink(first.path)
      const again = await make(id)
      expect(again.id).not.toBe(first.id)
      expect((await readFile(again.path)).length).toBeGreaterThan(0)
      expect(await onDisk()).toContain(again.id)
      // The older record (its file gone) never comes back before it.
      expect((await make(id)).id).toBe(again.id)
    })

    it(`${what}: used again only once its record is saved`, async () => {
      const id = await original()
      const first = await make(id)
      failOnce()
      await expect(make(id)).rejects.toThrow(COPY_NOT_SAVED)
      expect(await readFile(first.path)).toBeTruthy()
      expect((await make(id)).id).toBe(first.id)
    })
  }
})

describe('the same file attached again after its copy went missing (Codex round 2)', () => {
  for (const [what, attach] of KINDS.filter(([w]) => w === 'an image' || w === 'an audio file'))
    it(`${what}: replaced once, and that copy is used from then on`, async () => {
      const first = await attach()
      expect((await attach()).id).toBe(first.id)
      await unlink(first.path)
      const second = await attach()
      expect(second.id).not.toBe(first.id)
      // The older record, its file gone, never hides the copy that's there.
      expect((await attach()).id).toBe(second.id)
      expect((await attach()).id).toBe(second.id)
      expect(await files()).toHaveLength(1)
      expect(copies()).toHaveLength(2)
    })
})

describe('the same file attached twice at once', () => {
  it('is one copy', async () => {
    const [a, b] = await Promise.all([c.h.uploads.add(PNG, 'a.png'), c.h.uploads.add(PNG, 'b.png')])
    expect(b.asset.id).toBe(a.asset.id)
    expect(await files()).toHaveLength(1)
  })

  it('the first one’s record can’t be saved: the second gets a copy of its own, never the one taken back', async () => {
    failOnce()
    const [a, b] = await Promise.allSettled([
      c.h.uploads.add(PNG, 'a.png'),
      c.h.uploads.add(PNG, 'b.png')
    ])
    expect(a.status).toBe('rejected')
    expect(b.status).toBe('fulfilled')
    expect(await files()).toHaveLength(1)
    expect(copies()).toHaveLength(1)
    expect(await readFile(copies()[0].path)).toEqual(Buffer.from(PNG))
  })
})
