// The big fake library for measuring (`--fixture-images=N`): the flag, a
// spread like a real library (uploads, edits, missing files), and never a
// file written over.

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fixtureImageCount, perfLibrary } from '../src/main/fixtures/perf'
import { makeTemp, removeTemp } from './helpers'

let dir: string
beforeEach(async () => {
  dir = await makeTemp('perf-fixtures')
})
afterEach(async () => {
  await removeTemp(dir)
})

describe('--fixture-images', () => {
  it('reads the flag or the variable; nothing, nonsense or too many are capped', () => {
    expect(fixtureImageCount(['x', '--fixture-images=5000'], {})).toBe(5000)
    expect(fixtureImageCount([], { STUDIO_FIXTURE_IMAGES: '200' })).toBe(200)
    expect(fixtureImageCount([], {})).toBe(0)
    expect(fixtureImageCount(['--fixture-images=abc'], {})).toBe(0)
    expect(fixtureImageCount(['--fixture-images=999999'], {})).toBe(50_000)
  })
  it('makes files and varied records; a file already there is never written over', async () => {
    const data = join(dir, 'data')
    const lib = join(dir, 'library')
    await mkdir(join(lib, 'Brand kit'), { recursive: true })
    const projects = [{ id: 'p1', name: 'Brand kit' }]
    const small = { distinct: 6, scale: 1 / 32 }
    const first = await perfLibrary(data, lib, projects, 200, Date.UTC(2026, 10, 19), small)
    expect(first.assets).toHaveLength(200)
    expect(first.assets.filter((a) => a.source === 'upload')).toHaveLength(4)
    expect(first.assets.some((a) => a.lineage?.kind === 'edit')).toBe(true)
    const missing = first.assets.filter((a) => !existsSync(a.path))
    expect(missing).toHaveLength(2)
    const one = first.assets.find((a) => a.source !== 'upload' && existsSync(a.path))!
    await writeFile(one.path, 'MINE')
    await perfLibrary(data, lib, projects, 200, Date.UTC(2026, 10, 19), small)
    expect(await readFile(one.path, 'utf8')).toBe('MINE')
    expect((await readdir(join(data, 'perf-sources'))).length).toBe(6)
  })
})
