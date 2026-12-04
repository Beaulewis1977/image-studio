// Emptying the Trash: the one rule for deleting for good (1.7.2, Codex review
// of PR #38). Every file removed must be inside a folder taken from the app's
// current settings (never trash.json's), have the bytes recorded for it, and
// be used by nothing else; anything else stays on disk and is counted in
// `left`. Locate… never links an image to a file in the Trash or the data
// folder. Temp folders only; nothing outside them is touched.

import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Database } from '../src/main/services/db'
import { TrashService } from '../src/main/services/trash'
import { FileOps, removeAppCopies } from '../src/main/gallery/files'
import { ThumbnailService } from '../src/main/gallery/thumbs'
import { messagesPath } from '../src/main/chat/session-log'
import { chatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'

let dir: string
let data: string
let library: string
let db: Database
let trash: TrashService

const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const exists = (p: string): Promise<boolean> =>
  readFile(p).then(
    () => true,
    () => false
  )

function make(): TrashService {
  return new TrashService({
    path: join(data, 'trash.json'),
    roots: () => [data, library],
    db,
    libraryDir: () => library
  })
}

/** An image in the library, its record holding its hash. */
async function img(id: string, name: string, bytes = `bytes of ${id}`): Promise<string> {
  const p = join(library, name)
  await writeFile(p, bytes)
  db.assets.put({ id, path: p, name: id, format: 'png', sha256: sha(bytes), createdAt: 1 })
  return p
}

type Stored = {
  items: {
    id: string
    trashRoot?: string
    entries: { kind: string; record: { path: string; sha256?: string } }[]
    files: { from: string; to: string; bytes: number; sha256?: string; sidecarFor?: string }[]
    kept?: { path: string; sha256: string; bytes: number }[]
  }[]
}

/** trash.json changed by hand (or damaged), then the Trash loaded again. */
async function tamper(fn: (t: Stored) => void): Promise<void> {
  await trash.flush()
  const t = JSON.parse(await readFile(join(data, 'trash.json'), 'utf8')) as Stored
  fn(t)
  await writeFile(join(data, 'trash.json'), JSON.stringify(t))
  trash = make()
  await trash.load()
}

async function emptyAll() {
  const p = await trash.prepareDelete('all')
  return trash.deleteForever(p.token)
}

beforeEach(async () => {
  dir = await makeTemp('trash-rule')
  data = join(dir, 'data')
  library = join(dir, 'library')
  await mkdir(data, { recursive: true })
  await mkdir(library, { recursive: true })
  db = new Database(data, [data, library])
  await db.load()
  trash = make()
  await trash.load()
})
afterEach(async () => {
  await Promise.all([db.flush(), trash.flush()]).catch(() => undefined)
  await removeTemp(dir)
})

describe('P1: the folder comes from the settings, never from trash.json', () => {
  it('a trashRoot naming another folder (bytes matching) deletes nothing there', async () => {
    const elsewhere = join(dir, 'elsewhere', '.trash')
    const p = await img('a', 'fox.png', 'my own photo')
    await img('k', 'owl.png', 'my other photo')
    db.assets.put({
      id: 'k2',
      path: join(library, 'owl.png'),
      name: 'k2',
      format: 'png',
      createdAt: 1
    })
    const [moved] = await trash.trashImages(['a'])
    const [kept] = await trash.trashImages(['k'])
    db.assets.remove('k2')
    // Your own files elsewhere, with exactly the bytes the records name.
    const victim = join(elsewhere, moved.id, 'fox.png')
    const victimKept = join(dir, 'elsewhere', 'owl.png')
    await mkdir(join(elsewhere, moved.id), { recursive: true })
    await writeFile(victim, 'my own photo')
    await writeFile(victimKept, 'my other photo')
    await tamper((t) => {
      for (const i of t.items) {
        i.trashRoot = elsewhere
        if (i.id === moved.id)
          i.files = i.files.map((f) => ({ ...f, to: join(elsewhere, i.id, 'fox.png') }))
        if (i.id === kept.id) i.kept = i.kept!.map((k) => ({ ...k, path: victimKept }))
      }
    })
    const r = await emptyAll()
    expect(await readFile(victim, 'utf8')).toBe('my own photo')
    expect(await readFile(victimKept, 'utf8')).toBe('my other photo')
    // Both stay, each counted: the moved one outside this library's Trash
    // folder, and the file kept in place (never deleted for good).
    expect(r.left).toBe(2)
    // The real moved file in this library's Trash was never named, so it stays too.
    expect(await exists(join(library, '.trash', moved.id, 'fox.png'))).toBe(true)
    expect(p).toBeTruthy()
  })
})

describe('P1: a file in the Trash something else uses is never deleted', () => {
  it('Locate… refuses a file in the Trash folder or the data folder (also through a junction)', async () => {
    await img('a', 'fox.png')
    const [item] = await trash.trashImages(['a'])
    const inTrash = join(library, '.trash', item.id, 'fox.png')
    db.assets.put({
      id: 'b',
      path: join(library, 'gone.png'),
      name: 'b',
      format: 'png',
      createdAt: 1
    })
    const ops = new FileOps({ dataDir: data, libraryDir: () => library, db })
    await expect(ops.checkLocate('b', inTrash)).rejects.toThrow(
      'Pick the image from its own folder, not the Trash.'
    )
    await writeFile(join(data, 'x.png'), 'x')
    await expect(ops.checkLocate('b', join(data, 'x.png'))).rejects.toThrow(/not the Trash/)
    // A junction outside the library that leads into the Trash.
    const link = join(dir, 'shortcut')
    await symlink(join(library, '.trash', item.id), link, 'junction')
    await expect(ops.checkLocate('b', join(link, 'fox.png'))).rejects.toThrow(/not the Trash/)
  })

  it('a live image whose record points into the Trash keeps that file', async () => {
    await img('a', 'fox.png')
    const [item] = await trash.trashImages(['a'])
    const inTrash = join(library, '.trash', item.id, 'fox.png')
    // As Locate… could do before 1.7.2 (or older data).
    db.assets.put({ id: 'b', path: inTrash, name: 'b', format: 'png', createdAt: 1 })
    const r = await emptyAll()
    expect(await readFile(inTrash, 'utf8')).toBe('bytes of a')
    expect(r.left).toBe(1)
  })

  it('another Trash item using that file in place keeps it', async () => {
    await img('a', 'fox.png')
    const [item] = await trash.trashImages(['a'])
    const inTrash = join(library, '.trash', item.id, 'fox.png')
    // B (and C) were linked to it; B went to the Trash with the file left in
    // place for C; then C went for good.
    db.assets.put({ id: 'b', path: inTrash, name: 'b', format: 'png', createdAt: 1 })
    db.assets.put({ id: 'c', path: inTrash, name: 'c', format: 'png', createdAt: 1 })
    const [b] = await trash.trashImages(['b'])
    expect(b.files).toEqual([])
    db.assets.remove('c')
    const p = await trash.prepareDelete([item.id])
    const r = await trash.deleteForever(p.token)
    expect(r.deleted).toBe(1)
    expect(await readFile(inTrash, 'utf8')).toBe('bytes of a')
    expect(r.left).toBe(1)
  })
})

describe('P1: only the bytes that were recorded are deleted', () => {
  it('a moved file whose bytes changed stays (counted); one that matches goes', async () => {
    await img('a', 'fox.png')
    await img('b', 'owl.png')
    const [item] = await trash.trashImages(['a', 'b'])
    const fox = join(library, '.trash', item.id, 'fox.png')
    await writeFile(fox, 'CHANGED')
    const r = await emptyAll()
    expect(await readFile(fox, 'utf8')).toBe('CHANGED')
    expect(await exists(join(library, '.trash', item.id, 'owl.png'))).toBe(false)
    expect(r).toMatchObject({ deleted: 1, left: 1 })
    // Each file's hash is recorded when it's moved (sidecars and skills too).
    expect(item.files.every((f) => typeof f.sha256 === 'string')).toBe(true)
  })

  it('an older moved file with no hash at all (a sidecar) stays; its image goes by its record’s hash', async () => {
    await img('a', 'fox.png')
    await writeFile(join(library, 'fox.json'), JSON.stringify({ app: 'Image Studio' }))
    const [item] = await trash.trashImages(['a'])
    expect(item.files).toHaveLength(2)
    await tamper((t) => {
      for (const i of t.items) i.files = i.files.map(({ sha256: _s, ...f }) => f)
    })
    const r = await emptyAll()
    expect(await exists(join(library, '.trash', item.id, 'fox.png'))).toBe(false)
    expect(await exists(join(library, '.trash', item.id, 'fox.json'))).toBe(true)
    expect(r).toMatchObject({ deleted: 1, left: 1 })
  })

  it('an app copy (upload or pending) goes only with the bytes its record names', async () => {
    const uploads = join(data, 'uploads')
    await mkdir(uploads, { recursive: true })
    const same = join(uploads, 'same.png')
    const changed = join(uploads, 'changed.png')
    const unknown = join(uploads, 'unknown.png')
    for (const p of [same, changed, unknown]) await writeFile(p, 'upload')
    await writeFile(changed, 'REPLACED')
    const r = await removeAppCopies(
      data,
      [
        { path: same, sha256: sha('upload') },
        { path: changed, sha256: sha('upload') },
        { path: unknown }
      ],
      new Set()
    )
    expect(r).toEqual({ removed: 1, left: 2 })
    expect([await exists(same), await exists(changed), await exists(unknown)]).toEqual([
      false,
      true,
      true
    ])
  })
})

describe('round 2: every folder deleted from is really inside the data folder or the Trash', () => {
  /** Replace `folder` (inside the data folder) by a junction to `target` outside it. */
  async function junctionOut(folder: string, target: string): Promise<void> {
    await mkdir(target, { recursive: true })
    await rm(folder, { recursive: true, force: true })
    await mkdir(join(folder, '..'), { recursive: true })
    await symlink(target, folder, 'junction')
  }

  it('uploads leading outside the data folder: nothing deleted there (counted)', async () => {
    const outside = join(dir, 'elsewhere-uploads')
    await junctionOut(join(data, 'uploads'), outside)
    await writeFile(join(outside, 'u.png'), 'upload')
    const r = await removeAppCopies(
      data,
      [{ path: join(data, 'uploads', 'u.png'), sha256: sha('upload') }],
      new Set<string>()
    )
    expect(r).toEqual({ removed: 0, left: 1 })
    expect(await readFile(join(outside, 'u.png'), 'utf8')).toBe('upload')
  })

  it('db/messages leading outside: a deleted chat’s history elsewhere is never removed', async () => {
    const h = await chatHarness('trash-rule-messages')
    try {
      const s = h.chat.createSession()
      const outside = join(h.dir, 'elsewhere-messages')
      await junctionOut(join(h.dataDir, 'db', 'messages'), outside)
      await writeFile(join(outside, `${s.id}.ndjson`), 'my own notes')
      // Left on disk, and counted in "files left".
      expect(await h.chat.forgetSession(s.id)).toBe(1)
      expect(await readFile(join(outside, `${s.id}.ndjson`), 'utf8')).toBe('my own notes')
    } finally {
      await h.close()
    }
  })

  it('…but a chat’s history in the data folder itself goes', async () => {
    const h = await chatHarness('trash-rule-messages-ok')
    try {
      const s = h.chat.createSession()
      const file = messagesPath(h.dataDir, s.id)
      await mkdir(join(file, '..'), { recursive: true })
      await writeFile(file, '{}\n')
      await h.chat.forgetSession(s.id)
      expect(await exists(file)).toBe(false)
    } finally {
      await h.close()
    }
  })

  it('thumbs leading outside: a deleted image’s thumbnails elsewhere are never removed', async () => {
    const outside = join(dir, 'elsewhere-thumbs')
    await junctionOut(join(data, 'thumbs'), outside)
    await mkdir(join(outside, 'ab'), { recursive: true })
    await writeFile(join(outside, 'ab', 'abc-256.webp'), 'mine')
    const thumbs = new ThumbnailService({
      dataDir: data,
      fileOf: async () => null,
      asset: () => undefined,
      assets: () => [],
      render: async () => new Uint8Array(),
      readFile: async () => new Uint8Array(),
      onFileState: () => undefined
    })
    // Left on disk, and counted in "files left".
    expect(await thumbs.forget('abc')).toBe(1)
    expect(await readFile(join(outside, 'ab', 'abc-256.webp'), 'utf8')).toBe('mine')
  })

  it('a live image reaching a Trash file through a junction keeps it (compared by real path)', async () => {
    await img('a', 'fox.png')
    const [item] = await trash.trashImages(['a'])
    // Older data: an image linked through a junction in the library into the Trash.
    await symlink(join(library, '.trash', item.id), join(library, 'shortcut'), 'junction')
    db.assets.put({
      id: 'b',
      path: join(library, 'shortcut', 'fox.png'),
      name: 'b',
      format: 'png',
      createdAt: 1
    })
    const r = await emptyAll()
    expect(await readFile(join(library, '.trash', item.id, 'fox.png'), 'utf8')).toBe('bytes of a')
    expect(r.left).toBe(1)
  })
})

describe('round 2: emptying the thumbnail cache (Settings → Data)', () => {
  it('thumbs leading outside the data folder: nothing removed there', async () => {
    const outside = join(dir, 'elsewhere-cache')
    await mkdir(outside, { recursive: true })
    await symlink(outside, join(data, 'thumbs'), 'junction')
    await mkdir(join(outside, 'ab'), { recursive: true })
    await writeFile(join(outside, 'ab', 'abc-256.webp'), 'mine')
    const thumbs = new ThumbnailService({
      dataDir: data,
      fileOf: async () => null,
      asset: () => undefined,
      assets: () => [],
      render: async () => new Uint8Array(),
      readFile: async () => new Uint8Array(),
      onFileState: () => undefined
    })
    expect(await thumbs.clear()).toBe(0)
    expect(await readFile(join(outside, 'ab', 'abc-256.webp'), 'utf8')).toBe('mine')
  })
})

describe('round 3: a thumbnail made again never deletes the old one outside the data folder', () => {
  it('thumbs leading outside: an image changed since keeps its older thumbnail there', async () => {
    const outside = join(dir, 'elsewhere-refresh')
    await mkdir(outside, { recursive: true })
    await symlink(outside, join(data, 'thumbs'), 'junction')
    const p = await img('abc', 'fox.png')
    // An older thumbnail of this image and size (another cache key).
    await mkdir(join(outside, 'ab'), { recursive: true })
    await writeFile(join(outside, 'ab', 'abc-256-old.webp'), 'mine')
    const thumbs = new ThumbnailService({
      dataDir: data,
      fileOf: async () => ({ path: p, mime: 'image/png' }),
      asset: (id) => db.assets.get(id),
      assets: () => db.assets.list(),
      render: async () => new Uint8Array([1, 2, 3]),
      readFile: async (f) => new Uint8Array(await readFile(f)),
      onFileState: () => undefined
    })
    await thumbs.get('abc', 256)
    expect(await readFile(join(outside, 'ab', 'abc-256-old.webp'), 'utf8')).toBe('mine')
  })
})
