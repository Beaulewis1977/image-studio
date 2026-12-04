// 1.7.2 (Codex round 4): a file that passes the delete check but can't be
// deleted (Windows lets another app read it but not delete it) stays on disk
// and is counted in "files left on disk", in every cleanup after Empty Trash:
// the app's copies, a deleted chat's history and an image's thumbnails.
// Temp folders and the fake servers only.

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTemp, removeTemp } from './helpers'

// A file open in another app: reading works, deleting is refused.
const busy = vi.hoisted(() => ({ paths: new Set<string>() }))
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>()
  return {
    ...real,
    unlink: async (p: Parameters<typeof real.unlink>[0]) => {
      if (busy.paths.has(String(p).toLowerCase())) {
        const err = new Error(`EBUSY: resource busy or locked, unlink '${String(p)}'`)
        ;(err as NodeJS.ErrnoException).code = 'EBUSY'
        throw err
      }
      return real.unlink(p)
    }
  }
})

const { removeAppCopies } = await import('../src/main/gallery/files')
const { ThumbnailService } = await import('../src/main/gallery/thumbs')
const { messagesPath } = await import('../src/main/chat/session-log')
const { chatHarness } = await import('./chat-harness')

let dir: string
beforeEach(async () => {
  dir = await makeTemp('left-count')
  busy.paths.clear()
})
afterEach(async () => {
  busy.paths.clear()
  await removeTemp(dir)
})

const sha = (s: string): string => createHash('sha256').update(s).digest('hex')

describe('a file that can’t be deleted is counted as left', () => {
  it('an app copy (upload)', async () => {
    const data = join(dir, 'data')
    await mkdir(join(data, 'uploads'), { recursive: true })
    const held = join(data, 'uploads', 'held.png')
    const free = join(data, 'uploads', 'free.png')
    for (const p of [held, free]) await writeFile(p, 'upload')
    busy.paths.add(held.toLowerCase())
    const r = await removeAppCopies(
      data,
      [held, free].map((path) => ({ path, sha256: sha('upload') })),
      new Set<string>()
    )
    expect(r).toEqual({ removed: 1, left: 1 })
    expect(await readFile(held, 'utf8')).toBe('upload')
  })

  it('an image’s thumbnails', async () => {
    const data = join(dir, 'data')
    await mkdir(join(data, 'thumbs', 'ab'), { recursive: true })
    const held = join(data, 'thumbs', 'ab', 'abc-256-x.webp')
    const free = join(data, 'thumbs', 'ab', 'abc-512-x.webp')
    for (const p of [held, free]) await writeFile(p, 'thumb')
    busy.paths.add(held.toLowerCase())
    const thumbs = new ThumbnailService({
      dataDir: data,
      fileOf: async () => null,
      asset: () => undefined,
      assets: () => [],
      render: async () => new Uint8Array(),
      readFile: async () => new Uint8Array(),
      onFileState: () => undefined
    })
    expect(await thumbs.forget('abc')).toBe(1)
    expect(await readFile(held, 'utf8')).toBe('thumb')
  })

  it('a deleted chat’s history', async () => {
    const h = await chatHarness('left-count-chat')
    try {
      const s = h.chat.createSession()
      const file = messagesPath(h.dataDir, s.id)
      await mkdir(join(file, '..'), { recursive: true })
      await writeFile(file, '{}\n')
      busy.paths.add(file.toLowerCase())
      expect(await h.chat.forgetSession(s.id)).toBe(1)
      expect(await readFile(file, 'utf8')).toBe('{}\n')
      // Once it can go, it goes and counts nothing.
      busy.paths.clear()
      expect(await h.chat.forgetSession(s.id)).toBe(0)
    } finally {
      await h.close()
    }
  })
})
