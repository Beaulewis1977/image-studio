// writeNewFile on a drive without hard links (FAT/exFAT, some network shares):
// the name is claimed with an exclusive create and the bytes are written into
// that file through its own handle. Nothing is ever renamed over the name or
// deleted by name, so another program's file there can't be replaced or
// removed; a failed write leaves the claimed file empty (and says so).

import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTemp, removeTemp } from './helpers'

const fsState = vi.hoisted(() => ({
  /** Writes into a file with this name fail (EIO). */
  failWritesTo: '',
  renamed: [] as string[][],
  unlinked: [] as string[]
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    // No hard links on this "drive".
    link: async () => {
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
    },
    rename: async (from: string, to: string) => {
      fsState.renamed.push([from, to])
      return real.rename(from, to)
    },
    unlink: async (p: string) => {
      fsState.unlinked.push(p)
      return real.unlink(p)
    },
    open: async (p: string, flags?: string) => {
      const fh = await real.open(p, flags)
      if (!fsState.failWritesTo || !p.endsWith(fsState.failWritesTo)) return fh
      return new Proxy(fh, {
        get(t, k) {
          if (k === 'write')
            return async () => {
              throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })
            }
          const v = Reflect.get(t, k) as unknown
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
        }
      })
    }
  }
})

const { writeNewFile } = await import('../src/main/core/file-moves')

let dir: string | undefined
afterEach(async () => {
  fsState.failWritesTo = ''
  fsState.renamed = []
  fsState.unlinked = []
  await removeTemp(dir)
  dir = undefined
})

describe('writeNewFile without hard links', () => {
  it('writes the whole file under its name, with no part file left, never renaming over or deleting the name', async () => {
    dir = await makeTemp('wnf-nolink')
    const path = join(dir, 'export.png')
    await writeNewFile(path, Buffer.from('whole file'))
    expect(await readFile(path, 'utf8')).toBe('whole file')
    expect(await readdir(dir)).toEqual(['export.png'])
    expect(fsState.renamed.filter(([, to]) => to === path)).toEqual([])
    expect(fsState.unlinked).not.toContain(path)
  })

  it('never replaces a file that’s already there (EEXIST, untouched)', async () => {
    dir = await makeTemp('wnf-exists')
    const path = join(dir, 'export.png')
    await writeFile(path, 'someone else’s')
    await expect(writeNewFile(path, Buffer.from('mine'))).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(path, 'utf8')).toBe('someone else’s')
    expect(await readdir(dir)).toEqual(['export.png'])
    expect(fsState.unlinked).not.toContain(path)
  })

  it('a failed write empties its own file through its handle (never deleted by name) and says so', async () => {
    dir = await makeTemp('wnf-fail')
    const path = join(dir, 'export.png')
    fsState.failWritesTo = 'export.png'
    await expect(writeNewFile(path, Buffer.from('whole file'))).rejects.toThrow(
      /an empty export\.png was left/
    )
    expect((await stat(path)).size).toBe(0)
    expect(fsState.unlinked).not.toContain(path)
    expect(fsState.renamed.filter(([, to]) => to === path)).toEqual([])
    // Its part file is gone.
    expect(await readdir(dir)).toEqual(['export.png'])
  })
})
