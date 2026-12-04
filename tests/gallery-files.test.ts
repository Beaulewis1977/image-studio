// The gallery's file operations (Phase 4), on real files in temp folders:
// rename (the file and its sidecar; never over a file; a file open in another
// app leaves nothing half-renamed; a crash in the middle is put right at
// start, and only the app's own names are ever taken away), Locate… (inside
// the library: linked; outside: copied in, your original untouched), import
// from the library folder (records only; links, junctions and the Trash
// skipped), and removing the app's own copies after you empty the Trash.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  link,
  mkdir,
  readdir,
  readFile,
  stat,
  symlink,
  unlink as realUnlink,
  writeFile
} from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Asset } from '../src/shared/entities'
import { Database } from '../src/main/services/db'
import { encodePng } from '../src/main/fixtures/png'
import { makeTemp, removeTemp } from './helpers'

// unlink can be made to fail like Windows does for a file open in another app.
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

const { FileOps, FileBusyError, removeAppCopies } = await import('../src/main/gallery/files')

let dir: string
let data: string
let library: string
let outside: string
let db: Database
let ops: InstanceType<typeof FileOps>

const png = (w: number, h: number, seed = 1): Buffer =>
  encodePng(w, h, (x, y) => [(x * seed) & 255, (y * 3) & 255, 90, 255])
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')
const ls = async (d: string): Promise<string[]> => (await readdir(d)).sort()

async function image(
  id: string,
  rel: string,
  over: Partial<Asset> = {},
  bytes = png(8, 8)
): Promise<Asset> {
  const path = join(library, rel)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, bytes)
  const a: Asset = {
    id,
    path,
    name: rel,
    format: 'png',
    width: 8,
    height: 8,
    sha256: sha(bytes),
    libraryRoot: library,
    createdAt: 1,
    ...over
  }
  db.assets.put(a)
  return a
}

beforeEach(async () => {
  dir = await makeTemp('files')
  data = join(dir, 'data')
  library = join(dir, 'library')
  outside = join(dir, 'elsewhere')
  await mkdir(data, { recursive: true })
  await mkdir(library, { recursive: true })
  await mkdir(outside, { recursive: true })
  db = new Database(data, [data, library])
  await db.load()
  ops = new FileOps({ dataDir: data, libraryDir: () => library, db })
  busy.path = null
})
afterEach(async () => {
  busy.path = null
  await db.flush().catch(() => undefined)
  await removeTemp(dir)
})

describe('rename', () => {
  it('renames the file and its sidecar; a taken name gets a suffix, never overwritten', async () => {
    const a = await image('a1', 'Brand\\fox_1.png')
    await writeFile(join(library, 'Brand', 'fox_1.json'), JSON.stringify({ app: 'Image Studio' }))
    await writeFile(join(library, 'Brand', 'Red fox.png'), 'SOMEONE ELSE')
    const r = await ops.rename('a1', 'Red fox')
    expect(r.fileName).toBe('Red fox (2).png')
    expect(await ls(join(library, 'Brand'))).toEqual([
      'Red fox (2).json',
      'Red fox (2).png',
      'Red fox.png'
    ])
    expect(await readFile(join(library, 'Brand', 'Red fox.png'), 'utf8')).toBe('SOMEONE ELSE')
    expect(db.assets.get('a1')).toMatchObject({
      name: 'Red fox',
      path: join(library, 'Brand', 'Red fox (2).png')
    })
    expect(db.assets.get('a1')!.renaming).toBeUndefined()
    expect(sha(await readFile(db.assets.get('a1')!.path))).toBe(a.sha256)
  })
  it('fox.json stays when fox.jpg is next to fox.png (it may be the JPEG’s)', async () => {
    await image('a1', 'fox.png')
    await writeFile(join(library, 'fox.jpg'), 'A JPEG')
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio' }))
    await ops.rename('a1', 'owl')
    expect(await ls(library)).toEqual(['fox.jpg', 'fox.json', 'owl.png'])
  })
  it('a sidecar with another image’s prompt or date stays where it is', async () => {
    await image('a1', 'fox.png', { prompt: 'a fox' })
    await writeFile(
      join(library, 'fox.json'),
      JSON.stringify({ app: 'Image Studio', prompt: 'a cat' })
    )
    await ops.rename('a1', 'owl')
    expect(await ls(library)).toEqual(['fox.json', 'owl.png'])
    await image('a2', 'cat.png', { prompt: 'a cat', createdAt: 5 })
    await writeFile(
      join(library, 'cat.json'),
      JSON.stringify({ app: 'Image Studio', prompt: 'a cat', createdAt: new Date(9).toISOString() })
    )
    await ops.rename('a2', 'kitten')
    expect(await ls(library)).toEqual(['cat.json', 'fox.json', 'kitten.png', 'owl.png'])
  })
  it('a sidecar that isn’t the app’s stays where it is', async () => {
    await image('a1', 'fox.png')
    await writeFile(join(library, 'fox.json'), '{"mine": true}')
    await ops.rename('a1', 'owl')
    expect(await ls(library)).toEqual(['fox.json', 'owl.png'])
  })
  it('names Windows forbids are made safe; letter case alone renames in place', async () => {
    await image('a1', 'fox.png')
    await ops.rename('a1', 'a/b:c?')
    expect(await ls(library)).toEqual(['a b c.png'])
    await ops.rename('a1', 'A B C')
    expect(await ls(library)).toEqual(['A B C.png'])
    expect(db.assets.get('a1')!.path).toBe(join(library, 'A B C.png'))
  })
  it('a file open in another app: a clear message, nothing half-renamed', async () => {
    const a = await image('a1', 'fox.png')
    busy.path = a.path
    await expect(ops.rename('a1', 'owl')).rejects.toBeInstanceOf(FileBusyError)
    await expect(ops.rename('a1', 'owl')).rejects.toThrow(
      /open in another app.*Nothing was renamed/
    )
    expect(await ls(library)).toEqual(['fox.png'])
    expect(db.assets.get('a1')).toMatchObject({ path: a.path, name: 'fox.png' })
    expect(db.assets.get('a1')!.renaming).toBeUndefined()
  })
  it('its sidecar open in another app: the image’s name goes back too', async () => {
    const a = await image('a1', 'fox.png')
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio' }))
    busy.path = join(library, 'fox.json')
    await expect(ops.rename('a1', 'owl')).rejects.toBeInstanceOf(FileBusyError)
    expect(await ls(library)).toEqual(['fox.json', 'fox.png'])
    expect(db.assets.get('a1')!.path).toBe(a.path)
  })
  it('uploads, waiting images and files outside the library: only the name in the app', async () => {
    await mkdir(join(data, 'uploads'), { recursive: true })
    const up = join(data, 'uploads', 'u1.png')
    await writeFile(up, png(4, 4))
    db.assets.put({ id: 'u1', path: up, name: 'u1', format: 'png', source: 'upload', createdAt: 1 })
    const r = await ops.rename('u1', 'Holiday')
    expect(r.fileName).toBeUndefined()
    expect(r.note).toMatch(/isn’t in your library folder/)
    expect(existsSync(up)).toBe(true)
    db.assets.put({ id: 'p1', path: up, name: 'p', format: 'png', pending: true, createdAt: 1 })
    expect((await ops.rename('p1', 'Later')).note).toMatch(
      /moves into the library folder.*pattern uses \{title\}/
    )
  })
  it('a missing file can’t be renamed (Locate… first)', async () => {
    const a = await image('a1', 'fox.png')
    await realUnlink(a.path)
    await expect(ops.rename('a1', 'owl')).rejects.toThrow(/Locate/)
  })
  it('two renames of one image at once: the second is refused, one file, one name', async () => {
    await image('a1', 'fox.png')
    const [first, second] = await Promise.allSettled([
      ops.rename('a1', 'owl'),
      ops.rename('a1', 'cat')
    ])
    expect(first.status).toBe('fulfilled')
    expect(second.status).toBe('rejected')
    expect((second as PromiseRejectedResult).reason.message).toMatch(/still being renamed/)
    expect(await ls(library)).toEqual(['owl.png'])
    expect(db.assets.get('a1')).toMatchObject({ name: 'owl', path: join(library, 'owl.png') })
    // Once it's done, the image can be renamed again.
    expect((await ops.rename('a1', 'cat')).fileName).toBe('cat.png')
  })
  it('says before renaming what a rename will do, as rename() then does', async () => {
    const a = await image('a1', 'fox.png')
    expect(await ops.renameEffect('a1')).toBe('file')
    await mkdir(join(data, 'uploads'), { recursive: true })
    const up = join(data, 'uploads', 'u1.png')
    await writeFile(up, png(4, 4))
    db.assets.put({ id: 'u1', path: up, name: 'u1', format: 'png', source: 'upload', createdAt: 1 })
    expect(await ops.renameEffect('u1')).toBe('outside')
    db.assets.put({ id: 'p1', path: up, name: 'p', format: 'png', pending: true, createdAt: 1 })
    expect(await ops.renameEffect('p1')).toBe('pending')
    const trashed = new FileOps({
      dataDir: data,
      libraryDir: () => library,
      db,
      trashedPaths: () => [a.path]
    })
    expect(await trashed.renameEffect('a1')).toBe('trash')
    await realUnlink(a.path)
    expect(await ops.renameEffect('a1')).toBe('missing')
    await expect(ops.renameEffect('nope')).rejects.toThrow(/isn’t there/)
    // Nothing was changed by asking.
    expect(db.assets.get('u1')!.name).toBe('u1')
  })
})

describe('a rename the app stopped in the middle of', () => {
  const setRenaming = (id: string, r: NonNullable<Asset['renaming']>): void =>
    db.assets.put({ ...db.assets.get(id)!, renaming: r })

  it('both names, one file (the link was made): the new name goes; the record keeps the old', async () => {
    const a = await image('a1', 'fox.png')
    const to = join(library, 'owl.png')
    await link(a.path, to)
    setRenaming('a1', { from: a.path, to, name: 'owl' })
    expect(await ops.recoverRenames()).toBe(1)
    expect(await ls(library)).toEqual(['fox.png'])
    expect(db.assets.get('a1')).toMatchObject({ path: a.path, name: 'fox.png' })
    expect(db.assets.get('a1')!.renaming).toBeUndefined()
  })
  it('both names, two different files: neither is touched (the other may be yours)', async () => {
    const a = await image('a1', 'fox.png')
    const to = join(library, 'owl.png')
    await writeFile(to, 'NOT OURS')
    setRenaming('a1', { from: a.path, to, name: 'owl' })
    await ops.recoverRenames()
    expect(await readFile(to, 'utf8')).toBe('NOT OURS')
    expect(db.assets.get('a1')!.path).toBe(a.path)
  })
  it('only the new name (the move finished): the record follows, and the sidecar catches up', async () => {
    const a = await image('a1', 'fox.png')
    const to = join(library, 'owl.png')
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio' }))
    await link(a.path, to)
    await realUnlink(a.path)
    setRenaming('a1', {
      from: a.path,
      to,
      name: 'owl',
      sidecar: { from: join(library, 'fox.json'), to: join(library, 'owl.json') }
    })
    await ops.recoverRenames()
    expect(await ls(library)).toEqual(['owl.json', 'owl.png'])
    expect(db.assets.get('a1')).toMatchObject({ path: to, name: 'owl' })
  })
  it('only the old name, but the sidecar moved: the sidecar goes back', async () => {
    const a = await image('a1', 'fox.png')
    await writeFile(join(library, 'owl.json'), JSON.stringify({ app: 'Image Studio' }))
    setRenaming('a1', {
      from: a.path,
      to: join(library, 'owl.png'),
      sidecar: { from: join(library, 'fox.json'), to: join(library, 'owl.json') }
    })
    await ops.recoverRenames()
    expect(await ls(library)).toEqual(['fox.json', 'fox.png'])
    expect(db.assets.get('a1')!.path).toBe(a.path)
  })
})

describe('Locate…', () => {
  it('the same file inside the library: linked where it is; the file isn’t touched', async () => {
    const bytes = png(8, 8)
    const a = await image('a1', 'fox.png', {}, bytes)
    await mkdir(join(library, 'moved'))
    const moved = join(library, 'moved', 'fox.png')
    await writeFile(moved, bytes)
    await realUnlink(a.path)
    const before = await stat(moved)
    const check = await ops.checkLocate('a1', moved)
    expect(check).toMatchObject({ match: 'same', inside: true, name: 'fox.png' })
    const r = await ops.locate('a1', check.token)
    expect(r.copied).toBe(false)
    expect(db.assets.get('a1')!.path).toBe(moved)
    expect((await stat(moved)).mtimeMs).toBe(before.mtimeMs)
    // The token was for one use.
    await expect(ops.locate('a1', check.token)).rejects.toThrow(/expired/)
  })
  it('outside the library: copied in, the original only read', async () => {
    const bytes = png(8, 8)
    const a = await image('a1', 'fox.png', {}, bytes)
    await realUnlink(a.path)
    const mine = join(outside, 'fox.png')
    await writeFile(mine, bytes)
    const before = await stat(mine)
    const check = await ops.checkLocate('a1', mine)
    expect(check.inside).toBe(false)
    const r = await ops.locate('a1', check.token)
    expect(r.copied).toBe(true)
    expect(r.asset.path).toBe(join(library, 'Located', 'fox.png'))
    expect(sha(await readFile(r.asset.path))).toBe(sha(bytes))
    expect(sha(await readFile(mine))).toBe(sha(bytes))
    expect((await stat(mine)).mtimeMs).toBe(before.mtimeMs)
    // The app's staging copy is gone.
    expect(await readdir(join(data, 'staging'))).toEqual([])
  })
  it('a file that looks different says so; your other files and the app’s data are refused', async () => {
    await image('a1', 'fox.png')
    const other = join(outside, 'big.png')
    await writeFile(other, png(16, 8))
    expect((await ops.checkLocate('a1', other)).match).toBe('different')
    await writeFile(join(outside, 'notes.txt'), 'x')
    await expect(ops.checkLocate('a1', join(outside, 'notes.txt'))).rejects.toThrow(/PNG, JPEG/)
    await writeFile(join(data, 'secrets.png'), png(8, 8))
    await expect(ops.checkLocate('a1', join(data, 'secrets.png'))).rejects.toThrow(
      /its own folder, not the Trash/
    )
  })
  it('a token is for its own image only', async () => {
    await image('a1', 'fox.png')
    await image('a2', 'owl.png')
    const check = await ops.checkLocate('a1', join(library, 'owl.png'))
    await expect(ops.locate('a2', check.token)).rejects.toThrow(/expired/)
  })
  it('others missing from the same folder are offered, never linked by themselves', async () => {
    const a = await image('a1', 'fox.png')
    const b = await image('a2', 'owl.png')
    await mkdir(join(library, 'moved'))
    for (const x of [a, b]) {
      await writeFile(join(library, 'moved', x.name), await readFile(x.path))
      await realUnlink(x.path)
    }
    const check = await ops.checkLocate('a1', join(library, 'moved', 'fox.png'))
    const r = await ops.locate('a1', check.token)
    expect(r.others.map((o) => o.id)).toEqual(['a2'])
    expect(db.assets.get('a2')!.path).toBe(b.path)
    await ops.locate('a2', r.others[0].token)
    expect(db.assets.get('a2')!.path).toBe(join(library, 'moved', 'owl.png'))
  })
})

describe('import from the library folder', () => {
  it('finds unknown images only; adds the ones you chose where they are; never changes a file', async () => {
    await image('a1', 'known.png')
    const dropped = join(library, 'dropped.png')
    await writeFile(dropped, png(12, 6))
    await mkdir(join(library, 'old'))
    const cat = join(library, 'old', 'cat.png')
    await writeFile(cat, png(8, 8, 7))
    await writeFile(
      join(library, 'old', 'cat.json'),
      JSON.stringify({
        app: 'Image Studio',
        prompt: 'a cat',
        provider: 'openai',
        model: 'gpt-image-2.5'
      })
    )
    await writeFile(join(library, 'readme.txt'), 'x')
    await mkdir(join(library, '.trash', 'item'), { recursive: true })
    await writeFile(join(library, '.trash', 'item', 'gone.png'), png(4, 4))
    // A junction to a folder outside (no admin needed on Windows) is never followed.
    await writeFile(join(outside, 'private.png'), png(4, 4))
    await symlink(outside, join(library, 'link'), 'junction').catch(() => undefined)
    const before = await stat(dropped)

    const scan = await ops.scanLibrary()
    expect(scan.files.map((f) => f.name).sort()).toEqual(['dropped.png', join('old', 'cat.png')])
    expect(scan.files.find((f) => f.name.endsWith('cat.png'))!.sidecar).toBe(true)

    // The window gets ids, never paths; an id the scan didn't give is ignored.
    expect(JSON.stringify(scan)).not.toContain(JSON.stringify(library).slice(1, -1))
    const ids = scan.files.map((f) => f.id)
    const n = await ops.importFiles(scan.token, [...ids, '999', join(outside, 'private.png')])
    expect(n).toBe(2)
    const added = db.assets.list().filter((a) => a.source === 'imported')
    expect(added.map((a) => a.path).sort()).toEqual([cat, dropped].sort())
    expect(added.find((a) => a.path === cat)).toMatchObject({
      prompt: 'a cat',
      imageRef: { provider: 'openai', model: 'gpt-image-2.5' },
      width: 8,
      height: 8
    })
    expect(added.find((a) => a.path === dropped)).toMatchObject({
      width: 12,
      height: 6,
      name: 'dropped'
    })
    expect((await stat(dropped)).mtimeMs).toBe(before.mtimeMs)
    // Imported once: a second scan finds nothing new.
    expect((await ops.scanLibrary()).files).toEqual([])
  })
})

describe('the app’s own copies after the Trash is emptied', () => {
  it('only in uploads\\ and pending\\, and only when nothing else uses them', async () => {
    await mkdir(join(data, 'uploads'), { recursive: true })
    const up1 = join(data, 'uploads', 'u1.png')
    const up2 = join(data, 'uploads', 'u2.png')
    const lib = join(library, 'mine.png')
    for (const p of [up1, up2, lib]) await writeFile(p, 'x')
    const sha256 = createHash('sha256').update('x').digest('hex')
    const r = await removeAppCopies(
      data,
      [up1, up2, lib].map((path) => ({ path, sha256 })),
      new Set([up2.toLowerCase()])
    )
    // up2 is used elsewhere: it stays (counted); the library file is never touched here.
    expect(r).toEqual({ removed: 1, left: 1 })
    expect([existsSync(up1), existsSync(up2), existsSync(lib)]).toEqual([false, true, true])
  })
})

describe('review fix: Locate… takes the picked file’s real type', () => {
  it('a JPEG picked for a missing PNG makes the record a JPEG', async () => {
    const a = await image('a1', 'fox.png')
    await realUnlink(a.path)
    const jpg = join(library, 'fox.jpg')
    await writeFile(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]))
    const check = await ops.checkLocate('a1', jpg)
    expect(check.match).toBe('different')
    const r = await ops.locate('a1', check.token)
    expect(r.asset).toMatchObject({ path: jpg, format: 'jpg', mime: 'image/jpeg' })
  })
})

describe('review fix: renaming a shared file', () => {
  it('every image of the file follows it to its new name', async () => {
    const a = await image('a1', 'fox.png')
    db.assets.put({ ...a, id: 'a2', name: 'copy' })
    await ops.rename('a1', 'owl')
    expect(db.assets.get('a2')!.path).toBe(join(library, 'owl.png'))
    expect(db.assets.get('a2')!.name).toBe('copy')
  })
  it('an image in the Trash uses it: only the name in the app changes', async () => {
    const a = await image('a1', 'fox.png')
    const trashed = new FileOps({
      dataDir: data,
      libraryDir: () => library,
      db,
      trashedPaths: () => [a.path]
    })
    const r = await trashed.rename('a1', 'owl')
    expect(r.note).toMatch(/Trash uses it/)
    expect(await ls(library)).toEqual(['fox.png'])
    expect(db.assets.get('a1')).toMatchObject({ name: 'owl', path: a.path })
  })
  it('an interrupted rename put right at start moves the other images too', async () => {
    const a = await image('a1', 'fox.png')
    db.assets.put({ ...a, id: 'a2' })
    const to = join(library, 'owl.png')
    await link(a.path, to)
    await realUnlink(a.path)
    db.assets.put({ ...db.assets.get('a1')!, renaming: { from: a.path, to, name: 'owl' } })
    await ops.recoverRenames()
    expect([db.assets.get('a1')!.path, db.assets.get('a2')!.path]).toEqual([to, to])
  })
})
