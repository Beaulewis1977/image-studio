// The copy-based move (drives without hard links) only counts a complete copy
// (PR #1 fifth review). A write can take fewer bytes than asked; the rest is
// written again, and the source is removed only once the copy has every byte.
// Here the file system is wrapped so that hard links fail (as on FAT/exFAT or
// another drive) and each write takes at most `io.maxWrite` bytes.

import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Database } from '../src/main/services/db'
import { copyMove, JOURNAL_FILE, TrashService, writeFully } from '../src/main/services/trash'
import { makeTemp, removeTemp } from './helpers'

const io = vi.hoisted(() => ({ noLinks: false, maxWrite: Infinity }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  // A handle whose writes are short: at most io.maxWrite bytes each.
  const shortWrites = (h: FileHandle): FileHandle =>
    new Proxy(h, {
      get(t, p) {
        if (p === 'write')
          return (buf: Buffer, off: number, len: number, pos: number | null) =>
            t.write(buf, off, Math.min(len, io.maxWrite), pos)
        const v = Reflect.get(t, p, t) as unknown
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
      }
    })
  return {
    ...real,
    link: async (...a: Parameters<typeof real.link>) => {
      if (io.noLinks)
        throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
      return real.link(...a)
    },
    open: async (...a: Parameters<typeof real.open>) => {
      const h = await real.open(...a)
      return Number.isFinite(io.maxWrite) ? shortWrites(h) : h
    }
  }
})

let dir: string
let data: string
let library: string
let img: string
let bytes: Buffer

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false
  )

async function open(): Promise<{ db: Database; trash: TrashService }> {
  const db = new Database(data, [data, library])
  await db.load()
  const trash = new TrashService({
    path: join(data, 'trash.json'),
    roots: () => [data, library],
    db,
    libraryDir: () => library
  })
  await trash.load()
  return { db, trash }
}

beforeEach(async () => {
  io.noLinks = false
  io.maxWrite = Infinity
  dir = await makeTemp('trash-copy')
  data = join(dir, 'data')
  library = join(dir, 'library')
  await mkdir(data, { recursive: true })
  await mkdir(join(library, 'Brand kit'), { recursive: true })
  img = join(library, 'Brand kit', 'fox_1.png')
  // Bigger than one copy chunk (1 MiB), so short writes happen in several chunks.
  bytes = randomBytes(2.5 * 1024 * 1024)
  await writeFile(img, bytes)
  const db = new Database(data, [data, library])
  await db.load()
  db.assets.put({ id: 'a1', path: img, name: 'Fox', format: 'png', createdAt: 1 })
  await db.flush()
})

afterEach(async () => {
  io.noLinks = false
  io.maxWrite = Infinity
  await removeTemp(dir)
})

describe('short writes', () => {
  it('writeFully writes the unwritten rest again until every byte is out', async () => {
    const out = Buffer.alloc(10)
    const calls: [number, number, number][] = []
    const handle = {
      write: async (buf: Buffer, off: number, len: number, pos: number) => {
        calls.push([off, len, pos])
        const n = Math.min(len, 3)
        buf.copy(out, pos, off, off + n)
        return { bytesWritten: n, buffer: buf }
      }
    } as unknown as Pick<FileHandle, 'write'>
    await writeFully(handle, Buffer.from('0123456789'), 10, 0)
    expect(out.toString()).toBe('0123456789')
    expect(calls).toEqual([
      [0, 10, 0],
      [3, 7, 3],
      [6, 4, 6],
      [9, 1, 9]
    ])
  })

  it('a copy whose writes are short is complete before the source is removed', async () => {
    io.maxWrite = 64 * 1024
    const dest = join(library, 'Brand kit', 'copy.png')
    await copyMove(img, dest)
    expect(await exists(img)).toBe(false)
    expect((await readFile(dest)).equals(bytes)).toBe(true)
  })

  it('moving to the Trash and back on a drive without hard links keeps every byte', async () => {
    io.noLinks = true
    io.maxWrite = 64 * 1024
    const { db, trash } = await open()
    const item = await trash.trash('image', 'a1')
    expect(await exists(img)).toBe(false)
    expect((await readFile(item.files[0].to)).equals(bytes)).toBe(true)
    expect(await trash.restore([item.id])).toMatchObject({ restored: 1 })
    expect((await readFile(img)).equals(bytes)).toBe(true)
    expect(db.assets.get('a1')?.path).toBe(img)
  })

  it('a write that takes nothing (a full disk) fails the move; the original stays, the partial copy goes', async () => {
    io.noLinks = true
    io.maxWrite = 0
    const { db, trash } = await open()
    await expect(trash.trash('image', 'a1')).rejects.toThrow(/no more data/)
    io.maxWrite = Infinity
    expect((await readFile(img)).equals(bytes)).toBe(true)
    expect(db.assets.get('a1')?.path).toBe(img)
    expect(trash.list()).toHaveLength(0)
    expect(await exists(join(data, JOURNAL_FILE))).toBe(false)
    // The partial copy the app made was removed by the rollback.
    const trashDir = join(library, '.trash')
    const left = (await exists(trashDir))
      ? (await readdir(trashDir, { recursive: true, withFileTypes: true })).filter((e) =>
          e.isFile()
        )
      : []
    expect(left).toEqual([])
  })
})
