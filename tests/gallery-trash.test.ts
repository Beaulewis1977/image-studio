// The gallery and the Trash (Phase 4): many images in one Trash item (files
// moved, same names kept apart), uploads moved as records only (the app's own
// copy stays put until the Trash is emptied), restoring one image from inside
// a bulk item (the rest stay), an interrupted bulk move put back, images in an
// earlier library folder going to that folder's Trash, and collections
// (record only). Emptying still needs the confirmation token.

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTemp, removeTemp } from './helpers'

// A file open in another app (Windows refuses to delete it).
const busy = vi.hoisted(() => ({ path: null as string | null }))
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>()
  return {
    ...real,
    unlink: async (p: Parameters<typeof real.unlink>[0]) => {
      if (busy.path && String(p).toLowerCase() === busy.path.toLowerCase()) {
        const err = new Error(`EBUSY: resource busy or locked, unlink '${String(p)}'`)
        ;(err as NodeJS.ErrnoException).code = 'EBUSY'
        throw err
      }
      return real.unlink(p)
    }
  }
})

const { Database } = await import('../src/main/services/db')
const { TrashService } = await import('../src/main/services/trash')
type TrashOptions = import('../src/main/services/trash').TrashOptions

let dir: string
let data: string
let library: string
let db: InstanceType<typeof Database>
let trash: InstanceType<typeof TrashService>
let opts: Partial<TrashOptions>

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false
  )

function make(): InstanceType<typeof TrashService> {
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
  busy.path = null
  trash = make()
  await trash.load()
})
afterEach(async () => {
  busy.path = null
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
    db.assets.put({ ...db.assets.get('a')!, prompt: 'fox' })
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

describe('review fixes, round 3', () => {
  const shaOf = (s: string): string => createHash('sha256').update(s).digest('hex')

  /** fox.png used by two images, each trashed on its own (the file stays put for the other). */
  async function sharedKept(): Promise<{ p: string; first: string; second: string }> {
    const p = await img('a', 'fox.png')
    db.assets.put({ id: 'b', path: p, name: 'b', format: 'png', createdAt: 1 })
    const [first] = await trash.trashImages(['a'])
    const [second] = await trash.trashImages(['b'])
    expect([first.files, second.files]).toEqual([[], []])
    return { p, first: first.id, second: second.id }
  }

  it('deleting removes only what the confirmation counted (a file that turned up since stays)', async () => {
    const { p } = await sharedKept()
    // Moved away before the confirmation: there's nothing of it to delete.
    await rename(p, join(dir, 'away.png'))
    const preview = await trash.prepareDelete('all')
    expect(preview.files).toBe(0)
    // Put back (the same bytes) before you click Delete: it isn't deleted.
    await rename(join(dir, 'away.png'), p)
    const r = await trash.deleteForever(preview.token)
    expect(r.deleted).toBe(2)
    expect(await readFile(p, 'utf8')).toBe('bytes of a')
  })
  it('a file missing when trashed is never deleted later, not even an identical copy', async () => {
    const p = await img('a', 'fox.png')
    db.assets.put({ ...db.assets.get('a')!, sha256: shaOf('bytes of a') })
    await rename(p, join(dir, 'away.png'))
    const [item] = await trash.trashImages(['a'])
    expect(item.files).toEqual([])
    await writeFile(p, 'bytes of a')
    const preview = await trash.prepareDelete([item.id])
    expect(preview.files).toBe(0)
    expect((await trash.deleteForever(preview.token)).deleted).toBe(1)
    expect(await readFile(p, 'utf8')).toBe('bytes of a')
  })
  it('…nor by automatic emptying', async () => {
    const p = await img('c', 'owl.png')
    db.assets.put({ ...db.assets.get('c')!, sha256: shaOf('bytes of c') })
    await rename(p, join(dir, 'away.png'))
    await trash.trashImages(['c'])
    await writeFile(p, 'bytes of c')
    await trash.flush()
    opts = { now: () => Date.now() + 40 * 86_400_000 }
    trash = make()
    await trash.load()
    expect((await trash.purgeOlderThan(30)).deleted).toBe(1)
    expect(await readFile(p, 'utf8')).toBe('bytes of c')
  })
  it('automatic emptying still removes a shared file whose last images it empties', async () => {
    const { p } = await sharedKept()
    await trash.flush()
    opts = { now: () => Date.now() + 40 * 86_400_000 }
    trash = make()
    await trash.load()
    expect((await trash.purgeOlderThan(30)).deleted).toBe(2)
    expect(await exists(p)).toBe(false)
  })
  it('a shared file that can’t be deleted keeps its items in the Trash, to try again', async () => {
    const { p } = await sharedKept()
    busy.path = p
    const preview = await trash.prepareDelete('all')
    expect(preview.files).toBe(1)
    const r = await trash.deleteForever(preview.token)
    expect(r.deleted).toBe(0)
    expect(r.failed).toHaveLength(2)
    expect(trash.list()).toHaveLength(2)
    expect(await exists(p)).toBe(true)
    // Closed in the other app: deleting again works.
    busy.path = null
    const again = await trash.prepareDelete('all')
    expect(again.files).toBe(1)
    expect((await trash.deleteForever(again.token)).deleted).toBe(2)
    expect(await exists(p)).toBe(false)
  })
  it('a partial restore leaves the rest still owning the shared file', async () => {
    const p = await img('a', 'fox.png')
    db.assets.put({ id: 'b', path: p, name: 'b', format: 'png', createdAt: 1 })
    db.assets.put({ id: 'c', path: p, name: 'c', format: 'png', createdAt: 1 })
    // a and b go in one item; c still uses the file, so it stays put.
    const [item] = await trash.trashImages(['a', 'b'])
    expect(item.files).toEqual([])
    await trash.restore([item.id], ['a'])
    // a is back on the file; c goes; then b's item is deleted: a still uses it.
    const [cItem] = await trash.trashImages(['c'])
    const d1 = await trash.prepareDelete([item.id, cItem.id])
    expect(d1.files).toBe(0)
    await trash.deleteForever(d1.token)
    expect(await exists(p)).toBe(true)
    // Now a is its only user: trashing a moves the file.
    const [aItem] = await trash.trashImages(['a'])
    expect(aItem.files.map((f) => f.from)).toEqual([p])
  })
  it('a sidecar of fox.jpg is never taken by fox.png, nor one that has another prompt', async () => {
    const p = await img('a', 'fox.png')
    await writeFile(join(library, 'fox.jpg'), 'bytes of a jpg')
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio' }))
    const [item] = await trash.trashImages(['a'])
    expect(item.files.map((f) => f.from)).toEqual([p])
    const q = await img('b', 'owl.png')
    db.assets.put({ ...db.assets.get('b')!, prompt: 'an owl' })
    await writeFile(
      join(library, 'owl.json'),
      JSON.stringify({ app: 'Image Studio', prompt: 'a cat' })
    )
    const [owl] = await trash.trashImages(['b'])
    expect(owl.files.map((f) => f.from)).toEqual([q])
    const all = await trash.prepareDelete('all')
    expect(all.files).toBe(2)
    await trash.deleteForever(all.token)
    for (const n of ['fox.json', 'owl.json', 'fox.jpg'])
      expect(await exists(join(library, n))).toBe(true)
  })
  it('a shared file’s sidecar goes with its last image only if it’s still that sidecar', async () => {
    const p = await img('a', 'fox.png')
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio' }))
    db.assets.put({ id: 'b', path: p, name: 'b', format: 'png', createdAt: 1 })
    await trash.trashImages(['a'])
    await trash.trashImages(['b'])
    // The sidecar changed since (another app wrote over it): it stays.
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio', note: 'x' }))
    const all = await trash.prepareDelete('all')
    expect(all.files).toBe(1)
    await trash.deleteForever(all.token)
    expect(await exists(p)).toBe(false)
    expect(await exists(join(library, 'fox.json'))).toBe(true)
  })
})

// 1.7.2: a name a moved file left free. An image trashed earlier moved its
// file into .trash; a new image saved later under that name is its own file,
// never "shared" with the old record (it was left in the library).
describe('1.7.2: a name an earlier trashed image left free', () => {
  const shaOf = (s: string): string => createHash('sha256').update(s).digest('hex')

  /** A in the Trash (its file moved), then B saved under A's old name. */
  async function reused(
    name = 'fox',
    [a, b] = ['a', 'b']
  ): Promise<{ p: string; first: { id: string } }> {
    const p = await img(a, `${name}.png`)
    const [first] = await trash.trashImages([a])
    expect(await exists(p)).toBe(false)
    await img(b, `${name}.png`)
    expect(await readFile(p, 'utf8')).toBe(`bytes of ${b}`)
    return { p, first }
  }

  it('the new image’s file moves into the Trash (nothing kept in place, nothing overwritten)', async () => {
    const { p, first } = await reused()
    const [second] = await trash.trashImages(['b'])
    expect(second.files.map((f) => f.from)).toEqual([p])
    expect(await exists(p)).toBe(false)
    expect(await readFile(join(library, '.trash', second.id, 'fox.png'), 'utf8')).toBe('bytes of b')
    expect(await readFile(join(library, '.trash', first.id, 'fox.png'), 'utf8')).toBe('bytes of a')
  })

  it('restore in either order: the first back gets the name, the other a free one', async () => {
    for (const [name, firstBack] of [
      ['fox', 'older'],
      ['owl', 'newer']
    ] as const) {
      const [a, b] = [`${name}-a`, `${name}-b`]
      const { p, first } = await reused(name, [a, b])
      const [second] = await trash.trashImages([b])
      const [x, y] = firstBack === 'older' ? [first, second] : [second, first]
      await trash.restore([x.id])
      await trash.restore([y.id])
      const [named, freed] = firstBack === 'older' ? [a, b] : [b, a]
      expect(db.assets.get(named)!.path).toBe(p)
      expect(await readFile(p, 'utf8')).toBe(`bytes of ${named}`)
      expect(db.assets.get(freed)!.path).toBe(join(library, `${name} (2).png`))
      expect(await readFile(join(library, `${name} (2).png`), 'utf8')).toBe(`bytes of ${freed}`)
    }
  })

  it('renaming the new image renames its file (the old record in the Trash doesn’t hold its name)', async () => {
    const { FileOps } = await import('../src/main/gallery/files')
    await reused()
    const ops = new FileOps({
      dataDir: data,
      libraryDir: () => library,
      db,
      trashedPaths: () => trash.inPlacePaths()
    })
    expect(await ops.renameEffect('b')).toBe('file')
    expect(trash.inPlacePaths()).toEqual([])
  })

  it('a truly shared file still stays in place (another image uses it)', async () => {
    const p = await img('a', 'fox.png')
    db.assets.put({ id: 'c', path: p, name: 'c', format: 'png', createdAt: 1 })
    const [item] = await trash.trashImages(['a'])
    expect(item.files).toEqual([])
    expect(await readFile(p, 'utf8')).toBe('bytes of a')
    expect(trash.inPlacePaths()).toEqual([p])
  })

  it('a file kept in place goes when its item is emptied, even with a moved record of that name in the Trash', async () => {
    // As in your data from 1.7.1: B kept in place (another image used it then),
    // while A's record with the same old name sits in the Trash, its file moved.
    const { p, first } = await reused()
    const sha = shaOf('bytes of b')
    db.assets.put({ ...db.assets.get('b')!, sha256: sha })
    db.assets.put({ id: 'c', path: p, name: 'c', format: 'png', sha256: sha, createdAt: 1 })
    const [second] = await trash.trashImages(['b'])
    expect(second.files).toEqual([])
    db.assets.remove('c')
    const one = await trash.prepareDelete([second.id])
    expect(one.files).toBe(1)
    await trash.deleteForever(one.token)
    expect(await exists(p)).toBe(false)
    // A's own file in its Trash folder is untouched.
    expect(await readFile(join(library, '.trash', first.id, 'fox.png'), 'utf8')).toBe('bytes of a')
  })

  it('Empty Trash never deletes a file a live image uses', async () => {
    const p = await img('a', 'fox.png')
    const sha = shaOf('bytes of a')
    db.assets.put({ ...db.assets.get('a')!, sha256: sha })
    db.assets.put({ id: 'c', path: p, name: 'c', format: 'png', sha256: sha, createdAt: 1 })
    await trash.trashImages(['a'])
    const all = await trash.prepareDelete('all')
    expect(all.files).toBe(0)
    await trash.deleteForever(all.token)
    expect(await readFile(p, 'utf8')).toBe('bytes of a')
    expect(db.assets.get('c')!.path).toBe(p)
  })

  it('Empty Trash never deletes a kept file whose bytes no longer match the record', async () => {
    const p = await img('a', 'fox.png')
    db.assets.put({ id: 'c', path: p, name: 'c', format: 'png', createdAt: 1 })
    await trash.trashImages(['a'])
    db.assets.remove('c')
    await writeFile(p, 'CHANGED IN ANOTHER APP')
    const all = await trash.prepareDelete('all')
    expect(all.files).toBe(0)
    await trash.deleteForever(all.token)
    expect(await readFile(p, 'utf8')).toBe('CHANGED IN ANOTHER APP')
  })

  it('Empty Trash never touches a file outside the library and data folders (even if trash.json names one)', async () => {
    const outside = join(dir, 'elsewhere')
    await mkdir(outside, { recursive: true })
    const kept = join(outside, 'mine.png')
    const moved = join(outside, 'moved.png')
    await writeFile(kept, 'my own file')
    await writeFile(moved, 'my other file')
    const p = await img('a', 'fox.png')
    db.assets.put({ id: 'c', path: p, name: 'c', format: 'png', createdAt: 1 })
    const [item] = await trash.trashImages(['a'])
    const [other] = await trash.trashImages(['c'])
    await trash.flush()
    // A trash.json edited by hand (or damaged): it names files outside.
    const file = JSON.parse(await readFile(join(data, 'trash.json'), 'utf8')) as {
      items: { id: string; kept?: { path: string; sha256: string }[]; files: unknown[] }[]
    }
    for (const i of file.items) {
      if (i.id === item.id) i.kept = [{ path: kept, sha256: shaOf('my own file') }]
      if (i.id === other.id) i.files = [{ from: p, to: moved, bytes: 13 }]
    }
    await writeFile(join(data, 'trash.json'), JSON.stringify(file))
    trash = make()
    await trash.load()
    const all = await trash.prepareDelete('all')
    await trash.deleteForever(all.token).catch(() => undefined)
    expect(await readFile(kept, 'utf8')).toBe('my own file')
    expect(await readFile(moved, 'utf8')).toBe('my other file')
  })
})
