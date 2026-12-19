// The Files page's work (Phase 12a) on real temp folders: listing (kinds
// from lstat, links and shortcuts listed but never followed, key and
// credential names left out), search by name (limits, a newer search ending
// an older one, never into a link), thumbnails (the worker faked: memory
// only, online-only files skipped), previews of each kind (over 40 MP: the
// thumbnail), attaching through the app's own attach path (the preview's
// SHA-256, its checks and limits), Show in folder, and the log's lines. The
// file system is wrapped only to watch reads, make a file look online-only,
// and hold a folder's read until the test lets it go.

import { createHash } from 'node:crypto'
import {
  link,
  mkdir,
  readdir,
  rename,
  rmdir,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AttachResult } from '../src/shared/api'
import { PREVIEW_TEXT_CHARS, REFUSED, type ApprovedFolder } from '../src/shared/files'
import { photo } from './edit-fixtures'
import { pdf, utf16le } from './doc-fixtures'
import { makeTemp, removeTemp } from './helpers'

const fsHook = vi.hoisted(() => ({
  /** Paths whose file is opened (content read). */
  opened: [] as string[],
  /** Paths lstat() was called with. */
  looked: [] as string[],
  /** Paths that look online-only (no room taken on the disk). */
  online: new Set<string>(),
  /** The next readdir of a path ending with this waits (reached() first). */
  holdDir: null as null | { suffix: string; reached: () => void; release: Promise<void> },
  /** The next readdir of a path ending with `suffix`: `before` runs first, `after` once it's read. */
  aroundDir: null as null | {
    suffix: string
    before?: () => Promise<void>
    after?: () => Promise<void>
  },
  /** Runs before each lstat (the test's moment in between). */
  beforeLstat: null as null | ((p: string) => Promise<void>),
  /** Runs once a file is opened (the test's moment in between). */
  afterOpen: null as null | (() => void)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    open: (async (p: string, ...rest: unknown[]) => {
      fsHook.opened.push(String(p))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fh = await (real.open as any)(p, ...rest)
      fsHook.afterOpen?.()
      return fh
    }) as typeof real.open,
    lstat: (async (p: string, ...rest: unknown[]) => {
      fsHook.looked.push(String(p))
      await fsHook.beforeLstat?.(String(p))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const st = await (real.lstat as any)(p, ...rest)
      if (fsHook.online.has(String(p).toLowerCase()))
        st.blocks = typeof st.blocks === 'bigint' ? 0n : 0
      return st
    }) as typeof real.lstat,
    readdir: (async (p: string, ...rest: unknown[]) => {
      const h = fsHook.holdDir
      if (h && String(p).endsWith(h.suffix)) {
        fsHook.holdDir = null
        h.reached()
        await h.release
      }
      const around = fsHook.aroundDir && String(p).endsWith(fsHook.aroundDir.suffix)
      const a = around ? fsHook.aroundDir : null
      if (a) fsHook.aroundDir = null
      await a?.before?.()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const out = await (real.readdir as any)(p, ...rest)
      await a?.after?.()
      return out
    }) as typeof real.readdir
  }
})

const { realpath } = await import('node:fs/promises')
const { FileGuard } = await import('../src/main/files/guard')
const { AccessLog } = await import('../src/main/files/access-log')
const { FileExplorer } = await import('../src/main/files/explorer')
const { Database } = await import('../src/main/services/db')
const { UploadStore } = await import('../src/main/edits/uploads')
const { attachResult } = await import('../src/main/edits/attach-result')
const { pngChunk } = await import('../src/main/edits/png')

let root = ''
let art = ''
let data = ''
let folders: ApprovedFolder[] = []
/** The folders the AI may read (Phase 12b), as the folder store keeps them. */
let aiIds = new Set<string>()
let explorer: InstanceType<typeof FileExplorer>
let accessLog: InstanceType<typeof AccessLog>
let db: InstanceType<typeof Database>
let rendered: { bytes: number; mime: string; size: number }[] = []
let shown: string[] = []
let removeLocation = true
/** Runs as an attach starts copying the file in (the test's moment in between). */
let duringAttach: (() => void) | null = null
const ID = 'a1b2c3d4e5f60718'

const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex')

/** A PNG whose header says w × h (its pixels stay 16 × 12): enough for the size checks. */
function sized(w: number, h: number): Buffer {
  const base = photo(16, 12)
  const ihdr = Buffer.from(base.subarray(16, 29))
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  return Buffer.concat([base.subarray(0, 8), pngChunk('IHDR', ihdr), base.subarray(33)])
}

beforeEach(async () => {
  root = await realpath(await makeTemp('file-explorer'))
  art = join(root, 'Art')
  data = join(root, 'AppData', 'ImageStudio')
  for (const d of [art, join(art, 'Cards'), join(art, '.ssh'), join(root, 'Outside'), data])
    await mkdir(d, { recursive: true })
  await writeFile(join(art, 'fox.png'), photo(16, 12))
  await writeFile(join(art, 'gps.png'), photo(16, 12, { gps: true }))
  await writeFile(join(art, 'big 8k.png'), sized(7680, 7680))
  await writeFile(join(art, 'notes.md'), '# Card ideas\n- A fox at dawn\n')
  await writeFile(join(art, 'brief.pdf'), pdf(2))
  await writeFile(join(art, 'photo.heic'), 'not read')
  await writeFile(join(art, '.env'), 'KEY=secret')
  await writeFile(join(art, 'id_rsa'), 'PRIVATE')
  await writeFile(join(art, '.ssh', 'config'), 'Host x')
  await writeFile(join(art, 'Cards', 'card-fox.png'), photo(16, 12, { seed: 2 }))
  await writeFile(join(art, 'Old cards.lnk'), Buffer.alloc(76, 0x4c))
  await writeFile(join(root, 'Outside', 'fox outside.png'), photo(16, 12))
  await symlink(join(root, 'Outside'), join(art, 'Shared'), 'junction')
  const guard = new FileGuard({ dataDir: data, systemDirs: [], folders: () => folders })
  folders = [{ id: ID, name: 'Art', path: art, ...(await guard.checkPicked(art)), addedAt: 1 }]
  accessLog = new AccessLog(join(data, 'file-access-log.ndjson'), [data])
  db = new Database(data, [data])
  await db.load()
  const uploads = new UploadStore({ dataDir: data, db })
  rendered = []
  shown = []
  removeLocation = true
  fsHook.opened = []
  fsHook.looked = []
  aiIds = new Set()
  duringAttach = null
  fsHook.online.clear()
  fsHook.holdDir = null
  fsHook.aroundDir = null
  fsHook.beforeLstat = null
  fsHook.afterOpen = null
  explorer = new FileExplorer({
    guard,
    folders: {
      list: () => folders,
      // As the folder store does: out of the list, or null when it isn't there.
      remove: async (id: string) => {
        const folder = folders.find((f) => f.id === id)
        folders = folders.filter((f) => f.id !== id)
        return folder ? { folder, saved: true } : null
      },
      aiOn: (id: string) => aiIds.has(id) && folders.some((f) => f.id === id),
      aiNote: () => undefined,
      setAi: async (id: string, on: boolean) => {
        const folder = folders.find((f) => f.id === id)
        if (!folder) return null
        if (on) aiIds.add(id)
        else aiIds.delete(id)
        return { folder, saved: true }
      }
    } as never,
    log: accessLog,
    render: async (bytes, mime, size) => {
      rendered.push({ bytes: bytes.byteLength, mime, size })
      return new Uint8Array([1, 2, 3, size & 255])
    },
    attach: (bytes, name, documents) => {
      duringAttach?.()
      return attachResult(uploads, removeLocation, name, () => uploads.add(bytes, name, documents))
    },
    showInFolder: (p) => shown.push(p),
    chatTitle: (id) => (id === 's-1' ? 'Fox cards' : undefined)
  })
})

afterEach(async () => {
  fsHook.holdDir = null
  fsHook.aroundDir = null
  fsHook.beforeLstat = null
  fsHook.afterOpen = null
  // Lines still being written (a refusal is logged in the background): done before the folder goes.
  await accessLog.list()
  await db.flush()
  await removeTemp(root)
})

/**
 * Another folder (holding `fox other.png`, and `files`) takes Art's place
 * right after its status check (the guard's second look at it), so the walk
 * below it finds the other folder's names.
 */
async function replaceArtAfterItsCheck(files: Record<string, string | Buffer> = {}): Promise<void> {
  const other = join(root, 'Other art')
  await mkdir(other)
  await writeFile(join(other, 'fox other.png'), photo(16, 12))
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(other, name), bytes)
  let looks = 0
  fsHook.beforeLstat = async (p) => {
    if (p.toLowerCase() !== art.toLowerCase() || ++looks !== 2) return
    fsHook.beforeLstat = null
    await rename(art, `${art}-old`)
    await rename(other, art)
  }
}

const okList = async (names: string[] = []) => {
  const r = await explorer.list(ID, names)
  if (!r.ok) throw new Error(r.error)
  return r.listing
}

describe('removing a folder', () => {
  it('a second removal of the same folder is refused, and logged', async () => {
    expect(await explorer.remove(ID)).toEqual({
      ok: true,
      folder: { id: ID, name: 'Art' },
      saved: true
    })
    expect(await explorer.remove(ID)).toMatchObject({ ok: false, code: 'not-approved' })
    const lines = await accessLog.list()
    expect(lines.map((e) => [e.action, e.tried, e.code, e.folderId])).toEqual([
      ['refused', 'remove', 'not-approved', ID],
      ['remove', undefined, undefined, ID]
    ])
  })
})

describe('“The AI may read” (Phase 12b)', () => {
  it('shows on each folder, and each switch is a line in the log (a folder that isn’t approved: refused)', async () => {
    expect((await explorer.folders()).map((f) => [f.name, f.ai])).toEqual([['Art', false]])
    expect(await explorer.setAi(ID, true)).toMatchObject({
      ok: true,
      saved: true,
      folder: { ai: true }
    })
    expect((await explorer.folders())[0].ai).toBe(true)
    expect(await explorer.setAi(ID, false)).toMatchObject({ ok: true, folder: { ai: false } })
    expect(await explorer.setAi('0000000000000000', true)).toMatchObject({
      ok: false,
      code: 'not-approved'
    })
    const lines = await accessLog.list()
    expect(lines.map((e) => [e.by, e.action, e.tried, e.folderId])).toEqual([
      ['you', 'refused', 'switch', '0000000000000000'],
      ['you', 'ai-off', undefined, ID],
      ['you', 'ai-on', undefined, ID]
    ])
  })
})

describe('the AI’s read (Phase 12b)', () => {
  it('only in a folder the AI may read: off, nothing is opened, and the refusal is the AI’s line', async () => {
    const r = await explorer.readForAi(ID, ['notes.md'], ['text'])
    expect(r).toMatchObject({ ok: false, code: 'not-for-ai' })
    expect(fsHook.opened.filter((o) => o.startsWith(art))).toEqual([])
    expect((await accessLog.list())[0]).toMatchObject({
      by: 'ai',
      action: 'refused',
      tried: 'read',
      code: 'not-for-ai'
    })
    aiIds.add(ID)
    const ok = await explorer.readForAi(ID, ['notes.md'], ['text'])
    expect(ok.ok && Buffer.from(ok.bytes).toString('utf8')).toBe('# Card ideas\n- A fox at dawn\n')
  })

  it('never an online-only file (reading it would download it), a shortcut, or a kind it wasn’t asked for', async () => {
    aiIds.add(ID)
    // Online-only: more than 4 KB taking no room on the disk.
    await writeFile(join(art, 'cloud.txt'), 'x'.repeat(5000))
    fsHook.online.add(join(art, 'cloud.txt').toLowerCase())
    for (const [names, code] of [
      [['cloud.txt'], 'online-only'],
      [['Old cards.lnk'], 'shortcut'],
      [['fox.png'], 'ai-kind'],
      [['brief.pdf'], 'ai-kind']
    ] as const) {
      const r = await explorer.readForAi(ID, [...names], ['text'])
      expect(r, names[0]).toMatchObject({ ok: false, code })
    }
    expect(fsHook.opened.filter((o) => o.startsWith(art))).toEqual([])
  })

  it('never in or into a folder named like OneDrive’s (any letter case): list, search and read refuse it, and search doesn’t go in (round 2 of the review)', async () => {
    aiIds.add(ID)
    for (const d of ['OneDrive - Contoso', 'onedrive', 'Cards/OneDriveTemp'])
      await mkdir(join(art, d), { recursive: true })
    for (const d of ['OneDrive - Contoso', 'onedrive', 'Cards/OneDriveTemp'])
      await writeFile(join(art, d, 'fox synced.txt'), 'SYNCED')
    for (const names of [['OneDrive - Contoso'], ['onedrive'], ['Cards', 'OneDriveTemp']]) {
      expect(await explorer.list(ID, names, true), names.join('/')).toMatchObject({
        ok: false,
        code: 'ai-onedrive'
      })
      expect(await explorer.search(ID, names, 'fox', true)).toMatchObject({
        ok: false,
        code: 'ai-onedrive'
      })
      expect(await explorer.readForAi(ID, [...names, 'fox synced.txt'], ['text'])).toMatchObject({
        ok: false,
        code: 'ai-onedrive'
      })
    }
    // A search from the folder finds the rest, never a name inside them.
    const r = await explorer.search(ID, [], 'fox', true)
    const hits = r.ok ? r.result.hits.map((x) => x.names.join('/')) : []
    expect(hits).toContain('fox.png')
    expect(hits.filter((x) => /synced/.test(x))).toEqual([])
    // A file named so (not a folder) is read as any other.
    await writeFile(join(art, 'OneDrive notes.md'), 'Plain')
    expect(await explorer.readForAi(ID, ['OneDrive notes.md'], ['text'])).toMatchObject({
      ok: true
    })
    expect(fsHook.opened.filter((o) => /synced/.test(o))).toEqual([])
    expect((await accessLog.list()).filter((l) => l.code === 'ai-onedrive')).toHaveLength(9)
    // Yours (the Files page) still can.
    expect(await explorer.list(ID, ['onedrive'])).toMatchObject({ ok: true })
  })

  it('turned off while the file is looked up: it’s never opened', async () => {
    aiIds.add(ID)
    // The guard has found the file; "The AI may read" goes off before it's read.
    const guard = (explorer as unknown as { d: { guard: InstanceType<typeof FileGuard> } }).d.guard
    const resolve = guard.resolve.bind(guard)
    guard.resolve = (async (...args: Parameters<typeof resolve>) => {
      const r = await resolve(...args)
      aiIds.delete(ID)
      return r
    }) as typeof guard.resolve
    expect(await explorer.readForAi(ID, ['notes.md'], ['text'])).toMatchObject({
      ok: false,
      code: 'not-for-ai'
    })
    expect(fsHook.opened.filter((o) => o.startsWith(art))).toEqual([])
  })

  it('turned off while it reads: what it read is dropped', async () => {
    aiIds.add(ID)
    fsHook.afterOpen = () => {
      fsHook.afterOpen = null
      aiIds.delete(ID)
    }
    expect(await explorer.readForAi(ID, ['notes.md'], ['text'])).toMatchObject({
      ok: false,
      code: 'not-for-ai'
    })
  })
})

describe('listing', () => {
  it('lists kinds from lstat; links and shortcuts listed, keys and credentials left out', async () => {
    const l = await okList()
    const kinds = Object.fromEntries(l.entries.map((e) => [e.name, e.kind]))
    expect(kinds).toEqual({
      'big 8k.png': 'file',
      'brief.pdf': 'file',
      Cards: 'folder',
      'fox.png': 'file',
      'gps.png': 'file',
      'notes.md': 'file',
      'Old cards.lnk': 'shortcut',
      'photo.heic': 'file',
      Shared: 'link'
    })
    expect(l.hidden).toBe(3)
    expect(l.truncated).toBe(false)
    expect(l.entries.find((e) => e.name === 'fox.png')?.size).toBe(photo(16, 12).byteLength)
    // Nothing's content was read to list it.
    expect(fsHook.opened).toEqual([])
  })

  it('hides every name starting with .env, in any letter case: list, search, preview, attach', async () => {
    const names = ['.envrc', '.ENV-local.txt', '.env_prod.md', '.Environment.json']
    for (const n of names) await writeFile(join(art, n), 'SECRET=1')
    const l = await okList()
    expect(l.entries.filter((e) => /^\.env/i.test(e.name))).toEqual([])
    expect(l.hidden).toBe(3 + names.length)
    const found = await explorer.search(ID, [], 'env')
    expect(found.ok && found.result.hits).toEqual([])
    expect(await explorer.preview(ID, ['.ENV-local.txt'])).toMatchObject({
      ok: false,
      code: 'credential'
    })
    expect(await explorer.attach(ID, ['.env_prod.md'], sha('SECRET=1'), 's-1')).toMatchObject({
      ok: false,
      error: REFUSED.credential
    })
    expect(await explorer.thumb(ID, ['.envrc'], 256)).toBeNull()
    // None of them was opened (the access log's own file is).
    expect(fsHook.opened.filter((p) => p.startsWith(art))).toEqual([])
  })

  it('never lists through a link, and logs the refusal', async () => {
    const r = await explorer.list(ID, ['Shared'])
    expect(r).toMatchObject({ ok: false, code: 'link' })
    expect(await explorer.list(ID, ['.ssh'])).toMatchObject({ ok: false, code: 'credential' })
    expect(await explorer.list('ffffffffffffffff', [])).toMatchObject({
      ok: false,
      code: 'not-approved'
    })
    const lines = await accessLog.list()
    expect(lines.map((e) => [e.action, e.tried, e.code])).toEqual([
      ['refused', 'list', 'not-approved'],
      ['refused', 'list', 'credential'],
      ['refused', 'list', 'link']
    ])
  })

  it('refuses the listing when the folder became a link while it was read', async () => {
    let reached!: () => void
    const at = new Promise<void>((r) => (reached = r))
    let release!: () => void
    fsHook.holdDir = { suffix: 'Cards', reached, release: new Promise<void>((r) => (release = r)) }
    const listing = explorer.list(ID, ['Cards'])
    await at
    await rename(join(art, 'Cards'), join(art, 'Cards-old'))
    await symlink(join(root, 'Outside'), join(art, 'Cards'), 'junction')
    release()
    expect(await listing).toMatchObject({ ok: false, code: 'folder-changed' })
  })

  it('drops a listing whose folder was swapped while it was read, even for a plain folder again', async () => {
    // Cards is a junction to Outside while it's read, then a new plain folder:
    // its path checks pass again afterwards, its identity doesn't.
    fsHook.aroundDir = {
      suffix: 'Cards',
      before: async () => {
        await rename(join(art, 'Cards'), join(art, 'Cards-old'))
        await symlink(join(root, 'Outside'), join(art, 'Cards'), 'junction')
      },
      after: async () => {
        await rmdir(join(art, 'Cards'))
        await mkdir(join(art, 'Cards'))
      }
    }
    expect(await explorer.list(ID, ['Cards'])).toMatchObject({ ok: false, code: 'folder-changed' })
    const lines = await accessLog.list()
    expect(lines.map((e) => [e.tried, e.code])).toEqual([['list', 'folder-changed']])
    // The folder there now is listed as itself.
    expect((await okList(['Cards'])).entries).toEqual([])
  })
})

describe('search', () => {
  it('finds names in any letter case, below the folder, never through a link or a key', async () => {
    const r = await explorer.search(ID, [], 'FOX')
    expect(r.ok && r.result.hits.map((h) => h.names.join('/')).sort()).toEqual([
      'Cards/card-fox.png',
      'fox.png'
    ])
    const keys = await explorer.search(ID, [], 'ssh')
    expect(keys.ok && keys.result.hits).toEqual([])
    expect((await explorer.search(ID, [], '  ')).ok).toBe(true)
  })

  it('drops the whole search when a folder in it was swapped for a link while it was read', async () => {
    fsHook.aroundDir = {
      suffix: 'Cards',
      before: async () => {
        await rename(join(art, 'Cards'), join(art, 'Cards-old'))
        await symlink(join(root, 'Outside'), join(art, 'Cards'), 'junction')
      }
    }
    const r = await explorer.search(ID, [], 'fox')
    expect(r).toMatchObject({ ok: false, code: 'folder-changed' })
    expect(JSON.stringify(r)).not.toContain('fox outside')
  })

  it('drops a search whose approved folder was replaced as its names were walked', async () => {
    await replaceArtAfterItsCheck()
    const r = await explorer.search(ID, [], 'fox')
    expect(r).toMatchObject({ ok: false, code: 'paused' })
    expect(JSON.stringify(r)).not.toContain('fox other')
  })

  it('stops at the next step when the folder is removed: nothing more is read', async () => {
    // Removed while Cards (below the folder) is being read.
    fsHook.aroundDir = { suffix: 'Cards', before: async () => void (folders = []) }
    expect(await explorer.search(ID, [], 'fox')).toMatchObject({ ok: false, code: 'removed' })
    // No entry of Cards was looked at after that (its own names came back, unused).
    expect(fsHook.looked.filter((p) => p.startsWith(join(art, 'Cards') + sep))).toEqual([])
  })

  it('a search ended by a newer one returns nothing it found before', async () => {
    let reached!: () => void
    const at = new Promise<void>((r) => (reached = r))
    let release!: () => void
    fsHook.holdDir = { suffix: 'Cards', reached, release: new Promise<void>((r) => (release = r)) }
    // fox.png (at the top) is found before Cards is read.
    const first = explorer.search(ID, [], 'fox')
    await at
    await explorer.search(ID, [], 'notes')
    release()
    expect(await first).toEqual({
      ok: true,
      result: { hits: [], stopped: true, cancelled: true }
    })
  })

  it('stops at 500 results', async () => {
    await mkdir(join(art, 'Many'))
    for (let i = 0; i < 510; i++) await writeFile(join(art, 'Many', `fox-${i}.txt`), '')
    const r = await explorer.search(ID, ['Many'], 'fox')
    expect(r.ok && r.result.hits.length).toBe(500)
    expect(r.ok && r.result.stopped).toBe(true)
  })

  it('a newer search ends an older one', async () => {
    let reached!: () => void
    const at = new Promise<void>((r) => (reached = r))
    let release!: () => void
    fsHook.holdDir = { suffix: 'Cards', reached, release: new Promise<void>((r) => (release = r)) }
    const first = explorer.search(ID, ['Cards'], 'card')
    await at
    const second = await explorer.search(ID, [], 'notes')
    release()
    expect(second.ok && second.result.hits.map((h) => h.names.join('/'))).toEqual(['notes.md'])
    expect(await first).toMatchObject({ ok: true, result: { cancelled: true, hits: [] } })
  })
})

describe('thumbnails', () => {
  it('one waiting for its turn when the folder is removed is never read, and none is kept', async () => {
    // A guard that says when a file's check is done, and an explorer that
    // makes one thumbnail at a time, the first one held while it's made.
    class Watched extends FileGuard {
      done = new Map<string, () => void>()
      override async resolve(...a: Parameters<InstanceType<typeof FileGuard>['resolve']>) {
        const r = await super.resolve(...a)
        this.done.get(a[1].join('/'))?.()
        return r
      }
    }
    const guard = new Watched({ dataDir: data, systemDirs: [], folders: () => folders })
    let making!: () => void
    const madeStarted = new Promise<void>((r) => (making = r))
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const one = new FileExplorer({
      guard,
      folders: { list: () => folders } as never,
      log: accessLog,
      render: async () => {
        making()
        await held
        return new Uint8Array([1, 2, 3])
      },
      attach: () => Promise.reject(new Error('not here')),
      showInFolder: () => undefined,
      chatTitle: () => undefined,
      concurrency: 1
    })
    const first = one.thumb(ID, ['fox.png'], 256)
    await madeStarted
    let checked!: () => void
    const queued = new Promise<void>((r) => (checked = r))
    guard.done.set('Cards/card-fox.png', checked)
    const waiting = one.thumb(ID, ['Cards', 'card-fox.png'], 256)
    await queued
    // One turn of the event loop: its check done, it's waiting for the slot.
    await new Promise<void>((r) => setImmediate(r))
    fsHook.opened = []
    folders = []
    release()
    expect(await first).toBeNull()
    expect(await waiting).toBeNull()
    expect(fsHook.opened.filter((p) => p.startsWith(art))).toEqual([])
    // Dropped quietly: you removed the folder.
    expect(await accessLog.list()).toEqual([])
  })

  it('made by the worker from the file, kept in memory, made again when the file changes', async () => {
    const t = await explorer.thumb(ID, ['fox.png'], 256)
    expect(t).toEqual(new Uint8Array([1, 2, 3, 0]))
    expect(rendered).toEqual([{ bytes: photo(16, 12).byteLength, mime: 'image/png', size: 256 }])
    await explorer.thumb(ID, ['fox.png'], 256)
    expect(rendered).toHaveLength(1)
    await writeFile(join(art, 'fox.png'), photo(16, 12, { seed: 9 }))
    await explorer.thumb(ID, ['fox.png'], 256)
    expect(rendered).toHaveLength(2)
    expect(await explorer.thumb(ID, ['notes.md'], 256)).toBeNull()
    expect(await explorer.thumb(ID, ['Old cards.lnk'], 256)).toBeNull()
  })

  it('never for an online-only file unless asked', async () => {
    fsHook.online.add(join(art, 'fox.png').toLowerCase())
    await writeFile(join(art, 'fox.png'), Buffer.concat([photo(16, 12), Buffer.alloc(5000)]))
    expect(await explorer.thumb(ID, ['fox.png'], 256)).toBeNull()
    expect(fsHook.opened).toEqual([])
    expect(await explorer.thumb(ID, ['fox.png'], 256, true)).not.toBeNull()
  })

  it('a refused thumbnail is logged once', async () => {
    await link(join(art, 'fox.png'), join(root, 'Outside', 'fox-again.png'))
    expect(await explorer.thumb(ID, ['fox.png'], 256)).toBeNull()
    expect(await explorer.thumb(ID, ['fox.png'], 256)).toBeNull()
    expect((await accessLog.list()).map((e) => [e.tried, e.code])).toEqual([
      ['thumbnail', 'hard-link']
    ])
  })
})

describe('previews', () => {
  const preview = async (names: string[], force = false) => {
    const r = await explorer.preview(ID, names, force)
    if (!r.ok) throw new Error(r.error)
    return r.preview
  }

  it('an image up to 40 MP is the file itself, with its SHA-256', async () => {
    const p = await preview(['fox.png'])
    expect(p).toMatchObject({ kind: 'image', mime: 'image/png', width: 16, height: 12 })
    expect(p.kind === 'image' && Buffer.from(p.bytes)).toEqual(photo(16, 12))
    expect(p.kind === 'image' && p.sha256).toBe(sha(photo(16, 12)))
  })

  it('over 40 MP: no bytes, and its picture made from the same read as its SHA-256', async () => {
    // A thumbnail kept from earlier bytes (same size and date) is never what's shown.
    const big = join(art, 'big 8k.png')
    await explorer.thumb(ID, ['big 8k.png'], 512)
    const st = await stat(big)
    const again = sized(7680, 7680)
    again[again.length - 13] ^= 0xff // other bytes, the same length
    await writeFile(big, again)
    await utimes(big, st.atime, st.mtime)
    rendered = []
    const p = await preview(['big 8k.png'])
    expect(p).toMatchObject({ kind: 'large', width: 7680, height: 7680, sha256: sha(again) })
    expect('bytes' in p).toBe(false)
    // Made now, by the worker, from the bytes just read (512 px).
    expect(rendered).toEqual([{ bytes: again.byteLength, mime: 'image/png', size: 512 }])
    expect(p.kind === 'large' && [...(p.thumb ?? [])]).toEqual([1, 2, 3, 0])
  })

  it('a text file as the app reads it (UTF-8 or UTF-16), the first 256 KB', async () => {
    expect(await preview(['notes.md'])).toMatchObject({
      kind: 'text',
      text: '# Card ideas\n- A fox at dawn\n',
      cut: false
    })
    await writeFile(join(art, 'wide.txt'), utf16le('Héllo'))
    expect(await preview(['wide.txt'])).toMatchObject({ kind: 'text', text: 'Héllo' })
    await writeFile(join(art, 'long.txt'), 'x'.repeat(PREVIEW_TEXT_CHARS + 10))
    const long = await preview(['long.txt'])
    expect(long).toMatchObject({ kind: 'text', cut: true, chars: PREVIEW_TEXT_CHARS + 10 })
    expect(long.kind === 'text' && long.text.length).toBe(PREVIEW_TEXT_CHARS)
    await writeFile(join(art, 'binary.txt'), Buffer.from([0xff, 0xfe, 0x00, 0xd8]))
    expect(await preview(['binary.txt'])).toMatchObject({ kind: 'none' })
  })

  it('a PDF’s size only; too large, other kinds and shortcuts aren’t read', async () => {
    expect(await preview(['brief.pdf'])).toMatchObject({ kind: 'pdf', size: pdf(2).byteLength })
    await writeFile(join(art, 'fake.pdf'), 'not a pdf')
    expect(await preview(['fake.pdf'])).toMatchObject({ kind: 'none' })
    fsHook.opened = []
    await writeFile(join(art, 'huge.txt'), Buffer.alloc(1024 * 1024 + 1, 0x61))
    expect(await preview(['huge.txt'])).toMatchObject({ kind: 'none' })
    expect(await preview(['photo.heic'])).toMatchObject({ kind: 'none' })
    expect(await explorer.preview(ID, ['Old cards.lnk'])).toMatchObject({
      ok: false,
      code: 'shortcut'
    })
    expect(fsHook.opened).toEqual([])
  })

  it('an online-only file only when asked', async () => {
    fsHook.online.add(join(art, 'notes.md').toLowerCase())
    await writeFile(join(art, 'notes.md'), 'n'.repeat(5000))
    expect(await preview(['notes.md'])).toEqual({ kind: 'online', size: 5000 })
    expect(fsHook.opened).toEqual([])
    expect(await preview(['notes.md'], true)).toMatchObject({ kind: 'text', chars: 5000 })
  })

  // Nothing is read for these (only the file's details): the approved folder
  // is checked again all the same, so its replacement's file size never shows.
  it.each([
    ['another kind', 'fox other.heic', 'h'.repeat(4321), false],
    ['too large', 'fox other.txt', Buffer.alloc(1024 * 1024 + 7, 0x61), false],
    ['online-only', 'fox other.md', 'n'.repeat(5432), true]
  ] as const)(
    'details only (%s): refused when the approved folder was replaced as the names were walked',
    async (_, name, bytes, online) => {
      await replaceArtAfterItsCheck({ [name]: bytes })
      if (online) fsHook.online.add(join(art, name).toLowerCase())
      const r = await explorer.preview(ID, [name])
      expect(r).toMatchObject({ ok: false, code: 'paused' })
      expect(JSON.stringify(r)).not.toContain(String(bytes.length))
      expect(fsHook.opened).toEqual([])
    }
  )

  it('a preview shown is logged; listing and thumbnails aren’t', async () => {
    await okList()
    await explorer.thumb(ID, ['fox.png'], 256)
    await preview(['fox.png'])
    expect((await accessLog.list()).map((e) => [e.action, e.names])).toEqual([
      ['preview', ['fox.png']]
    ])
  })
})

describe('attach', () => {
  /** Every file in the app's uploads folder (its copies of attached files). */
  const uploaded = (): Promise<string[]> =>
    readdir(join(data, 'uploads'), { recursive: true }).catch(() => [] as string[])

  it('a folder removed while its file is read: refused, and nothing is copied in or kept', async () => {
    const p = await explorer.preview(ID, ['fox.png'])
    const sha256 = p.ok && 'sha256' in p.preview ? p.preview.sha256 : ''
    fsHook.afterOpen = () => void (folders = [])
    let copying = false
    duringAttach = () => void (copying = true)
    expect(await explorer.attach(ID, ['fox.png'], sha256, 's-1')).toMatchObject({
      ok: false,
      error: REFUSED.removed
    })
    expect(copying).toBe(false)
    expect(await uploaded()).toEqual([])
    expect(db.assets.list()).toEqual([])
    expect((await accessLog.list()).map((e) => [e.action, e.code])).toEqual([
      ['refused', 'removed'],
      ['preview', undefined]
    ])
  })

  it('a folder removed while its file is copied in: read while approved, so attached as usual', async () => {
    const p = await explorer.preview(ID, ['fox.png'])
    const sha256 = p.ok && 'sha256' in p.preview ? p.preview.sha256 : ''
    duringAttach = () => void (folders = [])
    const r = await explorer.attach(ID, ['fox.png'], sha256, 's-1')
    expect(r).toMatchObject({ ok: true, asset: { originalName: 'fox.png' } })
    expect(db.assets.list().map((a) => a.id)).toEqual([r.ok && r.asset.id])
    expect((await accessLog.list()).map((e) => e.action)).toEqual(['attach', 'preview'])
  })

  const attach = (names: string[], s: string, sid = 's-1'): Promise<AttachResult> =>
    explorer.attach(ID, names, s, sid)

  it('an image through the app’s attach path: a copy in the app, logged with the chat', async () => {
    const r = await attach(['fox.png'], sha(photo(16, 12)))
    expect(r).toMatchObject({ ok: true, asset: { source: 'upload', originalName: 'fox.png' } })
    expect(r.ok && r.asset.path.startsWith(join(data, 'uploads'))).toBe(true)
    const [line] = await accessLog.list()
    expect(line).toMatchObject({
      action: 'attach',
      names: ['fox.png'],
      bytes: photo(16, 12).byteLength,
      sha256: sha(photo(16, 12)),
      chat: 'Fox cards'
    })
  })

  it('a text file and a PDF to discuss; location found in an image goes by your setting', async () => {
    const md = await attach(['notes.md'], sha('# Card ideas\n- A fox at dawn\n'))
    expect(md).toMatchObject({ ok: true, doc: { kind: 'text' } })
    const p = await attach(['brief.pdf'], sha(pdf(2)))
    expect(p).toMatchObject({ ok: true, doc: { kind: 'pdf' } })
    const gps = await attach(['gps.png'], sha(photo(16, 12, { gps: true })))
    expect(gps.ok && gps.facts?.location).toBe(true)
    expect(gps.ok && gps.noLocation?.derivedFrom?.changes).toEqual(['no-location'])
  })

  it('a file that changed since its preview isn’t attached (nothing copied in)', async () => {
    const r = await attach(['fox.png'], sha('what the preview showed'))
    expect(r).toMatchObject({ ok: false, name: 'fox.png' })
    expect(!r.ok && r.error).toContain('changed since its preview')
    expect(db.assets.list()).toEqual([])
    expect((await accessLog.list())[0]).toMatchObject({ tried: 'attach', code: 'mismatch' })
  })

  it('the attach path’s own checks still apply (an image that isn’t one, other kinds)', async () => {
    await writeFile(join(art, 'really heic.png'), Buffer.from('....ftypheic'))
    const bad = await attach(['really heic.png'], sha(Buffer.from('....ftypheic')))
    expect(bad.ok).toBe(false)
    expect(await attach(['photo.heic'], sha('not read'))).toMatchObject({ ok: false })
    expect(await attach(['Old cards.lnk'], sha(Buffer.alloc(76, 0x4c)))).toMatchObject({
      ok: false
    })
    expect(db.assets.list()).toEqual([])
    // Each refusal is a line in the log: what was tried and why, never content.
    const lines = await accessLog.list()
    expect(lines.map((e) => [e.action, e.tried, e.code, e.names?.join('/')])).toEqual([
      ['refused', 'attach', 'shortcut', 'Old cards.lnk'],
      ['refused', 'attach', 'attach-check', 'photo.heic'],
      ['refused', 'attach', 'attach-check', 'really heic.png']
    ])
    expect(JSON.stringify(lines)).not.toContain('ftyp')
  })
})

describe('Show in folder', () => {
  it('selects the file or the folder (never opens it), logged; refused names aren’t shown', async () => {
    expect(await explorer.show(ID, ['Cards', 'card-fox.png'])).toEqual({ ok: true })
    expect(await explorer.show(ID, [])).toEqual({ ok: true })
    expect(await explorer.show(ID, ['.env'])).toMatchObject({ ok: false, code: 'credential' })
    expect(shown).toEqual([join(art, 'Cards', 'card-fox.png'), art])
    expect((await accessLog.list()).map((e) => e.action)).toEqual(['refused', 'show', 'show'])
  })

  it('refused when the approved folder was replaced as the names were walked', async () => {
    await replaceArtAfterItsCheck()
    expect(await explorer.show(ID, ['fox other.png'])).toMatchObject({ ok: false, code: 'paused' })
    expect(shown).toEqual([])
  })
})
