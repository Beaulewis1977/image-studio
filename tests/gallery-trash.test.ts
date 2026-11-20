// The gallery and the Trash (Phase 4): many images in one Trash item (files
// moved, same names kept apart), uploads moved as records only (the app's own
// copy stays put until the Trash is emptied), restoring one image from inside
// a bulk item (the rest stay), an interrupted bulk move put back, images in an
// earlier library folder going to that folder's Trash, and collections
// (record only). Emptying still needs the confirmation token.

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Database } from '../src/main/services/db'
import { TrashService, type TrashOptions } from '../src/main/services/trash'
import { makeTemp, removeTemp } from './helpers'

let dir: string
let data: string
let library: string
let db: Database
let trash: TrashService
let opts: Partial<TrashOptions>

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false
  )

function make(): TrashService {
  return new TrashService({
    path: join(data, 'trash.json'),
    roots: () => [data, library],
    db,
    libraryDir: () => library,
    ...opts
  })
}

async function img(id: string, rel: string, root = library): Promise<string> {
  const p = join(root, rel)
  await mkdir(join(p, '..'), { recursive: true })
  await writeFile(p, `bytes of ${id}`)
  db.assets.put({ id, path: p, name: id, format: 'png', libraryRoot: root, createdAt: 1 })
  return p
}

beforeEach(async () => {
  dir = await makeTemp('gtrash')
  data = join(dir, 'data')
  library = join(dir, 'library')
  await mkdir(data, { recursive: true })
  await mkdir(library, { recursive: true })
  db = new Database(data, [data, library])
  await db.load()
  opts = {}
  trash = make()
  await trash.load()
})
afterEach(async () => {
  await Promise.all([db.flush(), trash.flush()]).catch(() => undefined)
  await removeTemp(dir)
})

describe('images to the Trash in bulk', () => {
  it('one item; files move into .trash (same names kept apart); records go', async () => {
    const a = await img('a', 'one\\fox.png')
    const b = await img('b', 'two\\fox.png')
    const c = await img('c', 'owl.png')
    const [item, ...more] = await trash.trashImages(['a', 'b', 'c'])
    expect(more).toEqual([])
    expect(item.label).toBe('3 images')
    expect(item.entries.map((e) => e.record.id)).toEqual(['a', 'b', 'c'])
    for (const p of [a, b, c]) expect(await exists(p)).toBe(false)
    expect((await readdir(join(library, '.trash', item.id))).sort()).toEqual([
      'fox (2).png',
      'fox.png',
      'owl.png'
    ])
    expect(db.assets.list()).toEqual([])
  })
  it('an upload: the record goes, the app’s own copy stays where it is', async () => {
    await mkdir(join(data, 'uploads'), { recursive: true })
    const up = join(data, 'uploads', 'u.png')
    await writeFile(up, 'upload')
    db.assets.put({
      id: 'u',
      path: up,
      name: 'Holiday',
      format: 'png',
      source: 'upload',
      createdAt: 1
    })
    const [item] = await trash.trashImages(['u'])
    expect(item.files).toEqual([])
    expect(await readFile(up, 'utf8')).toBe('upload')
    expect(db.assets.get('u')).toBeUndefined()
    await trash.restore([item.id])
    expect(db.assets.get('u')!.path).toBe(up)
  })
  it('an image in an earlier library folder goes to that folder’s Trash (one item per library)', async () => {
    const old = join(dir, 'old-library')
    const a = await img('a', 'fox.png')
    const b = await img('b', 'owl.png', old)
    const items = await trash.trashImages(['a', 'b'])
    expect(items).toHaveLength(2)
    expect(await exists(a)).toBe(false)
    expect(await exists(b)).toBe(false)
    const oldItem = items.find((i) => i.entries[0].record.id === 'b')!
    expect(await readdir(join(old, '.trash', oldItem.id))).toEqual(['owl.png'])
    await trash.restore(items.map((i) => i.id))
    expect(await readFile(b, 'utf8')).toBe('bytes of b')
  })
  it('an interrupted bulk move is put back: every file where it was', async () => {
    const a = await img('a', 'fox.png')
    const b = await img('b', 'owl.png')
    opts = {
      beforeCommit: () => {
        throw new Error('crash before the records were saved')
      }
    }
    trash = make()
    await trash.load()
    await expect(trash.trashImages(['a', 'b'])).rejects.toThrow(/crash/)
    expect(await readFile(a, 'utf8')).toBe('bytes of a')
    expect(await readFile(b, 'utf8')).toBe('bytes of b')
    expect(trash.list()).toEqual([])
    expect(db.assets.get('a')).toBeDefined()
  })
})

describe('restoring one image from a bulk item', () => {
  it('that image comes back; the rest stay in the item (its label follows)', async () => {
    const a = await img('a', 'fox.png')
    const b = await img('b', 'owl.png')
    const c = await img('c', 'cat.png')
    const [item] = await trash.trashImages(['a', 'b', 'c'])
    const r = await trash.restore([item.id], ['b'])
    expect(r.restored).toBe(1)
    expect(await readFile(b, 'utf8')).toBe('bytes of b')
    expect(db.assets.get('b')!.path).toBe(b)
    expect(await exists(a)).toBe(false)
    const left = trash.list()
    expect(left).toHaveLength(1)
    expect(left[0].id).toBe(item.id)
    expect(left[0].label).toBe('2 images')
    expect(left[0].entries.map((e) => e.record.id)).toEqual(['a', 'c'])
    expect(left[0].files.map((f) => f.from)).toEqual([a, c])
    // The rest come back later, together.
    await trash.restore([item.id])
    expect(trash.list()).toEqual([])
    expect(await readFile(c, 'utf8')).toBe('bytes of c')
  })
  it('an interrupted single restore puts the whole item back as it was', async () => {
    await img('a', 'fox.png')
    const b = await img('b', 'owl.png')
    const [item] = await trash.trashImages(['a', 'b'])
    opts = {
      beforeCommit: (op) => {
        if (op === 'restore') throw new Error('crash')
      }
    }
    trash = make()
    await trash.load()
    await expect(trash.restore([item.id], ['b'])).rejects.toThrow(/crash/)
    expect(await exists(b)).toBe(false)
    expect(trash.list()[0].entries).toHaveLength(2)
    expect(db.assets.get('b')).toBeUndefined()
  })
  it('emptying the rest still needs the token, and removes only its files', async () => {
    await img('a', 'fox.png')
    const b = await img('b', 'owl.png')
    const [item] = await trash.trashImages(['a', 'b'])
    await trash.restore([item.id], ['b'])
    const preview = await trash.prepareDelete([item.id])
    expect(preview).toMatchObject({ items: 1, files: 1 })
    await trash.deleteForever(preview.token)
    expect(await readFile(b, 'utf8')).toBe('bytes of b')
    expect(trash.list()).toEqual([])
  })
})

describe('collections in the Trash', () => {
  it('the record only: its images keep it, and it comes back', async () => {
    db.collections.put({ id: 'c1', name: 'Picks', order: 1, createdAt: 1, updatedAt: 1 })
    await img('a', 'fox.png')
    db.assets.put({ ...db.assets.get('a')!, collectionIds: ['c1'] })
    const item = await trash.trash('collection', 'c1')
    expect(item).toMatchObject({ label: 'Collection “Picks”', files: [] })
    expect(db.collections.get('c1')).toBeUndefined()
    expect(db.assets.get('a')!.collectionIds).toEqual(['c1'])
    await trash.restore([item.id])
    expect(db.collections.get('c1')!.name).toBe('Picks')
  })
  it('an interrupted move of a collection puts it back', async () => {
    db.collections.put({ id: 'c1', name: 'Picks', order: 1, createdAt: 1, updatedAt: 1 })
    opts = {
      beforeCommit: () => {
        throw new Error('crash')
      }
    }
    trash = make()
    await trash.load()
    await expect(trash.trash('collection', 'c1')).rejects.toThrow(/crash/)
    expect(db.collections.get('c1')!.name).toBe('Picks')
  })
})

describe('review fixes: shared files and sidecars', () => {
  it('a file another image still uses stays put; only the record goes', async () => {
    const p = await img('a', 'fox.png')
    db.assets.put({ id: 'b', path: p, name: 'b', format: 'png', createdAt: 1 })
    const [item] = await trash.trashImages(['a'])
    expect(item.files).toEqual([])
    expect(await readFile(p, 'utf8')).toBe('bytes of a')
    expect(db.assets.get('b')!.path).toBe(p)
    await trash.restore([item.id])
    expect(db.assets.get('a')!.path).toBe(p)
  })
  it('two records of one file in one move: the file moves once and comes back once', async () => {
    const p = await img('a', 'fox.png')
    db.assets.put({ id: 'b', path: p, name: 'b', format: 'png', createdAt: 1 })
    const [item] = await trash.trashImages(['a', 'b'])
    expect(item.files).toHaveLength(1)
    expect(await exists(p)).toBe(false)
    await trash.restore([item.id])
    expect(await readFile(p, 'utf8')).toBe('bytes of a')
    expect([db.assets.get('a')!.path, db.assets.get('b')!.path]).toEqual([p, p])
  })
  it('a file in another Trash item’s record is never moved by a later one', async () => {
    const p = await img('a', 'fox.png')
    db.assets.put({ id: 'b', path: p, name: 'b', format: 'png', createdAt: 1 })
    const [first] = await trash.trashImages(['a'])
    const [second] = await trash.trashImages(['b'])
    expect(second.files).toEqual([])
    expect(await readFile(p, 'utf8')).toBe('bytes of a')
    await trash.restore([first.id, second.id])
    expect(db.assets.get('a')!.path).toBe(p)
  })
  it('the app’s sidecar goes to the Trash with its image, and comes back under its name', async () => {
    const p = await img('a', 'fox.png')
    const sc = join(library, 'fox.json')
    await writeFile(sc, JSON.stringify({ app: 'Image Studio', prompt: 'fox' }))
    await writeFile(join(library, 'notes.json'), '{"mine": true}')
    const [item] = await trash.trashImages(['a'])
    expect(item.files.map((f) => f.from)).toEqual([p, sc])
    expect(await exists(sc)).toBe(false)
    expect(await exists(join(library, 'notes.json'))).toBe(true)
    // Someone took the image's name meanwhile: both come back as "fox (2)".
    await writeFile(p, 'NEW FILE')
    const r = await trash.restore([item.id])
    expect(r.renamed).toEqual([join(library, 'fox (2).png')])
    expect(await readFile(join(library, 'fox (2).json'), 'utf8')).toMatch(/Image Studio/)
    expect(await readFile(p, 'utf8')).toBe('NEW FILE')
    expect(await exists(sc)).toBe(false)
  })
  it('emptying the Trash removes the sidecar too; restoring one image brings its own', async () => {
    await img('a', 'fox.png')
    const b = await img('b', 'owl.png')
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio' }))
    await writeFile(join(library, 'owl.json'), JSON.stringify({ app: 'Image Studio' }))
    const [item] = await trash.trashImages(['a', 'b'])
    await trash.restore([item.id], ['b'])
    expect(await readFile(b, 'utf8')).toBe('bytes of b')
    expect(await exists(join(library, 'owl.json'))).toBe(true)
    expect(await exists(join(library, 'fox.json'))).toBe(false)
    const preview = await trash.prepareDelete([item.id])
    expect(preview.files).toBe(2)
    await trash.deleteForever(preview.token)
    expect(await readdir(join(library, '.trash'))).toEqual([])
  })
})

describe('review fixes, round 2', () => {
  const shaOf = (s: string): string => createHash('sha256').update(s).digest('hex')

  it('a partial restore keeps the rest linked to the restored shared file (never to another file)', async () => {
    const p = await img('a', 'fox.png')
    db.assets.put({ id: 'b', path: p, name: 'b', format: 'png', createdAt: 1 })
    const [item] = await trash.trashImages(['a', 'b'])
    await writeFile(p, 'SOMEONE ELSE')
    await trash.restore([item.id], ['a'])
    const back = join(library, 'fox (2).png')
    expect(db.assets.get('a')!.path).toBe(back)
    await trash.restore([item.id])
    expect(db.assets.get('b')!.path).toBe(back)
    expect(await readFile(p, 'utf8')).toBe('SOMEONE ELSE')
  })
  it('an image and its sidecar come back under one name free for both', async () => {
    const p = await img('a', 'fox.png')
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio' }))
    const [item] = await trash.trashImages(['a'])
    await writeFile(join(library, 'fox.json'), 'NOT THE IMAGE’S')
    await trash.restore([item.id])
    expect(db.assets.get('a')!.path).toBe(join(library, 'fox (2).png'))
    expect(await readFile(join(library, 'fox (2).json'), 'utf8')).toMatch(/Image Studio/)
    expect(await readFile(join(library, 'fox.json'), 'utf8')).toBe('NOT THE IMAGE’S')
    expect(await exists(p)).toBe(false)
  })
  it('a shared file trashed in two steps goes when its last record is deleted for good', async () => {
    const p = await img('a', 'fox.png')
    const sha = shaOf('bytes of a')
    db.assets.put({ ...db.assets.get('a')!, sha256: sha })
    db.assets.put({ id: 'b', path: p, name: 'b', format: 'png', sha256: sha, createdAt: 1 })
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio' }))
    const [first] = await trash.trashImages(['a'])
    const [second] = await trash.trashImages(['b'])
    expect([first.files, second.files]).toEqual([[], []])
    // Deleting one: the other still uses it.
    const one = await trash.prepareDelete([first.id])
    expect(one.files).toBe(0)
    await trash.deleteForever(one.token)
    expect(await exists(p)).toBe(true)
    const last = await trash.prepareDelete([second.id])
    expect(last.files).toBe(2)
    await trash.deleteForever(last.token)
    expect(await exists(p)).toBe(false)
    expect(await exists(join(library, 'fox.json'))).toBe(false)
  })
  it('…but a file whose bytes no longer match the image is never deleted', async () => {
    const p = await img('a', 'fox.png')
    db.assets.put({ ...db.assets.get('a')!, sha256: shaOf('bytes of a') })
    db.assets.put({ id: 'b', path: p, name: 'b', format: 'png', createdAt: 1 })
    await trash.trashImages(['a'])
    await trash.trashImages(['b'])
    await writeFile(p, 'CHANGED IN ANOTHER APP')
    const all = await trash.prepareDelete('all')
    expect(all.files).toBe(0)
    await trash.deleteForever(all.token)
    expect(await readFile(p, 'utf8')).toBe('CHANGED IN ANOTHER APP')
  })
})
