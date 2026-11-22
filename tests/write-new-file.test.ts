// writeNewFile on a drive without hard links (FAT/exFAT, some network shares):
// the name is claimed with an empty file of the app's own, then the complete
// file is renamed over that claim. Never over someone else's file, never a
// partial file under the name, and a failed write leaves nothing behind.

import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTemp, removeTemp } from './helpers'

const fsState = vi.hoisted(() => ({ renameFails: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    // No hard links on this "drive".
    link: async () => {
      throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' })
    },
    rename: async (from: string, to: string) => {
      if (fsState.renameFails > 0) {
        fsState.renameFails--
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
      }
      return real.rename(from, to)
    }
  }
})

const { writeNewFile } = await import('../src/main/core/file-moves')

let dir: string | undefined
afterEach(async () => {
  fsState.renameFails = 0
  await removeTemp(dir)
  dir = undefined
})

describe('writeNewFile without hard links', () => {
  it('writes the whole file under its name, with no part file left', async () => {
    dir = await makeTemp('wnf-nolink')
    const path = join(dir, 'export.png')
    await writeNewFile(path, Buffer.from('whole file'))
    expect(await readFile(path, 'utf8')).toBe('whole file')
    expect(await readdir(dir)).toEqual(['export.png'])
  })

  it('never replaces a file that’s already there (EEXIST, untouched)', async () => {
    dir = await makeTemp('wnf-exists')
    const path = join(dir, 'export.png')
    await writeFile(path, 'someone else’s')
    await expect(writeNewFile(path, Buffer.from('mine'))).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(path, 'utf8')).toBe('someone else’s')
    expect(await readdir(dir)).toEqual(['export.png'])
  })

  it('a failed final step removes its own empty claim (nothing partial or empty left)', async () => {
    dir = await makeTemp('wnf-fail')
    const path = join(dir, 'export.png')
    fsState.renameFails = 1
    await expect(writeNewFile(path, Buffer.from('whole file'))).rejects.toMatchObject({
      code: 'EIO'
    })
    expect(await readdir(dir)).toEqual([])
  })
})
