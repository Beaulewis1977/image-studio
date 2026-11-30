// The write guard and a root folder made by another write at the same moment
// (PR #30): a store's first save makes the data folder while an image's first
// save checks its path in it. The folder is made just before each of the
// check's real-path lookups in turn: whatever the moment, a write inside it
// is never refused, and a link made in it can't lead outside it. Temp
// folders only.

import { mkdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTemp, removeTemp } from './helpers'

const fsState = vi.hoisted(() => ({
  /** Run just before the realpath call with this number (1-based); 0: never. */
  makeAt: 0,
  make: async (): Promise<void> => undefined,
  calls: 0
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    realpath: async (p: string) => {
      fsState.calls++
      if (fsState.calls === fsState.makeAt) await fsState.make()
      return real.realpath(p)
    }
  }
})

const { assertRealInside } = await import('../src/main/core/safe-paths')

let dir = ''
afterEach(async () => {
  fsState.makeAt = 0
  await removeTemp(dir)
})

/**
 * The check of `target` with `make` run just before its lookup k, for k = 1,
 * 2, … until a check ends before its lookup k (nothing made). What each gave.
 */
async function everyMoment(
  setup: (k: number) => { target: string; root: string; make: () => Promise<void> }
): Promise<{ k: number; ok: boolean }[]> {
  const out: { k: number; ok: boolean }[] = []
  for (let k = 1; ; k++) {
    const { target, root, make } = setup(k)
    fsState.make = make
    fsState.makeAt = k
    fsState.calls = 0
    const ok = await assertRealInside(target, [root]).then(
      () => true,
      () => false
    )
    if (fsState.calls < k) return out
    out.push({ k, ok })
  }
}

it('a root folder made while a write into it is checked: never refused', async () => {
  dir = await makeTemp('safe-paths-race')
  const seen = await everyMoment((k) => {
    const root = join(dir, `data-${k}`)
    return { target: join(root, 'pending', 'x.png'), root, make: () => mkdir(root).then(() => {}) }
  })
  expect(seen.length).toBeGreaterThan(1)
  expect(seen.filter((s) => !s.ok)).toEqual([])
})

it('a root made meanwhile with a link in it to a folder beside it: always refused', async () => {
  dir = await makeTemp('safe-paths-race')
  // Beside the root, under the same folder (what the folder above the root,
  // standing for a root that isn't there yet, would hold).
  const elsewhere = join(dir, 'elsewhere')
  await mkdir(elsewhere)
  const seen = await everyMoment((k) => {
    const root = join(dir, `data-${k}`)
    return {
      target: join(root, 'sub', 'x.png'),
      root,
      make: async () => {
        await mkdir(root)
        await symlink(elsewhere, join(root, 'sub'), 'junction')
      }
    }
  })
  expect(seen.length).toBeGreaterThan(1)
  expect(seen.filter((s) => s.ok)).toEqual([])
})
