// The approved folders (file-access.json) and the file-access log (Phase 12a),
// in temp folders: adding and removing, the list's own rules (nesting, how
// many), a save that fails, a hand-edited file, and the log's lines, filter,
// trimming and clearing. Never a real folder of yours.

import { readFileSync } from 'node:fs'
import { lstat, mkdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { realpath } from 'node:fs/promises'
import { AccessLog, FILE_ACCESS_LOG } from '../src/main/files/access-log'
import { FileAccessError, FileGuard, identityOf } from '../src/main/files/guard'
import { FILE_ACCESS_FILE, FolderStore } from '../src/main/files/store'
import { makeTemp, removeTemp } from './helpers'

let root = ''
let data = ''
let guard: FileGuard
let store: FolderStore

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
    return 'ok'
  } catch (err) {
    if (err instanceof FileAccessError) return err.code
    throw err
  }
}

function newStore(now = () => 1000, oneDrive: string[] = []): FolderStore {
  const s: { store?: FolderStore } = {}
  guard = new FileGuard({
    dataDir: data,
    systemDirs: [join(root, 'Windows')],
    folders: () => s.store?.list() ?? []
  })
  s.store = new FolderStore(join(data, FILE_ACCESS_FILE), [data], guard, now, oneDrive)
  return s.store
}

beforeEach(async () => {
  root = await realpath(await makeTemp('file-store'))
  data = join(root, 'AppData', 'ImageStudio')
  for (const d of [data, join(root, 'Art', 'Cards'), join(root, 'Notes'), join(root, 'Windows')])
    await mkdir(d, { recursive: true })
  await writeFile(join(root, 'Art', 'Cards', 'fox.png'), 'png')
  store = newStore()
  await store.load()
})

afterEach(async () => {
  await store.idle()
  await removeTemp(root)
})

describe('approved folders', () => {
  it('adds a folder by its real path and identity, saved, and read back the same after a restart', async () => {
    const f = await store.add(join(root, 'Art'))
    const st = await lstat(join(root, 'Art'), { bigint: true })
    expect(f).toMatchObject({
      name: 'Art',
      path: join(root, 'Art'),
      real: join(root, 'Art'),
      volume: st.dev.toString(),
      fileId: st.ino.toString()
    })
    expect(f.id).toMatch(/^[0-9a-f]{16}$/)
    expect(store.list()).toEqual([f])
    const saved = JSON.parse(await readFile(join(data, FILE_ACCESS_FILE), 'utf8'))
    expect(saved).toEqual({ version: 1, folders: [f] })
    const again = newStore()
    await again.load()
    expect(again.list()).toEqual([f])
    // The guard reads the list as it is now.
    expect((await guard.resolve(f.id, ['Cards', 'fox.png'], 'file')).path).toBe(
      join(root, 'Art', 'Cards', 'fox.png')
    )
  })

  it('refuses a folder inside or around an approved one, the same one again, and a 21st', async () => {
    const art = await store.add(join(root, 'Art'))
    const inside = await store.add(join(root, 'Art', 'Cards')).catch((e: Error) => e)
    expect(inside).toBeInstanceOf(FileAccessError)
    expect((inside as FileAccessError).code).toBe('inside-approved')
    expect((inside as Error).message).toContain('Art')
    expect(await codeOf(store.add(join(root, 'Art')))).toBe('inside-approved')
    expect(await codeOf(store.add(join(root, 'ART')))).toBe('inside-approved')
    await store.remove(art.id)
    await store.add(join(root, 'Art', 'Cards'))
    expect(await codeOf(store.add(join(root, 'Art')))).toBe('around-approved')
    // At most 20.
    for (let i = 0; i < 19; i++) {
      await mkdir(join(root, 'Many', `F${i}`), { recursive: true })
      await store.add(join(root, 'Many', `F${i}`))
    }
    expect(store.list()).toHaveLength(20)
    expect(await codeOf(store.add(join(root, 'Notes')))).toBe('too-many')
  })

  it('passes on the guard’s refusals (the data folder, system folders, network paths)', async () => {
    expect(await codeOf(store.add(data))).toBe('data-folder')
    expect(await codeOf(store.add(root))).toBe('data-folder')
    expect(await codeOf(store.add(join(root, 'Windows')))).toBe('system')
    expect(await codeOf(store.add('\\\\server\\share\\x'))).toBe('network')
    expect(store.list()).toEqual([])
  })

  it('a removal takes effect at once; adding it again is a new approval (no Undo)', async () => {
    const art = await store.add(join(root, 'Art'))
    const removing = store.remove(art.id)
    // Refused before the removal is even written.
    expect(store.list()).toEqual([])
    expect(await codeOf(guard.resolve(art.id, [], 'folder'))).toBe('not-approved')
    expect(await removing).toEqual({ folder: art, saved: true })
    expect(JSON.parse(await readFile(join(data, FILE_ACCESS_FILE), 'utf8')).folders).toEqual([])
    // Added again (through the picker): a new id, checked again; the old one stays refused.
    const back = await store.add(art.path)
    expect(back.id).not.toBe(art.id)
    expect(await codeOf(guard.resolve(art.id, [], 'folder'))).toBe('not-approved')
    expect(await store.remove('nope')).toBeNull()
  })

  it('a removal whose save fails says so, stays removed, and is saved again (and when the app quits)', async () => {
    const art = await store.add(join(root, 'Art'))
    const file = join(data, FILE_ACCESS_FILE)
    // file-access.json can't be written now: a folder is in its place.
    await unlink(file)
    await mkdir(file)
    expect(await store.remove(art.id)).toEqual({ folder: art, saved: false })
    expect(store.list()).toEqual([])
    expect(await codeOf(guard.resolve(art.id, [], 'folder'))).toBe('not-approved')
    // Writable again: the save it retries (here, as the app quits) writes the removal.
    await rmdir(file)
    await store.flush()
    expect(JSON.parse(await readFile(file, 'utf8')).folders).toEqual([])
    const again = newStore()
    await again.load()
    expect(again.list()).toEqual([])
  })

  it('a removal not saved yet is saved by the retry it schedules', async () => {
    const art = await store.add(join(root, 'Art'))
    const file = join(data, FILE_ACCESS_FILE)
    await unlink(file)
    await mkdir(file)
    expect((await store.remove(art.id))?.saved).toBe(false)
    await rmdir(file)
    // The retry is scheduled: idle() runs it now instead of waiting.
    await store.idle()
    expect(JSON.parse(await readFile(file, 'utf8')).folders).toEqual([])
  })

  it('the quit writes nothing when nothing changed: a file unreadable at the start keeps its folders', async () => {
    const art = await store.add(join(root, 'Art'))
    const file = join(data, FILE_ACCESS_FILE)
    const before = await readFile(file, 'utf8')
    // At the next start file-access.json can't be read (a folder in its
    // place, as a lock would): the list in memory is empty.
    await rename(file, `${file}.aside`)
    await mkdir(file)
    const next = newStore()
    await next.load()
    expect(next.list()).toEqual([])
    // Readable again later; nothing changed meanwhile; the app quits.
    await rmdir(file)
    await rename(`${file}.aside`, file)
    await next.flush()
    await next.idle()
    expect(await readFile(file, 'utf8')).toBe(before)
    const after = newStore()
    await after.load()
    expect(after.list()).toEqual([art])
  })

  it('a folder whose save fails isn’t approved', async () => {
    // file-access.json can't be written: a folder is in its place.
    await mkdir(join(data, FILE_ACCESS_FILE))
    await expect(store.add(join(root, 'Art'))).rejects.toThrow()
    expect(store.list()).toEqual([])
  })

  it('an entry being saved isn’t approved until its save is done', async () => {
    // The store's own file store, watched as it saves.
    const inner = (
      store as unknown as {
        store: { flush(): Promise<void>; value: { folders: unknown[] } }
      }
    ).store
    const flush = inner.flush.bind(inner)
    let during: { listed: unknown[]; held: number } | undefined
    inner.flush = async () => {
      during ??= { listed: [...store.list()], held: inner.value.folders.length }
      return flush()
    }
    const f = await store.add(join(root, 'Art'))
    expect(during).toEqual({ listed: [], held: 1 })
    expect(store.list()).toEqual([f])
  })

  describe('“The AI may read” (Phase 12b)', () => {
    it('starts off; on is saved and read back after a restart; off at once; removing turns it off', async () => {
      const art = await store.add(join(root, 'Art'))
      const notes = await store.add(join(root, 'Notes'))
      const file = join(data, FILE_ACCESS_FILE)
      expect(store.aiOn(art.id)).toBe(false)
      expect(store.aiFolders()).toEqual([])
      // An approval's own entry is its generation in the guard: switching
      // never ends a listing or a preview under way.
      const r = await guard.resolve(art.id, ['Cards', 'fox.png'], 'file')
      expect(await store.setAi(art.id, true)).toEqual({ folder: art, saved: true })
      expect(store.aiOn(art.id)).toBe(true)
      expect(store.aiFolders()).toEqual([art])
      expect(store.list()[0]).toBe(art)
      expect(guard.stillApproved(r)).toBe(true)
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
        version: 1,
        folders: [art, notes],
        ai: [art.id]
      })
      const again = newStore()
      await again.load()
      expect(again.aiFolders().map((f) => f.id)).toEqual([art.id])
      // Off: at once, and saved.
      const off = store.setAi(art.id, false)
      expect(store.aiOn(art.id)).toBe(false)
      expect(await off).toEqual({ folder: art, saved: true })
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
        version: 1,
        folders: [art, notes]
      })
      // On again, then the folder removed: off; added again: a new approval, off.
      await store.setAi(art.id, true)
      await store.remove(art.id)
      expect(store.aiOn(art.id)).toBe(false)
      expect(JSON.parse(await readFile(file, 'utf8')).ai).toBeUndefined()
      const back = await store.add(join(root, 'Art'))
      expect(store.aiOn(back.id)).toBe(false)
      expect(await store.setAi('0000000000000000', true)).toBeNull()
    })

    it('on counts only once it’s saved: a save that fails leaves it off', async () => {
      const art = await store.add(join(root, 'Art'))
      const file = join(data, FILE_ACCESS_FILE)
      const inner = (store as unknown as { store: { flush(): Promise<void> } }).store
      const flush = inner.flush.bind(inner)
      let during: boolean | undefined
      inner.flush = async () => {
        during ??= store.aiOn(art.id)
        return flush()
      }
      await store.setAi(art.id, true)
      expect(during).toBe(false)
      expect(store.aiOn(art.id)).toBe(true)
      inner.flush = flush
      await store.setAi(art.id, false)
      // file-access.json can't be written: a folder is in its place.
      await unlink(file)
      await mkdir(file)
      await expect(store.setAi(art.id, true)).rejects.toThrow()
      expect(store.aiOn(art.id)).toBe(false)
      await rmdir(file)
    })

    it('never on for a folder in OneDrive (its folders, or a folder named like OneDrive’s on the path); one on at start is turned off, with a note', async () => {
      for (const d of ['OneDrive/Cards', 'OneDrive - Contoso/Work', 'Elsewhere/Synced'])
        await mkdir(join(root, d), { recursive: true })
      // Before: approved, and "The AI may read" on (as an older start left it).
      const synced = await store.add(join(root, 'Elsewhere', 'Synced'))
      const work = await store.add(join(root, 'OneDrive - Contoso', 'Work'))
      const art = await store.add(join(root, 'Art'))
      await store.setAi(art.id, true)
      await store.idle()
      const file = join(data, FILE_ACCESS_FILE)
      const saved = JSON.parse(await readFile(file, 'utf8')) as { ai: string[] }
      await writeFile(file, JSON.stringify({ ...saved, ai: [synced.id, work.id, art.id] }))
      // This PC's OneDrive is Elsewhere/Synced's parent (its environment variable).
      const again = newStore(() => 1000, [join(root, 'Elsewhere')])
      await again.load()
      expect(again.aiFolders().map((f) => f.id)).toEqual([art.id])
      for (const f of [synced, work]) {
        expect(again.aiOn(f.id)).toBe(false)
        expect(again.aiNote(f.id)).toMatch(
          /^“The AI may read” was turned off\. The AI can’t read a folder in OneDrive/
        )
        expect(await codeOf(again.setAi(f.id, true))).toBe('ai-onedrive')
        expect(again.aiOn(f.id)).toBe(false)
      }
      expect(again.aiNote(art.id)).toBeUndefined()
      // Written when the app quits: only the folder outside OneDrive is on.
      await again.flush()
      expect(JSON.parse(await readFile(file, 'utf8')).ai).toEqual([art.id])
      // One approved now in OneDrive: never on, with the note (not "turned off").
      const cards = await again.add(join(root, 'OneDrive', 'Cards'))
      expect(await codeOf(again.setAi(cards.id, true))).toBe('ai-onedrive')
      expect(again.aiNote(cards.id)).toMatch(/^The AI can’t read a folder in OneDrive/)
      await again.idle()
    })

    it('never on for a folder holding OneDrive’s own (an approved parent would reach it below; round 2 of the review)', async () => {
      await mkdir(join(root, 'Home', 'OneDrive', 'Cards'), { recursive: true })
      await mkdir(join(root, 'Docs'), { recursive: true })
      // This PC's OneDrive is Home/OneDrive (its environment variable).
      const again = newStore(() => 1000, [join(root, 'Home', 'OneDrive')])
      await again.load()
      const home = await again.add(join(root, 'Home'))
      const docs = await again.add(join(root, 'Docs'))
      expect(await codeOf(again.setAi(home.id, true))).toBe('ai-onedrive')
      expect(again.aiOn(home.id)).toBe(false)
      expect(again.aiNote(home.id)).toMatch(
        /^The AI can’t read a folder in OneDrive, one holding it/
      )
      // Beside it, not holding it: as before.
      await again.setAi(docs.id, true)
      expect(again.aiOn(docs.id)).toBe(true)
      await again.idle()
    })

    it('never on for a folder whose own name, or a folder’s on its path, starts with “OneDrive” (any letter case; round 3 of the review)', async () => {
      for (const d of ['OneDriveBackup', 'onedrive2', 'ONEDRIVE old/Cards'])
        await mkdir(join(root, d), { recursive: true })
      const backup = await store.add(join(root, 'OneDriveBackup'))
      const two = await store.add(join(root, 'onedrive2'))
      const cards = await store.add(join(root, 'ONEDRIVE old', 'Cards'))
      const art = await store.add(join(root, 'Art'))
      // The switch: never on (no OneDrive environment variable here: by the name alone).
      for (const f of [backup, two, cards]) {
        expect(await codeOf(store.setAi(f.id, true)), f.name).toBe('ai-onedrive')
        expect(store.aiOn(f.id)).toBe(false)
        expect(store.aiNote(f.id)).toMatch(/^The AI can’t read a folder in OneDrive/)
      }
      await store.setAi(art.id, true)
      await store.idle()
      // On from before (as an older start left it): turned off at start, and
      // every AI access (aiOn, through the explorer's aiAllowed) refuses it.
      const file = join(data, FILE_ACCESS_FILE)
      const saved = JSON.parse(await readFile(file, 'utf8')) as { ai: string[] }
      await writeFile(file, JSON.stringify({ ...saved, ai: [backup.id, two.id, cards.id, art.id] }))
      const again = newStore()
      await again.load()
      expect(again.aiFolders().map((f) => f.id)).toEqual([art.id])
      for (const f of [backup, two, cards]) {
        expect(again.aiOn(f.id), f.name).toBe(false)
        expect(again.aiNote(f.id)).toMatch(/^“The AI may read” was turned off\./)
      }
      await again.idle()
    })

    it('off whose save fails says so, stays off, and is saved again when the app quits', async () => {
      const art = await store.add(join(root, 'Art'))
      await store.setAi(art.id, true)
      const file = join(data, FILE_ACCESS_FILE)
      await unlink(file)
      await mkdir(file)
      expect(await store.setAi(art.id, false)).toEqual({ folder: art, saved: false })
      expect(store.aiOn(art.id)).toBe(false)
      await rmdir(file)
      await store.flush()
      expect(JSON.parse(await readFile(file, 'utf8')).ai).toBeUndefined()
    })

    it('a hand-edited list keeps only ids of approved folders, once each', async () => {
      const art = await store.add(join(root, 'Art'))
      const file = join(data, FILE_ACCESS_FILE)
      const saved = JSON.parse(await readFile(file, 'utf8'))
      await writeFile(
        file,
        JSON.stringify({ ...saved, ai: [art.id, art.id, 'ffffffffffffffff', 3, null] })
      )
      const again = newStore()
      await again.load()
      expect(again.aiFolders()).toEqual([art])
      expect(again.aiOn('ffffffffffffffff')).toBe(false)
    })
  })

  it('a hand-edited file can’t approve what the app wouldn’t', async () => {
    const good = {
      id: '0123456789abcdef',
      name: 'Art',
      path: join(root, 'Art'),
      real: join(root, 'Art'),
      ...identityOf(await lstat(join(root, 'Art'), { bigint: true })),
      addedAt: 1
    }
    const entries = [
      good,
      { ...good, id: '1123456789abcdef', name: 'Cards', real: join(root, 'Art', 'Cards') },
      { ...good, id: '2123456789abcdef', name: 'Data', real: data },
      { ...good, id: '3123456789abcdef', name: 'Windows', real: join(root, 'Windows') },
      { ...good, id: '4123456789abcdef', name: 'Share', real: '\\\\server\\share' },
      { ...good, id: '5123456789abcdef', name: 'C', real: 'C:\\' },
      { ...good, id: 'not-an-id', name: 'Notes', real: join(root, 'Notes') },
      { ...good, id: '0123456789abcdef', name: 'Again', real: join(root, 'Notes') },
      // Saved without its identity (volume and file id): left out.
      { ...good, id: '6123456789abcdef', name: 'Notes', real: join(root, 'Notes'), fileId: '' }
    ]
    await writeFile(join(data, FILE_ACCESS_FILE), JSON.stringify({ version: 1, folders: entries }))
    const s = newStore()
    await s.load()
    expect(s.list()).toEqual([good])
  })
})

describe('the access log', () => {
  let now = Date.UTC(2026, 11, 17)
  let logFile = ''
  let accessLog: AccessLog
  beforeEach(() => {
    now = Date.UTC(2026, 11, 17)
    logFile = join(data, FILE_ACCESS_LOG)
    accessLog = new AccessLog(logFile, [data], () => now)
  })

  it('writes a line per event, newest first, with a filter; never content', async () => {
    await accessLog.add({ action: 'approve', folderId: 'a', folder: 'Art', path: 'C:\\Art' })
    now += 1
    await accessLog.add({ action: 'preview', folderId: 'a', folder: 'Art', names: ['fox.png'] })
    now += 1
    await accessLog.add({
      action: 'refused',
      folderId: 'b',
      folder: 'Notes',
      names: ['.env'],
      tried: 'preview',
      code: 'credential'
    })
    const all = await accessLog.list()
    expect(all.map((e) => e.action)).toEqual(['refused', 'preview', 'approve'])
    expect(all.every((e) => e.by === 'you')).toBe(true)
    expect((await accessLog.list({ folderId: 'a' })).map((e) => e.action)).toEqual([
      'preview',
      'approve'
    ])
    expect((await accessLog.list({ refusedOnly: true })).map((e) => e.code)).toEqual(['credential'])
    expect(await accessLog.list({ limit: 1 })).toHaveLength(1)
  })

  it('keeps 90 days and at most 10,000 lines, and skips lines it didn’t write', async () => {
    const day = 24 * 60 * 60 * 1000
    const old = { t: now - 91 * day, by: 'you', action: 'preview' }
    const lines = [
      JSON.stringify(old),
      '{"not":"a line"}',
      'torn',
      ...Array.from({ length: 10_001 }, (_, i) =>
        JSON.stringify({ t: now - day + i, by: 'you', action: 'show' })
      )
    ]
    await writeFile(logFile, lines.join('\n') + '\n')
    await accessLog.trim()
    const rows = (await readFile(logFile, 'utf8')).trim().split('\n')
    expect(rows).toHaveLength(10_000)
    expect(JSON.parse(rows[0]).t).toBe(now - day + 1)
    // Nothing to drop: the file isn't written again.
    const before = await readFile(logFile, 'utf8')
    await accessLog.trim()
    expect(await readFile(logFile, 'utf8')).toBe(before)
  })

  it('never lists a line older than 90 days, trimmed yet or not, and lists only lines it wrote', async () => {
    const day = 24 * 60 * 60 * 1000
    await writeFile(
      logFile,
      [
        { t: now - 91 * day, by: 'you', action: 'preview' },
        { t: now - 89 * day, by: 'you', action: 'show' },
        { t: now, by: 'someone', action: 'show' },
        { t: now, by: 'you', action: 'delete' },
        { t: 'soon', by: 'you', action: 'show' }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n'
    )
    // Not trimmed yet: the old line is still in the file, never listed.
    expect((await accessLog.list()).map((e) => e.t)).toEqual([now - 89 * day])
    // A line passes 90 days while the app runs: no longer listed.
    now += 2 * day
    expect(await accessLog.list()).toEqual([])
    now -= 2 * day
    await accessLog.trim()
    expect((await readFile(logFile, 'utf8')).trim().split('\n')).toHaveLength(1)
    expect((await accessLog.list()).map((e) => e.t)).toEqual([now - 89 * day])
  })

  it('never holds more than 10,000 lines after a line is added', async () => {
    const day = 24 * 60 * 60 * 1000
    const full = Array.from({ length: 10_000 }, (_, i) =>
      JSON.stringify({ t: now - day + i, by: 'you', action: 'show' })
    )
    const lineCount = async (): Promise<number> =>
      (await readFile(logFile, 'utf8')).trim().split('\n').length
    // Full when the app starts (trimmed, nothing to drop), then a line: the oldest go.
    await writeFile(logFile, full.join('\n') + '\n')
    await accessLog.trim()
    await accessLog.add({ action: 'preview', folderId: 'a', names: ['fox.png'] })
    expect(await lineCount()).toBeLessThanOrEqual(10_000)
    expect((await accessLog.list({ limit: 1 }))[0].action).toBe('preview')
    // Full, and never trimmed by this run (no start): the first line trims too.
    await writeFile(logFile, full.join('\n') + '\n')
    const fresh = new AccessLog(logFile, [data], () => now)
    await fresh.add({ action: 'show', folderId: 'b' })
    expect(await lineCount()).toBeLessThanOrEqual(10_000)
    expect((await fresh.list({ limit: 1 }))[0].folderId).toBe('b')
  })

  it('says when a line is written or the log is cleared, once it’s on disk (1.12.1)', async () => {
    const seen: number[] = []
    const off = accessLog.onChange(() => void seen.push(readFileSync(logFile, 'utf8').length))
    await accessLog.add({ action: 'show', folderId: 'a', folder: 'Art', names: ['fox.png'] })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBeGreaterThan(0)
    await accessLog.clear()
    expect(seen).toEqual([seen[0], 0])
    off()
    await accessLog.add({ action: 'show', folderId: 'a' })
    expect(seen).toHaveLength(2)
  })

  it('clears (after you confirm, in the window)', async () => {
    await accessLog.add({ action: 'show', folderId: 'a', folder: 'Art', names: ['fox.png'] })
    await accessLog.clear()
    expect(await accessLog.list()).toEqual([])
    expect(await readFile(logFile, 'utf8')).toBe('')
  })

  it('a line that can’t be written doesn’t throw', async () => {
    await mkdir(logFile)
    await expect(accessLog.add({ action: 'show' })).resolves.toBeUndefined()
  })
})
