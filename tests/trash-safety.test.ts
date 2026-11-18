// The Trash's safety (PR #1 review): a `.trash` junction can't lead a move or
// a delete outside the library, and a failure or crash in the middle of an
// operation leaves everything as it was (or finishes a confirmed delete).

import {
  link as hardLink,
  mkdir,
  readFile,
  rename,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UnsafeWriteError } from '../src/main/core/safe-paths'
import { Database } from '../src/main/services/db'
import {
  copyMove,
  JOURNAL_FILE,
  moveNoOverwrite,
  reachability,
  sameContent,
  sameFile,
  TrashBlockedError,
  TrashService,
  WontOverwriteError,
  type Journal,
  type TrashOptions
} from '../src/main/services/trash'
import { makeTemp, removeTemp } from './helpers'

let dir: string
let outside: string
let data: string
let library: string
let img: string

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false
  )

async function open(
  extra: Partial<TrashOptions> = {}
): Promise<{ db: Database; trash: TrashService }> {
  const db = new Database(data, [data, library])
  await db.load()
  const trash = new TrashService({
    path: join(data, 'trash.json'),
    roots: () => [data, library],
    db,
    libraryDir: () => library,
    ...extra
  })
  await trash.load()
  return { db, trash }
}

/**
 * A junction (Windows) or a directory link elsewhere; false if links can't be
 * made here (those tests then pass without running). In CI that's a failure:
 * the runner can make them, and skipped safety tests would look like a pass.
 */
async function link(target: string, at: string): Promise<boolean> {
  try {
    await symlink(target, at, 'junction')
    return true
  } catch (err) {
    if (process.env.CI) throw err
    return false
  }
}

/**
 * Put the library on a "drive" that can be disconnected: the library folder
 * becomes a junction to a folder elsewhere (like a mount point). Disconnecting
 * moves that folder away, so the junction leads nowhere, as when its volume
 * isn't there; connecting moves it back. Null if junctions can't be made here.
 */
async function removableLibrary(): Promise<{
  disconnect(): Promise<void>
  connect(): Promise<void>
} | null> {
  const volume = join(outside, 'volume')
  const away = join(outside, 'volume-away')
  await rename(library, volume)
  if (!(await link(volume, library))) {
    await rename(volume, library)
    return null
  }
  return {
    disconnect: () => rename(volume, away),
    connect: () => rename(away, volume)
  }
}

beforeEach(async () => {
  dir = await makeTemp('trash-safety')
  outside = await makeTemp('trash-outside')
  data = join(dir, 'data')
  library = join(dir, 'library')
  await mkdir(data, { recursive: true })
  await mkdir(join(library, 'Brand kit'), { recursive: true })
  img = join(library, 'Brand kit', 'fox_1.png')
  await writeFile(img, 'PNGDATA')
  const db = new Database(data, [data, library])
  await db.load()
  db.assets.put({ id: 'a1', path: img, name: 'Fox', format: 'png', createdAt: 1 })
  db.sessions.put({
    id: 's1',
    title: 'Fox',
    projectId: null,
    createdAt: 1,
    updatedAt: 1,
    messageCount: 1
  })
  await db.flush()
})

afterEach(async () => {
  await removeTemp(dir)
  await removeTemp(outside)
})

/** The identity the app records for a file it created. */
const idOf = async (p: string): Promise<{ dev: string; ino: string }> => {
  const st = await stat(p, { bigint: true })
  return { dev: String(st.dev), ino: String(st.ino) }
}

describe('links', () => {
  it('a .trash junction leading outside the library: nothing moves', async () => {
    if (!(await link(outside, join(library, '.trash')))) return
    const { db, trash } = await open()
    await expect(trash.trash('image', 'a1')).rejects.toThrow(UnsafeWriteError)
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(db.assets.get('a1')).toBeDefined()
    expect(trash.list()).toHaveLength(0)
    expect(await exists(join(data, JOURNAL_FILE))).toBe(false)
  })

  it('a .trash swapped for a junction later: deleting for good and restoring touch nothing outside', async () => {
    const { trash } = await open()
    const item = await trash.trash('image', 'a1')
    // Someone moves the Trash folder out and leaves a junction to it.
    const moved = join(outside, 'trash')
    await rename(join(library, '.trash'), moved)
    if (!(await link(moved, join(library, '.trash')))) return
    const outsideFile = join(moved, item.id, 'fox_1.png')
    await expect(trash.restore([item.id])).rejects.toThrow(UnsafeWriteError)
    const p = await trash.prepareDelete([item.id])
    // Refused, and reported (it stays in the Trash): never a silent "nothing happened".
    expect(await trash.deleteForever(p.token)).toEqual({
      deleted: 0,
      unavailable: [],
      failed: [item.label]
    })
    expect(await readFile(outsideFile, 'utf8')).toBe('PNGDATA')
    expect(trash.list()).toHaveLength(1)
  })
})

describe('failures in the middle', () => {
  it('moving to the Trash fails before it’s saved: the file and record are put back', async () => {
    const { db, trash } = await open({
      beforeCommit: (op) => {
        if (op === 'trash') throw new Error('disk full')
      }
    })
    await expect(trash.trash('image', 'a1')).rejects.toThrow('disk full')
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(db.assets.get('a1')?.path).toBe(img)
    expect(trash.list()).toHaveLength(0)
    expect(await exists(join(data, JOURNAL_FILE))).toBe(false)
    // And on disk, as a restart would read it.
    const again = await open()
    expect(again.db.assets.get('a1')).toBeDefined()
    expect(again.trash.list()).toHaveLength(0)
  })

  it('restoring fails before it’s saved: the file goes back into the Trash', async () => {
    let fail = false
    const { db, trash } = await open({
      beforeCommit: (op) => {
        if (fail && op === 'restore') throw new Error('disk full')
      }
    })
    const item = await trash.trash('image', 'a1')
    fail = true
    await expect(trash.restore([item.id])).rejects.toThrow('disk full')
    expect(await readFile(item.files[0].to, 'utf8')).toBe('PNGDATA')
    expect(await exists(img)).toBe(false)
    expect(db.assets.get('a1')).toBeUndefined()
    expect(trash.list().map((i) => i.id)).toEqual([item.id])
  })
})

describe('recovery after a crash', () => {
  it('an interrupted move to the Trash is undone at the next start', async () => {
    // The state a crash leaves: journal written, file moved, records already saved without it.
    const { db, trash } = await open()
    const item = await trash.trash('image', 'a1')
    await trash.flush()
    const journal: Journal = {
      op: 'trash',
      item: { ...item, trashRoot: join(library, '.trash') },
      at: 1
    }
    await writeFile(join(data, JOURNAL_FILE), JSON.stringify(journal))
    void db
    const after = await open()
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(after.db.assets.get('a1')).toBeDefined()
    expect(after.trash.list()).toHaveLength(0)
    expect(await exists(join(data, JOURNAL_FILE))).toBe(false)
  })

  it('an interrupted restore is undone at the next start', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    // Crash state: file back in the library, record saved, item still in the Trash list.
    await rename(item.files[0].to, img)
    first.db.assets.put(item.entries[0].record as never)
    await first.db.flush()
    const journal: Journal = {
      op: 'restore',
      item: { ...item, trashRoot: join(library, '.trash') },
      moves: [{ from: item.files[0].to, to: img }],
      at: 1
    }
    await writeFile(join(data, JOURNAL_FILE), JSON.stringify(journal))
    const after = await open()
    expect(await readFile(item.files[0].to, 'utf8')).toBe('PNGDATA')
    expect(await exists(img)).toBe(false)
    expect(after.db.assets.get('a1')).toBeUndefined()
    expect(after.trash.list().map((i) => i.id)).toEqual([item.id])
  })

  it('an interrupted delete for good (already confirmed) is finished at the next start', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await writeFile(
      join(data, JOURNAL_FILE),
      JSON.stringify({ op: 'delete', ids: [item.id], at: 1 })
    )
    const after = await open()
    expect(await exists(item.files[0].to)).toBe(false)
    expect(after.trash.list()).toHaveLength(0)
  })
})

describe('one at a time', () => {
  it('operations started together run one after another', async () => {
    const { db, trash } = await open()
    await Promise.all([trash.trash('image', 'a1'), trash.trash('session', 's1')])
    expect(trash.list()).toHaveLength(2)
    expect(db.assets.list()).toHaveLength(0)
    expect(await exists(join(data, JOURNAL_FILE))).toBe(false)
  })
})

describe('second review', () => {
  it('a journal that can’t be recovered blocks every Trash operation, and is never replaced', async () => {
    let failCommit = true
    let failRecover = true
    const { trash } = await open({
      beforeCommit: () => {
        if (failCommit) throw new Error('disk error')
      },
      beforeRecover: () => {
        if (failRecover) throw new Error('disk still failing')
      }
    })
    // The in-process rollback also fails: the journal is all that's left.
    const realRecover = (trash as unknown as { recover: (j: Journal) => Promise<void> }).recover
    ;(trash as unknown as { recover: (j: Journal) => Promise<void> }).recover = async () => {
      throw new Error('rollback failed')
    }
    await expect(trash.trash('image', 'a1')).rejects.toThrow('disk error')
    ;(trash as unknown as { recover: typeof realRecover }).recover = realRecover
    const journal = await readFile(join(data, JOURNAL_FILE), 'utf8')
    expect(JSON.parse(journal).op).toBe('trash')
    // Another operation is refused while the journal can't be recovered…
    await expect(trash.trash('session', 's1')).rejects.toThrow(TrashBlockedError)
    expect(await readFile(join(data, JOURNAL_FILE), 'utf8')).toBe(journal)
    // …and once recovery works, it runs first, then the new operation.
    failRecover = false
    failCommit = false
    await trash.trash('session', 's1')
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(trash.list().map((i) => i.label)).toEqual(['Chat “Fox”'])
    expect(await exists(join(data, JOURNAL_FILE))).toBe(false)
  })

  it('undoing a move to the Trash keeps the image when its old name was taken meanwhile', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    // After the crash, another file appears under the old name.
    await writeFile(img, 'SOMEONE ELSE')
    const journal: Journal = {
      op: 'trash',
      item: { ...item, trashRoot: join(library, '.trash') },
      at: 1
    }
    await writeFile(join(data, JOURNAL_FILE), JSON.stringify(journal))
    const after = await open()
    const renamed = join(library, 'Brand kit', 'fox_1 (2).png')
    expect(await readFile(img, 'utf8')).toBe('SOMEONE ELSE')
    expect(await readFile(renamed, 'utf8')).toBe('PNGDATA')
    expect(after.db.assets.get('a1')?.path).toBe(renamed)
    expect(after.trash.list()).toHaveLength(0)
  })

  it('a move interrupted after linking (one file, two names) is undone without losing it', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    // Crash state: the file has both names.
    await hardLink(item.files[0].to, img).catch(() => undefined)
    if (!(await sameFile(img, item.files[0].to))) return // no hard links on this drive
    const journal: Journal = {
      op: 'trash',
      item: { ...item, trashRoot: join(library, '.trash') },
      at: 1
    }
    await writeFile(join(data, JOURNAL_FILE), JSON.stringify(journal))
    const after = await open()
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(await exists(item.files[0].to)).toBe(false)
    expect(after.db.assets.get('a1')?.path).toBe(img)
  })

  it('moves refuse an existing target atomically, touching neither file', async () => {
    const other = join(library, 'Brand kit', 'other.png')
    await writeFile(other, 'OTHER')
    await expect(moveNoOverwrite(img, other)).rejects.toThrow(WontOverwriteError)
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(await readFile(other, 'utf8')).toBe('OTHER')
  })
})

describe('third review', () => {
  const journalFor = (
    item: Awaited<ReturnType<TrashService['trash']>>,
    extra: object = {}
  ): Journal =>
    ({
      op: 'trash',
      item: { ...item, trashRoot: join(library, '.trash') },
      at: 1,
      ...extra
    }) as Journal

  it('a second interruption keeps the new name recovery chose (saved before moving)', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    // Crash state: another file took the old name; recovery chose “fox_1 (2).png”,
    // saved it, moved the image there, and stopped before saving the records.
    const renamed = join(library, 'Brand kit', 'fox_1 (2).png')
    await writeFile(img, 'SOMEONE ELSE')
    await rename(item.files[0].to, renamed)
    await writeFile(
      join(data, JOURNAL_FILE),
      JSON.stringify(journalFor(item, { placed: { [img]: renamed } }))
    )
    const after = await open()
    expect(after.db.assets.get('a1')?.path).toBe(renamed)
    expect(await readFile(renamed, 'utf8')).toBe('PNGDATA')
    expect(await readFile(img, 'utf8')).toBe('SOMEONE ELSE')
  })

  it('a copy into the Trash that never finished is dropped; the intact original stays the image', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    // Crash state (drive without hard links): original intact, a partial copy the app made.
    await rename(item.files[0].to, img)
    await writeFile(item.files[0].to, 'PNG') // truncated
    const mark = { state: 'copying', ...(await idOf(item.files[0].to)) }
    await writeFile(
      join(data, JOURNAL_FILE),
      JSON.stringify(journalFor(item, { copies: { [item.files[0].to]: mark } }))
    )
    const after = await open()
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(await exists(item.files[0].to)).toBe(false)
    expect(await exists(join(library, 'Brand kit', 'fox_1 (2).png'))).toBe(false)
    expect(after.db.assets.get('a1')?.path).toBe(img)
  })

  it('a finished copy with the same bytes is a duplicate of the intact original', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    await writeFile(img, 'PNGDATA')
    const mark = { state: 'copied', ...(await idOf(item.files[0].to)) }
    await writeFile(
      join(data, JOURNAL_FILE),
      JSON.stringify(journalFor(item, { copies: { [item.files[0].to]: mark } }))
    )
    const after = await open()
    expect(await exists(item.files[0].to)).toBe(false)
    expect(after.db.assets.get('a1')?.path).toBe(img)
  })

  it('the copy-based move records each step (with the new file’s identity) before the next', async () => {
    const dest = join(library, 'Brand kit', 'copy.png')
    const marks: string[] = []
    await copyMove(img, dest, async (m) => {
      marks.push(`${m?.state}:${m?.ino ? 'id' : '-'}:${await exists(img)}`)
    })
    expect(marks).toEqual(['creating:-:true', 'copying:id:true', 'copied:id:true'])
    expect(await exists(img)).toBe(false)
    expect(await readFile(dest, 'utf8')).toBe('PNGDATA')
    expect(await sameContent(dest, dest)).toBe(true)
  })
})

describe('fourth review', () => {
  const restoreJournal = (
    item: Awaited<ReturnType<TrashService['trash']>>,
    target: string,
    extra: object
  ): Journal =>
    ({
      op: 'restore',
      item: { ...item, trashRoot: join(library, '.trash') },
      moves: [{ from: item.files[0].to, to: target }],
      at: 1,
      ...extra
    }) as Journal

  it('a copy that met someone else’s file never deletes it (the mark is withdrawn)', async () => {
    const theirs = join(library, 'Brand kit', 'theirs.png')
    await writeFile(theirs, 'THEIRS')
    const marks: (string | null)[] = []
    await expect(
      copyMove(img, theirs, async (m) => {
        marks.push(m ? m.state : null)
      })
    ).rejects.toThrow(WontOverwriteError)
    expect(marks).toEqual(['creating', null])
    expect(await readFile(theirs, 'utf8')).toBe('THEIRS')
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
  })

  it('recovery never deletes a destination it can’t prove it made', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    // An interrupted restore whose target was someone else's file: a "creating"
    // mark (no identity), or a "copying" mark whose identity isn't that file's.
    const theirs = join(library, 'Brand kit', 'theirs.png')
    for (const mark of [{ state: 'creating' }, { state: 'copying', dev: '1', ino: '12345' }]) {
      await writeFile(theirs, 'THEIRS')
      await writeFile(
        join(data, JOURNAL_FILE),
        JSON.stringify(restoreJournal(item, theirs, { copies: { [theirs]: mark } }))
      )
      const after = await open()
      expect(await readFile(theirs, 'utf8')).toBe('THEIRS')
      expect(await readFile(item.files[0].to, 'utf8')).toBe('PNGDATA')
      expect(after.trash.list().map((i) => i.id)).toEqual([item.id])
    }
  })

  it('a stale “copying” mark whose source is gone never costs the only copy', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    // The journal still says copying, but the source was removed: the Trash's
    // file is the only copy, and recovery brings it back.
    const mark = { state: 'copying', ...(await idOf(item.files[0].to)) }
    await writeFile(
      join(data, JOURNAL_FILE),
      JSON.stringify({
        op: 'trash',
        item: { ...item, trashRoot: join(library, '.trash') },
        at: 1,
        copies: { [item.files[0].to]: mark }
      })
    )
    const after = await open()
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(after.db.assets.get('a1')?.path).toBe(img)
  })

  it('an item on a disconnected drive stays in the Trash when restored or deleted, and says so', async () => {
    const drive = await removableLibrary()
    if (!drive) return
    const { db, trash } = await open()
    const item = await trash.trash('image', 'a1')
    await drive.disconnect()
    const r = await trash.restore([item.id])
    expect(r).toEqual({ restored: 0, renamed: [], unavailable: [item.label] })
    expect(trash.list().map((i) => i.id)).toEqual([item.id])
    expect(db.assets.get('a1')).toBeUndefined()
    const p = await trash.prepareDelete([item.id])
    expect(await trash.deleteForever(p.token)).toEqual({
      deleted: 0,
      unavailable: [item.label],
      failed: []
    })
    expect(trash.list()).toHaveLength(1)
    // The drive is back: restoring works.
    await drive.connect()
    expect((await trash.restore([item.id])).restored).toBe(1)
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
  })

  it('deleting for good an item whose library folder was deleted (its drive is here) removes the entry, and nothing else', async () => {
    const { trash } = await open()
    const item = await trash.trash('image', 'a1')
    // The folder is gone from where it was (here: moved elsewhere, to check nothing there is touched).
    const moved = join(outside, 'deleted-library')
    await rename(library, moved)
    const p = await trash.prepareDelete([item.id])
    expect(await trash.deleteForever(p.token)).toEqual({ deleted: 1, unavailable: [], failed: [] })
    expect(trash.list()).toHaveLength(0)
    expect(await readFile(join(moved, '.trash', item.id, 'fox_1.png'), 'utf8')).toBe('PNGDATA')
  })
})

describe('a disconnected drive during recovery', () => {
  const asJournal = (j: object): string => JSON.stringify(j)
  const trashJournal = (item: Awaited<ReturnType<TrashService['trash']>>): string =>
    asJournal({ op: 'trash', item: { ...item, trashRoot: join(library, '.trash') }, at: 1 })
  const restoreJournal = (
    item: Awaited<ReturnType<TrashService['trash']>>,
    target: string
  ): string =>
    asJournal({
      op: 'restore',
      item: { ...item, trashRoot: join(library, '.trash') },
      moves: [{ from: item.files[0].to, to: target }],
      at: 1
    })
  const journal = (): string => join(data, JOURNAL_FILE)

  it('tells a connected folder, a deleted one and an unreachable one apart', async () => {
    expect(await reachability(library)).toBe('here')
    expect(await reachability(join(library, 'deleted', 'deeper'))).toBe('gone')
    const drive = await removableLibrary()
    if (!drive) return
    await drive.disconnect()
    expect(await reachability(library)).toBe('unreachable')
    expect(await reachability(join(library, 'Brand kit'))).toBe('unreachable')
    await drive.connect()
    expect(await reachability(join(library, 'Brand kit'))).toBe('here')
    // A drive letter that isn't there at all.
    if (process.platform === 'win32') {
      const letter = [...'QRSTUVWXYZ'].find((l) => !existsSync(`${l}:\\`))
      if (letter)
        expect(await reachability(`${letter}:\\Pictures\\Image Studio`)).toBe('unreachable')
    }
  })

  it('an interrupted move to the Trash waits for the drive, then finishes', async () => {
    const drive = await removableLibrary()
    if (!drive) return
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    // The app stopped before clearing the journal, and at the next start the drive isn't connected.
    await writeFile(journal(), trashJournal(item))
    await drive.disconnect()
    const after = await open()
    // Nothing is concluded from the missing files: the journal stays, the item
    // stays in the Trash, and no Trash change happens until the drive is back.
    expect(await exists(journal())).toBe(true)
    expect(after.trash.list().map((i) => i.id)).toEqual([item.id])
    expect(after.db.assets.get('a1')).toBeUndefined()
    await expect(after.trash.restore([item.id])).rejects.toThrow(TrashBlockedError)
    await expect(after.trash.trash('session', 's1')).rejects.toThrow(TrashBlockedError)
    expect(await exists(journal())).toBe(true)
    // Reconnected: the next Trash operation finishes the recovery first.
    await drive.connect()
    await after.trash.trash('session', 's1')
    expect(await exists(journal())).toBe(false)
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(after.db.assets.get('a1')?.path).toBe(img)
    expect(after.trash.list().map((i) => i.id)).not.toContain(item.id)
  })

  it('an interrupted restore waits for the drive, then puts the file back in the Trash', async () => {
    const drive = await removableLibrary()
    if (!drive) return
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    // The restore had moved the file back, then the app stopped before saving the records.
    await rename(item.files[0].to, img)
    await writeFile(journal(), restoreJournal(item, img))
    await drive.disconnect()
    const blocked = await open()
    expect(await exists(journal())).toBe(true)
    expect(blocked.trash.list().map((i) => i.id)).toEqual([item.id])
    await expect(blocked.trash.restore([item.id])).rejects.toThrow(TrashBlockedError)
    // Reconnected, and the app started again: the recovery finishes.
    await drive.connect()
    const after = await open()
    expect(await exists(journal())).toBe(false)
    expect(await readFile(item.files[0].to, 'utf8')).toBe('PNGDATA')
    expect(await exists(img)).toBe(false)
    expect((await after.trash.restore([item.id])).restored).toBe(1)
    expect(await readFile(img, 'utf8')).toBe('PNGDATA')
    expect(after.db.assets.get('a1')?.path).toBe(img)
  })

  it('a library folder that was deleted (its drive is here) doesn’t hold up the Trash forever', async () => {
    const first = await open()
    const item = await first.trash.trash('image', 'a1')
    await first.trash.flush()
    await writeFile(journal(), trashJournal(item))
    await rename(library, join(outside, 'deleted-library'))
    const after = await open()
    expect(await exists(journal())).toBe(false)
    await expect(after.trash.trash('session', 's1')).resolves.toBeDefined()
  })
})
