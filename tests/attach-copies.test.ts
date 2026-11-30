// Documents you attach (Phase 11, review 3 of PR #31): every attach is a
// fresh copy with a new id; nothing in the uploads folder is read or
// compared to make it. Every read through node:fs/promises is recorded here.

import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const reads: string[] = []
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  const note = (p: unknown): void => {
    reads.push(String(p))
  }
  return {
    ...fs,
    readFile: ((p: unknown, ...rest: unknown[]) => {
      note(p)
      return (fs.readFile as (...a: unknown[]) => unknown)(p, ...rest)
    }) as typeof fs.readFile,
    // Opened to read (writing the new copy opens a file too: not counted).
    open: ((p: unknown, ...rest: unknown[]) => {
      if (rest[0] === undefined || rest[0] === 'r') note(p)
      return (fs.open as (...a: unknown[]) => unknown)(p, ...rest)
    }) as typeof fs.open
  }
})

const { UploadStore } = await import('../src/main/edits/uploads')
const { Database } = await import('../src/main/services/db')
const { makeTemp, removeTemp } = await import('./helpers')
const { pdf } = await import('./doc-fixtures')
type AttachedDoc = import('../src/main/edits/uploads').AttachedDoc

describe('attaching the same document twice', () => {
  let dir: string
  beforeEach(async () => {
    dir = await makeTemp('attach-copies')
  })
  afterEach(async () => {
    await removeTemp(dir)
  })

  it('makes two copies with new ids, and reads nothing from the uploads folder', async () => {
    const data = join(dir, 'data')
    const db = new Database(data, [data])
    await db.load()
    const store = new UploadStore({ dataDir: data, db })
    const first = (await store.add(pdf(2), 'a.pdf')) as AttachedDoc
    reads.length = 0
    const second = (await store.add(pdf(2), 'a.pdf')) as AttachedDoc
    expect(second.asset.id).not.toBe(first.asset.id)
    expect(second.asset.path).not.toBe(first.asset.path)
    const uploads = join(data, 'uploads').toLowerCase()
    const inUploads = reads.filter((p) => p.toLowerCase().startsWith(uploads))
    expect(inUploads).toEqual([])
    await db.flush()
  })
})
