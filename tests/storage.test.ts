// Data storage: atomic writes that never leave the app's folders (links
// followed), a damaged file kept aside rather than deleted, collection files
// with a schema version, and file names that never overwrite.

import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { JsonStore, writeFileAtomic } from '../src/main/core/json-store'
import { assertInside, isInside, UnsafeWriteError } from '../src/main/core/safe-paths'
import { Database, migrate, SCHEMA_VERSION } from '../src/main/services/db'
import { renderPattern, safeSegment, uniqueName } from '../src/shared/naming'
import { makeTemp, removeTemp } from './helpers'

let dir: string
let outside: string
beforeEach(async () => {
  dir = await makeTemp('store')
  outside = await makeTemp('outside')
})
afterEach(async () => {
  await removeTemp(dir)
  await removeTemp(outside)
})

describe('safe paths', () => {
  it('only inside the roots, never a root itself', () => {
    expect(isInside(join(dir, 'a', 'b'), dir)).toBe(true)
    expect(isInside(`${dir}-evil`, dir)).toBe(false)
    expect(() => assertInside(dir, [dir])).toThrow(UnsafeWriteError)
    expect(() => assertInside(join(dir, '..', 'x'), [dir])).toThrow(UnsafeWriteError)
  })
})

describe('writeFileAtomic', () => {
  it('writes and replaces atomically, leaving no temp files', async () => {
    const f = join(dir, 'sub', 'a.json')
    await writeFileAtomic(f, '1', [dir])
    await writeFileAtomic(f, '2', [dir])
    expect(await readFile(f, 'utf8')).toBe('2')
    expect(await readdir(join(dir, 'sub'))).toEqual(['a.json'])
  })
  it('refuses to write outside the app’s folders', async () => {
    await expect(writeFileAtomic(join(outside, 'x.json'), '1', [dir])).rejects.toThrow(
      UnsafeWriteError
    )
  })
  it('refuses a junction that leads outside', async () => {
    const link = join(dir, 'link')
    try {
      await symlink(outside, link, 'junction')
    } catch {
      return // no permission to make links here: nothing to test
    }
    await expect(writeFileAtomic(join(link, 'x.json'), '1', [dir])).rejects.toThrow(
      UnsafeWriteError
    )
    expect(await readdir(outside)).toEqual([])
  })
})

describe('JsonStore', () => {
  it('saves after a change and reads back', async () => {
    const f = join(dir, 's.json')
    const a = new JsonStore(f, [dir], () => ({ n: 0 }))
    a.update((d) => {
      d.n = 5
    })
    await a.flush()
    const b = new JsonStore(f, [dir], () => ({ n: 0 }))
    expect((await b.load()).n).toBe(5)
  })
  it('keeps a damaged file aside and starts from defaults', async () => {
    const f = join(dir, 's.json')
    await writeFile(f, '{ not json')
    const s = new JsonStore(f, [dir], () => ({ n: 1 }))
    expect((await s.load()).n).toBe(1)
    const names = await readdir(dir)
    expect(names.some((n) => n.startsWith('s.json.corrupt-'))).toBe(true)
  })
})

describe('collections', () => {
  it('migrate keeps valid records and refuses newer data', () => {
    const isItem = (x: unknown): x is { id: string } =>
      !!x && typeof (x as { id?: unknown }).id === 'string'
    expect(migrate({ schemaVersion: 1, items: [{ id: 'a' }, { nope: 1 }] }, isItem).items).toEqual([
      { id: 'a' }
    ])
    expect(migrate(null, isItem)).toEqual({ schemaVersion: SCHEMA_VERSION, items: [] })
    expect(() => migrate({ schemaVersion: 99, items: [] }, isItem)).toThrow(/newer version/)
  })
  it('stores projects, sessions and assets in their own files', async () => {
    const db = new Database(dir, [dir])
    await db.load()
    db.projects.put({ id: 'p', name: 'P', order: 0, createdAt: 1, updatedAt: 1 })
    db.sessions.put({
      id: 's',
      title: 'S',
      projectId: 'p',
      createdAt: 1,
      updatedAt: 2,
      messageCount: 0
    })
    await db.flush()
    const again = new Database(dir, [dir])
    await again.load()
    expect(again.projects.get('p')?.name).toBe('P')
    expect(again.sessions.list()).toHaveLength(1)
    expect(JSON.parse(await readFile(join(dir, 'db', 'sessions.json'), 'utf8')).schemaVersion).toBe(
      1
    )
  })
})

describe('file naming', () => {
  it('makes names Windows accepts', () => {
    expect(safeSegment('a<b>:c?*')).toBe('a b c')
    expect(safeSegment('CON')).toBe('_CON')
    expect(safeSegment('nul.png')).toBe('_nul.png')
    expect(safeSegment('ends with dots...')).toBe('ends with dots')
    expect(safeSegment('   ')).toBe('untitled')
    expect(safeSegment('x'.repeat(100)).length).toBe(60)
  })
  it('fills the pattern, with folders', () => {
    const d = new Date(2026, 10, 17, 9, 5, 7)
    expect(
      renderPattern('{project}/{date}_{title}_{n}', {
        project: 'Brand kit',
        title: 'fox/cat',
        n: 2,
        date: d
      })
    ).toBe('Brand kit/2026-11-17_fox cat_2')
    expect(renderPattern('{session}-{time}', { date: d })).toBe('Untitled chat-090507')
    expect(renderPattern('../../{n}', { n: 1 })).toBe('1')
  })
  it('never overwrites: a taken name gets a suffix (case-insensitive)', () => {
    const taken = new Set(['fox.png', 'fox (2).png'])
    expect(uniqueName('fox', 'png', (n) => taken.has(n.toLowerCase()))).toBe('fox (3).png')
    expect(uniqueName('Fox', '.png', (n) => taken.has(n.toLowerCase()))).toBe('Fox (3).png')
    expect(uniqueName('new', 'png', () => false)).toBe('new.png')
  })
})

describe('mkdir helper sanity', () => {
  it('temp folders are the test’s own', async () => {
    await mkdir(join(dir, 'x'))
    expect(await readdir(dir)).toContain('x')
  })
})
