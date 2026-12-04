// The Trash (CLAUDE.md hard rule 1): deleting moves to the Trash (files
// included), restore puts things back without overwriting anything, and
// deleting for good needs a fresh one-time confirmation and only removes
// files the Trash itself moved.

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Database } from '../src/main/services/db'
import { DELETE_TOKEN_MS, TrashService } from '../src/main/services/trash'
import { makeTemp, removeTemp } from './helpers'

let dir: string
let data: string
let library: string
let db: Database
let trash: TrashService
let now: number

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false
  )

beforeEach(async () => {
  dir = await makeTemp('trash')
  data = join(dir, 'data')
  library = join(dir, 'library')
  await mkdir(data, { recursive: true })
  await mkdir(join(library, 'Brand kit'), { recursive: true })
  now = Date.parse('2026-11-17T12:00:00Z')
  db = new Database(data, [data, library])
  await db.load()
  trash = new TrashService({
    path: join(data, 'trash.json'),
    roots: () => [data, library],
    db,
    libraryDir: () => library,
    now: () => now
  })
  await trash.load()
  db.projects.put({ id: 'p1', name: 'Brand kit', order: 0, createdAt: 1, updatedAt: 1 })
  db.sessions.put({
    id: 's1',
    title: 'Fox',
    projectId: 'p1',
    createdAt: 1,
    updatedAt: 1,
    messageCount: 2
  })
  db.sessions.put({
    id: 's2',
    title: 'Logo',
    projectId: 'p1',
    createdAt: 1,
    updatedAt: 1,
    messageCount: 2
  })
  db.sessions.put({
    id: 's3',
    title: 'Loose',
    projectId: null,
    createdAt: 1,
    updatedAt: 1,
    messageCount: 2
  })
  const img = join(library, 'Brand kit', 'fox_1.png')
  await writeFile(img, 'PNGDATA')
  db.assets.put({ id: 'a1', path: img, name: 'Fox', format: 'png', createdAt: 1 })
})

afterEach(async () => {
  await Promise.all([db.flush(), trash.flush()]).catch(() => undefined)
  await removeTemp(dir)
})

describe('moving to the Trash', () => {
  it('an image: the file moves into .trash, nothing is deleted', async () => {
    const item = await trash.trash('image', 'a1')
    expect(db.assets.get('a1')).toBeUndefined()
    expect(await exists(join(library, 'Brand kit', 'fox_1.png'))).toBe(false)
    expect(await readFile(item.files[0].to, 'utf8')).toBe('PNGDATA')
    expect(item.files[0].to).toContain(join(library, '.trash'))
  })

  it('a project takes its chats with it, and they come back together', async () => {
    const item = await trash.trash('project', 'p1')
    expect(item.label).toBe('Project “Brand kit” and 2 chats')
    expect(db.sessions.list().map((s) => s.id)).toEqual(['s3'])
    await trash.restore([item.id])
    expect(db.projects.get('p1')).toBeDefined()
    expect(db.sessions.get('s1')?.projectId).toBe('p1')
    expect(trash.list()).toHaveLength(0)
  })

  it('a chat whose project is gone comes back on its own', async () => {
    const chat = await trash.trash('session', 's1')
    const project = await trash.trash('project', 'p1')
    await trash.restore([chat.id])
    expect(db.sessions.get('s1')?.projectId).toBeNull()
    expect(trash.list().map((i) => i.id)).toEqual([project.id])
  })
})

describe('restoring', () => {
  it('puts the file back where it was', async () => {
    const item = await trash.trash('image', 'a1')
    const r = await trash.restore([item.id])
    expect(r).toEqual({ restored: 1, renamed: [], unavailable: [] })
    expect(await readFile(join(library, 'Brand kit', 'fox_1.png'), 'utf8')).toBe('PNGDATA')
    expect(await readdir(join(library, '.trash'))).toEqual([])
  })

  it('never overwrites: a taken name gets a suffix', async () => {
    const item = await trash.trash('image', 'a1')
    await writeFile(join(library, 'Brand kit', 'fox_1.png'), 'NEWER')
    const r = await trash.restore([item.id])
    expect(r.renamed).toEqual([join(library, 'Brand kit', 'fox_1 (2).png')])
    expect(await readFile(join(library, 'Brand kit', 'fox_1.png'), 'utf8')).toBe('NEWER')
    expect(await readFile(join(library, 'Brand kit', 'fox_1 (2).png'), 'utf8')).toBe('PNGDATA')
    expect(db.assets.get('a1')?.path).toBe(join(library, 'Brand kit', 'fox_1 (2).png'))
  })
})

describe('deleting for good', () => {
  it('needs a fresh one-time token', async () => {
    const item = await trash.trash('image', 'a1')
    await expect(trash.deleteForever('made-up')).rejects.toThrow(/confirmation/)
    const p = await trash.prepareDelete([item.id])
    expect(p).toMatchObject({ items: 1, files: 1, bytes: 7 })
    expect(await exists(item.files[0].to)).toBe(true) // nothing gone yet
    await trash.deleteForever(p.token)
    expect(await exists(item.files[0].to)).toBe(false)
    expect(trash.list()).toHaveLength(0)
    await expect(trash.deleteForever(p.token)).rejects.toThrow(/confirmation/) // single use
  })

  it('a token expires after 2 minutes', async () => {
    await trash.trash('session', 's3')
    const p = await trash.prepareDelete('all')
    now += DELETE_TOKEN_MS + 1
    await expect(trash.deleteForever(p.token)).rejects.toThrow(/expired/)
    expect(trash.list()).toHaveLength(1)
  })

  it('only removes files inside a .trash folder', async () => {
    const item = await trash.trash('image', 'a1')
    // A damaged trash.json pointing at a file outside the Trash.
    const precious = join(library, 'Brand kit', 'precious.png')
    await writeFile(precious, 'KEEP')
    ;(
      trash as unknown as { store: { value: { items: { files: { to: string }[] }[] } } }
    ).store.value.items[0].files[0].to = precious
    const p = await trash.prepareDelete([item.id])
    const r = await trash.deleteForever(p.token)
    // 1.7.2: the file outside the Trash folder stays on disk and is counted;
    // the item (what you chose to delete) goes.
    expect(r).toMatchObject({ deleted: 1, left: 1 })
    expect(await readFile(precious, 'utf8')).toBe('KEEP')
  })

  it('emptying automatically only happens when turned on, for old items', async () => {
    await trash.trash('session', 's3')
    expect(await trash.purgeOlderThan(0)).toMatchObject({ deleted: 0 })
    now += 31 * 86_400_000
    await trash.trash('session', 's1')
    expect(await trash.purgeOlderThan(30)).toMatchObject({ deleted: 1 })
    expect(trash.list().map((i) => i.label)).toEqual(['Chat “Fox”'])
  })
})
