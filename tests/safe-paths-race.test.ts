// The write guard and a root folder made by another write at the same moment
// (flaky-tests PR): a store's first save makes the data folder while an
// image's first save checks its path in it. The folder is made just before
// each of the check's real-path lookups in turn: whatever the moment, a
// write inside it is never refused. Temp folders only.

import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTemp, removeTemp } from './helpers'

const fsState = vi.hoisted(() => ({
  /** Made just before the realpath call with this number (1-based); 0: never. */
  makeAt: 0,
  folder: '',
  calls: 0
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    realpath: async (p: string) => {
      fsState.calls++
      if (fsState.calls === fsState.makeAt) await real.mkdir(fsState.folder)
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

it('a root folder made while a write into it is checked: never refused', async () => {
  dir = await makeTemp('safe-paths-race')
  // One check without the folder being made, to count its lookups.
  fsState.calls = 0
  await assertRealInside(join(dir, 'probe', 'pending', 'x.png'), [join(dir, 'probe')])
  const lookups = fsState.calls
  expect(lookups).toBeGreaterThan(1)
  for (let k = 1; k <= lookups; k++) {
    const root = join(dir, `data-${k}`)
    fsState.folder = root
    fsState.makeAt = k
    fsState.calls = 0
    await expect(
      assertRealInside(join(root, 'pending', 'x.png'), [root]),
      `made before lookup ${k}`
    ).resolves.toBeUndefined()
    expect(fsState.calls).toBeGreaterThanOrEqual(k)
  }
})
