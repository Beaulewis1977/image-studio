// The Trash (CLAUDE.md hard rule 1). Deleting a project, chat or image moves
// it here; nothing is deleted. Images' files move into a `.trash` folder in
// the library (a rename on the same drive), and come back on restore: to
// where they were, or next to it with a suffix if that name is taken now
// (never overwriting).
//
// Deleting for good is two steps: prepareDelete says what would go and gives
// a one-time token (the window shows that in its confirmation), and only
// deleteForever with that token, within 2 minutes, removes anything. It only
// removes files the Trash itself moved, inside a `.trash` folder.
//
// Safety:
// - Links: the `.trash` folder (and each item's folder in it) must be a real
//   folder, not a link or junction, and its real path must be inside the
//   library's real path. Checked before every move, restore and delete, so a
//   junction can't lead a move or a delete outside the library.
// - Crashes: an operation touches files and several JSON files, so each one
//   runs alone and first writes a journal (trash-journal.json) saying what it
//   is about to do. If it fails, or the app stops in the middle, the journal
//   puts things back as they were (moving to the Trash and restoring are
//   rolled back; a confirmed delete for good is finished), right away or at
//   the next start.

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import {
  copyFile,
  link,
  lstat,
  open,
  mkdir,
  readdir,
  readFile,
  realpath,
  rmdir,
  stat,
  unlink
} from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type {
  Asset,
  DeletePreview,
  EntityKind,
  Project,
  Session,
  TrashEntry,
  TrashItem,
  TrashedFile
} from '@shared/entities'
import { plural } from '@shared/format'
import { uniqueName } from '@shared/naming'
import { JsonStore, writeFileAtomic } from '../core/json-store'
import { assertRealInside, isInside, UnsafeWriteError } from '../core/safe-paths'
import { log } from '../core/logger'
import type { Database } from './db'

export const TRASH_DIR = '.trash'
export const DELETE_TOKEN_MS = 2 * 60_000
export const JOURNAL_FILE = 'trash-journal.json'

type StoredItem = TrashItem & { trashRoot?: string }

interface TrashFile {
  version: 1
  items: StoredItem[]
}

/** What an operation is about to do (written before it touches anything). */
/** Progress of copy-based moves (no hard links on that drive), by destination path. */
export type CopyMarks = Record<string, 'copying' | 'copied'>

export interface MoveProgress {
  /** A copy into this destination started / finished (fsynced); the source is still there. */
  copies?: CopyMarks
  /**
   * Recovery's chosen destination for a file whose old name was taken
   * (original path → new path), saved before the file moves, so a second
   * interruption still finds it.
   */
  placed?: Record<string, string>
}

export type Journal =
  | ({ op: 'trash'; item: StoredItem; at: number } & MoveProgress)
  | ({
      op: 'restore'
      item: StoredItem
      moves: { from: string; to: string }[]
      at: number
    } & MoveProgress)
  | { op: 'delete'; ids: string[]; at: number }

interface PendingDelete {
  ids: string[]
  expiresAt: number
}

export interface TrashOptions {
  path: string
  /** Folders the app writes to (data folder, library). */
  roots: () => readonly string[]
  db: Database
  libraryDir: () => string
  now?: () => number
  /** Tests: runs after an operation's files moved, before its records are saved. */
  beforeCommit?: (op: Journal['op']) => void | Promise<void>
  /** Tests: runs before a journal is recovered (to make recovery fail). */
  beforeRecover?: () => void | Promise<void>
}

async function exists(p: string): Promise<boolean> {
  return lstat(p).then(
    () => true,
    () => false
  )
}

const same = (a: string, b: string): boolean =>
  resolve(a).toLowerCase() === resolve(b).toLowerCase()

export class WontOverwriteError extends Error {
  constructor(path: string) {
    super(`Won’t overwrite ${path}`)
    this.name = 'WontOverwriteError'
  }
}

/** Errors that mean "no hard links here" (another drive, FAT/exFAT, some network shares). */
const NO_LINKS = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL'])

/**
 * Move a file without ever replacing one. rename() would replace an existing
 * target, and checking first leaves a gap, so the new name is made with an
 * operation that refuses an existing target atomically: a hard link (then the
 * old name is removed), or where links aren't possible an exclusive copy
 * (COPYFILE_EXCL, then the original is removed). Interrupted in between, both
 * names exist; recovery tells that case apart (sameFile) and keeps the file.
 */
export async function moveNoOverwrite(
  from: string,
  to: string,
  mark?: (state: 'copying' | 'copied') => Promise<void>
): Promise<void> {
  try {
    await link(from, to)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? ''
    if (code === 'EEXIST') throw new WontOverwriteError(to)
    if (!NO_LINKS.has(code)) throw err
    await copyMove(from, to, mark)
    return
  }
  await unlink(from)
}

/**
 * The copy-based move (drives without hard links). The journal says
 * "copying" before the copy starts and "copied" once it's complete and on
 * disk; the source is removed only after that. So an interrupted copy is
 * never taken for the image: recovery removes a destination still marked
 * "copying" and keeps the intact source.
 */
export async function copyMove(
  from: string,
  to: string,
  mark?: (state: 'copying' | 'copied') => Promise<void>
): Promise<void> {
  await mark?.('copying')
  try {
    await copyFile(from, to, constants.COPYFILE_EXCL)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new WontOverwriteError(to)
    throw e
  }
  const fh = await open(to, 'r+')
  try {
    await fh.sync()
  } finally {
    await fh.close()
  }
  await mark?.('copied')
  await unlink(from)
}

/** The same bytes (a complete copy of one file). */
export async function sameContent(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([stat(a).catch(() => null), stat(b).catch(() => null)])
  if (!x || !y || x.size !== y.size) return false
  const hash = async (p: string): Promise<string> => {
    const h = createHash('sha256')
    for await (const chunk of createReadStream(p)) h.update(chunk as Buffer)
    return h.digest('hex')
  }
  const [ha, hb] = await Promise.all([hash(a), hash(b)])
  return ha === hb
}

/** Two names for one file (a hard link left by an interrupted move). */
export async function sameFile(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([
    stat(a, { bigint: true }).catch(() => null),
    stat(b, { bigint: true }).catch(() => null)
  ])
  return !!x && !!y && x.ino !== 0n && x.ino === y.ino && x.dev === y.dev
}

/** A free name for `path` in its folder: itself, or with a suffix (never an existing name). */
async function freeName(path: string): Promise<string> {
  const dir = dirname(path)
  const ext = extname(path)
  const names = new Set(
    (await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase())
  )
  return join(
    dir,
    uniqueName(basename(path, ext), ext, (n) => names.has(n.toLowerCase()))
  )
}

export class TrashBlockedError extends Error {
  constructor(cause: unknown) {
    super(
      `The Trash is still finishing an earlier operation that was interrupted, and couldn’t yet (${
        (cause as Error)?.message ?? String(cause)
      }). Nothing else in the Trash changes until it can: try again, or restart the app.`
    )
    this.name = 'TrashBlockedError'
  }
}

/** Remove a folder only if it's empty (never anything in it). */
async function removeIfEmpty(dir: string): Promise<void> {
  const entries = await readdir(dir).catch(() => null)
  if (entries && entries.length === 0) await rmdir(dir).catch(() => undefined)
}

/**
 * The Trash folder of `library`, checked: named `.trash`, directly in the
 * library, a real folder (not a link or junction), and its real path inside
 * the library's real path. Made first if `create` and it's missing. Returns
 * its real path, or null when it doesn't exist (and isn't to be made).
 */
export async function trustedTrashDir(
  trashRoot: string,
  library: string,
  create: boolean
): Promise<string | null> {
  if (basename(trashRoot) !== TRASH_DIR || !same(dirname(trashRoot), library))
    throw new UnsafeWriteError(`Not the library’s Trash folder: ${trashRoot}`)
  let st = await lstat(trashRoot).catch(() => null)
  if (!st) {
    if (!create) return null
    await mkdir(trashRoot)
    st = await lstat(trashRoot)
  }
  if (st.isSymbolicLink() || !st.isDirectory())
    throw new UnsafeWriteError(`The Trash folder is a link or not a folder: ${trashRoot}`)
  const [realRoot, realLibrary] = await Promise.all([realpath(trashRoot), realpath(library)])
  if (!isInside(realRoot, realLibrary) || same(realRoot, realLibrary))
    throw new UnsafeWriteError(`The Trash folder leads outside the library: ${trashRoot}`)
  return realRoot
}

/** A file of an item inside a checked Trash folder: `<.trash>\<item id>\<name>`, no links on the way. */
async function assertTrashFile(file: string, trashRoot: string, itemId: string): Promise<void> {
  const itemDir = dirname(file)
  if (!same(itemDir, join(trashRoot, itemId)))
    throw new UnsafeWriteError(`Not a Trash file: ${file}`)
  const st = await lstat(itemDir).catch(() => null)
  if (st && (st.isSymbolicLink() || !st.isDirectory()))
    throw new UnsafeWriteError(`A Trash item folder is a link: ${itemDir}`)
  const fst = await lstat(file).catch(() => null)
  if (fst?.isSymbolicLink()) throw new UnsafeWriteError(`A Trash file is a link: ${file}`)
  await assertRealInside(file, [trashRoot])
}

export class TrashService {
  private readonly store: JsonStore<TrashFile>
  private pending = new Map<string, PendingDelete>()
  private readonly now: () => number
  private readonly journalPath: string
  /** Operations run one at a time (one journal at a time). */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly o: TrashOptions) {
    this.now = o.now ?? Date.now
    this.journalPath = join(dirname(o.path), JOURNAL_FILE)
    this.store = new JsonStore<TrashFile>(o.path, o.roots(), () => ({ version: 1, items: [] }), {
      debounceMs: 0,
      parse: (raw) => {
        const items = (raw as Partial<TrashFile> | null)?.items
        return {
          version: 1,
          items: Array.isArray(items)
            ? items.filter(
                (i) =>
                  i &&
                  typeof i.id === 'string' &&
                  Array.isArray(i.entries) &&
                  Array.isArray(i.files)
              )
            : []
        }
      }
    })
  }

  /** Load the Trash, then finish or undo an operation a crash interrupted. Load the database first. */
  async load(): Promise<void> {
    await this.store.load()
    // The app still starts if this fails: the journal stays, and Trash
    // operations wait until it can be recovered (recoverPending).
    await this.recoverPending().catch((err: unknown) => log.error((err as Error).message))
  }

  /**
   * A journal left on disk (a crash, or a rollback that failed) is recovered
   * before anything else in the Trash happens. Until it can be, every Trash
   * operation is refused (TrashBlockedError), so no new journal ever replaces
   * the only record of how to put an earlier operation right.
   */
  private async recoverPending(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.journalPath, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw new TrashBlockedError(err)
    }
    try {
      const journal = JSON.parse(text) as Journal
      log.warn(`Recovering an interrupted Trash operation (${journal.op})`)
      await this.o.beforeRecover?.()
      await this.recover(journal)
    } catch (err) {
      throw new TrashBlockedError(err)
    }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const step = async (): Promise<T> => {
      await this.recoverPending()
      return fn()
    }
    const run = this.queue.then(step, step)
    this.queue = run.catch(() => undefined)
    return run
  }

  private async writeJournal(j: Journal): Promise<void> {
    // Never over another journal (operations are serial and recover first; this is the backstop).
    if (await exists(this.journalPath)) throw new TrashBlockedError('a journal is already there')
    await writeFileAtomic(this.journalPath, JSON.stringify(j), this.o.roots())
  }

  private async clearJournal(): Promise<void> {
    await unlink(this.journalPath).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
    })
  }

  /** Save the records and the Trash list for real (failures are reported, not swallowed). */
  private async commit(op: Journal['op']): Promise<void> {
    await this.o.beforeCommit?.(op)
    await Promise.all([this.o.db.flush(), this.store.flush()])
  }

  /** Put things back as before an interrupted move or restore; finish an interrupted delete. */
  private async recover(j: Journal): Promise<void> {
    const { db } = this.o
    if (j.op === 'delete') {
      await this.removeNow(j.ids)
      await this.clearJournal()
      return
    }
    const item = j.item
    const library = item.trashRoot ? dirname(item.trashRoot) : this.o.libraryDir()
    const root = item.trashRoot ?? join(library, TRASH_DIR)
    if (j.op === 'trash') {
      // Every file that reached the Trash comes back: where it was, or, if another
      // file has taken that name since, next to it under a new name (never over it).
      const newPaths = new Map<string, string>()
      for (const f of item.files) {
        const placed = j.placed?.[f.from]
        if (!(await exists(f.to))) {
          // An earlier recovery already moved it out, to the destination it saved first.
          if (placed && (await exists(placed))) newPaths.set(f.from, placed)
          continue
        }
        const real = await trustedTrashDir(root, library, false)
        if (!real) continue
        await assertTrashFile(f.to, root, item.id)
        await assertRealInside(f.from, [...this.o.roots(), library])
        if (placed) await assertRealInside(placed, [...this.o.roots(), library])
        await mkdir(dirname(f.from), { recursive: true })
        if (await this.ourDuplicate(f.from, f.to, j)) {
          // The move into the Trash stopped half-way (a second name, or a copy still
          // being made): the original is intact where it was. Drop the Trash's one.
          await unlink(f.to)
          await removeIfEmpty(dirname(f.to))
          continue
        }
        // An earlier recovery's copy out of the Trash that didn't finish: remove it, then move again.
        for (const dst of [placed, f.from])
          if (dst && j.copies?.[dst] === 'copying' && (await exists(dst))) await unlink(dst)
        let target = f.from
        if (await exists(f.from)) {
          // Another file has the old name now: a new name next to it, saved before moving.
          target = placed && !(await exists(placed)) ? placed : await freeName(f.from)
          if (target !== placed) {
            j.placed = { ...j.placed, [f.from]: target }
            await this.saveJournal(j)
          }
        }
        await moveNoOverwrite(f.to, target, (s) => this.markCopy(j, target, s))
        if (target !== f.from) newPaths.set(f.from, target)
        await removeIfEmpty(dirname(f.to))
      }
      // Records back in their lists; the item out of the Trash list.
      const ordered = [...item.entries].sort(
        (a, b) => Number(b.kind === 'project') - Number(a.kind === 'project')
      )
      for (const e of ordered) {
        if (e.kind === 'project' && !db.projects.get(e.record.id))
          db.projects.put(e.record as Project)
        else if (e.kind === 'session' && !db.sessions.get(e.record.id))
          db.sessions.put(e.record as Session)
        else if (e.kind === 'image') {
          const a = e.record as Asset
          const current = db.assets.get(a.id)
          const moved = newPaths.get(a.path)
          if (!current || moved) db.assets.put({ ...(current ?? a), path: moved ?? a.path })
        }
      }
      this.store.update((d) => {
        d.items = d.items.filter((i) => i.id !== item.id)
      })
    } else {
      // Files back into the Trash (only those that moved out).
      for (const m of j.moves) {
        if (!(await exists(m.to))) continue
        // An earlier recovery's copy back into the Trash that didn't finish: remove it first.
        if (j.copies?.[m.from] === 'copying' && (await exists(m.from))) {
          await assertTrashFile(m.from, root, item.id)
          await unlink(m.from)
        }
        if (await exists(m.from)) {
          // The restore stopped half-way (a second name, or a copy still being made):
          // drop the library's one. Two different files: the library's is someone else's.
          if (await this.ourDuplicate(m.from, m.to, j)) await unlink(m.to)
          continue
        }
        const real = await trustedTrashDir(root, library, true)
        if (!real) continue
        await mkdir(dirname(m.from), { recursive: true })
        await assertTrashFile(m.from, root, item.id)
        await moveNoOverwrite(m.to, m.from, (s) => this.markCopy(j, m.from, s))
      }
      // The restored records out of their lists; the item back in the Trash list.
      for (const e of item.entries) {
        if (e.kind === 'project') db.projects.remove(e.record.id)
        else if (e.kind === 'session') db.sessions.remove(e.record.id)
        else db.assets.remove(e.record.id)
      }
      if (!this.store.value.items.some((i) => i.id === item.id))
        this.store.update((d) => {
          d.items.push(item)
        })
    }
    await Promise.all([db.flush(), this.store.flush()])
    await this.clearJournal()
  }

  /**
   * `dst` is the destination of a move from `src` that stopped half-way, so
   * it's ours to drop and `src` is the intact file: the same file under two
   * names, a copy still marked "copying" (never complete), or a finished copy
   * with the same bytes. A finished copy with other bytes means `src` is a
   * different file that took the name since.
   */
  private async ourDuplicate(src: string, dst: string, j: MoveProgress): Promise<boolean> {
    if (await sameFile(src, dst)) return true
    const mark = j.copies?.[dst]
    if (mark === 'copying') return true
    return mark === 'copied' && (await sameContent(src, dst))
  }

  /** Save the journal again (its own operation's progress; never another operation's). */
  private async saveJournal(j: Journal): Promise<void> {
    await writeFileAtomic(this.journalPath, JSON.stringify(j), this.o.roots())
  }

  private async markCopy(j: MoveProgress, dst: string, state: 'copying' | 'copied'): Promise<void> {
    j.copies = { ...j.copies, [dst]: state }
    await this.saveJournal(j as Journal)
  }

  /** Run a journaled operation; on failure put things back (or leave the journal for the next start). */
  private async journaled<T>(j: Journal, work: () => Promise<T>): Promise<T> {
    await this.writeJournal(j)
    try {
      const out = await work()
      await this.clearJournal()
      return out
    } catch (err) {
      // If this fails too, the journal stays: the next operation (or start) recovers first.
      await this.recover(j).catch((e: unknown) =>
        log.error(`Couldn't undo a failed Trash operation yet; the journal is kept`, e as Error)
      )
      throw err
    }
  }

  /** Newest first. */
  list(): TrashItem[] {
    return [...this.store.value.items].sort((a, b) => b.trashedAt - a.trashedAt)
  }

  /** Move a project (with its chats), a chat or an image to the Trash. */
  trash(kind: EntityKind, id: string): Promise<TrashItem> {
    return this.serial(() => this.trashNow(kind, id))
  }

  private async trashNow(kind: EntityKind, id: string): Promise<TrashItem> {
    const { db } = this.o
    const entries: TrashEntry[] = []
    const files: TrashedFile[] = []
    const itemId = randomUUID()
    const library = this.o.libraryDir()
    const trashRoot = join(library, TRASH_DIR)
    let label: string

    if (kind === 'project') {
      const p = db.projects.get(id)
      if (!p) throw new Error('That project no longer exists.')
      const sessions = db.sessions.list().filter((s) => s.projectId === id)
      entries.push(
        { kind, record: p },
        ...sessions.map((s) => ({ kind: 'session' as const, record: s }))
      )
      label = sessions.length
        ? `Project “${p.name}” and ${plural(sessions.length, 'chat')}`
        : `Project “${p.name}”`
    } else if (kind === 'session') {
      const s = db.sessions.get(id)
      if (!s) throw new Error('That chat no longer exists.')
      entries.push({ kind, record: s })
      label = `Chat “${s.title}”`
    } else {
      const a = db.assets.get(id)
      if (!a) throw new Error('That image no longer exists.')
      entries.push({ kind, record: a })
      label = `Image “${a.name}”`
      if (a.path && (await exists(a.path))) {
        await assertRealInside(a.path, [library])
        await trustedTrashDir(trashRoot, library, true)
        const to = join(trashRoot, itemId, basename(a.path))
        files.push({ from: a.path, to, bytes: (await stat(a.path)).size })
      }
    }

    const item: StoredItem = { id: itemId, entries, files, label, trashedAt: this.now(), trashRoot }
    const journal: Journal = { op: 'trash', item, at: this.now() }
    return this.journaled(journal, async () => {
      for (const f of files) {
        await mkdir(join(trashRoot, itemId))
        await assertTrashFile(f.to, trashRoot, itemId)
        await moveNoOverwrite(f.from, f.to, (s) => this.markCopy(journal, f.to, s))
      }
      for (const e of entries) {
        if (e.kind === 'project') db.projects.remove(e.record.id)
        else if (e.kind === 'session') db.sessions.remove(e.record.id)
        else db.assets.remove(e.record.id)
      }
      this.store.update((d) => {
        d.items.push(item)
      })
      await this.commit('trash')
      log.info(`Moved to Trash: ${kind} ${id} (${files.length} file(s))`)
      return item
    })
  }

  /** Put items back. Files return to where they were, or get a suffix if that name is taken. */
  restore(ids: string[]): Promise<{ restored: number; renamed: string[] }> {
    return this.serial(async () => {
      const renamed: string[] = []
      let restored = 0
      const wanted = new Set(ids)
      // Projects first, so chats restored with them find their project.
      const hasProject = (i: TrashItem): number =>
        Number(i.entries.some((e) => e.kind === 'project'))
      const items = this.store.value.items
        .filter((i) => wanted.has(i.id))
        .sort((a, b) => hasProject(b) - hasProject(a))
      for (const item of items) {
        renamed.push(...(await this.restoreOne(item)))
        restored++
      }
      return { restored, renamed }
    })
  }

  private async restoreOne(item: StoredItem): Promise<string[]> {
    const { db } = this.o
    const library = item.trashRoot ? dirname(item.trashRoot) : this.o.libraryDir()
    const root = item.trashRoot ?? join(library, TRASH_DIR)
    const moves: { from: string; to: string }[] = []
    const renamed: string[] = []
    const newPaths = new Map<string, string>()
    const taken = new Set<string>()
    // Plan first: every file checked, every target name chosen (never one that exists).
    for (const f of item.files) {
      if (!(await exists(f.to))) continue
      if (!(await trustedTrashDir(root, library, false))) continue
      await assertTrashFile(f.to, root, item.id)
      // Back into the app's folders, or the library it was in (if you changed the library since).
      await assertRealInside(f.from, [...this.o.roots(), library])
      const dir = dirname(f.from)
      const ext = extname(f.from)
      const names = new Set(
        (await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase())
      )
      const name = uniqueName(basename(f.from, ext), ext, (n) => {
        const key = join(dir, n).toLowerCase()
        return names.has(n.toLowerCase()) || taken.has(key)
      })
      const target = join(dir, name)
      taken.add(target.toLowerCase())
      moves.push({ from: f.to, to: target })
      newPaths.set(f.from, target)
      if (!same(target, f.from)) renamed.push(target)
    }
    const journal: Journal = { op: 'restore', item, moves, at: this.now() }
    await this.journaled(journal, async () => {
      for (const m of moves) {
        await mkdir(dirname(m.to), { recursive: true })
        await moveNoOverwrite(m.from, m.to, (s) => this.markCopy(journal, m.to, s))
        await removeIfEmpty(dirname(m.from))
      }
      const ordered = [...item.entries].sort(
        (a, b) => Number(b.kind === 'project') - Number(a.kind === 'project')
      )
      for (const e of ordered) {
        if (e.kind === 'project') db.projects.put(e.record as Project)
        else if (e.kind === 'session') {
          const s = e.record as Session
          // Its project may be gone (still in the Trash, or deleted): it comes back on its own.
          db.sessions.put(
            s.projectId && !db.projects.get(s.projectId) ? { ...s, projectId: null } : s
          )
        } else {
          const a = e.record as Asset
          db.assets.put({ ...a, path: newPaths.get(a.path) ?? a.path })
        }
      }
      this.store.update((d) => {
        d.items = d.items.filter((i) => i.id !== item.id)
      })
      await this.commit('restore')
    })
    return renamed
  }

  /** Step one of deleting for good: what would go, and the token that confirms it. */
  async prepareDelete(ids: string[] | 'all'): Promise<DeletePreview> {
    const all = this.store.value.items
    const chosen = ids === 'all' ? all : all.filter((i) => ids.includes(i.id))
    let bytes = 0
    let files = 0
    for (const i of chosen)
      for (const f of i.files) {
        files++
        bytes += f.bytes
      }
    const token = randomBytes(16).toString('hex')
    const expiresAt = this.now() + DELETE_TOKEN_MS
    // Older tokens that expired are forgotten.
    for (const [t, p] of this.pending) if (p.expiresAt < this.now()) this.pending.delete(t)
    this.pending.set(token, { ids: chosen.map((i) => i.id), expiresAt })
    return { token, items: chosen.length, files, bytes, expiresAt }
  }

  /** Step two: delete for good, only with a token from prepareDelete. */
  async deleteForever(token: string): Promise<{ deleted: number }> {
    const p = typeof token === 'string' ? this.pending.get(token) : undefined
    if (!p) throw new Error('Deleting for good needs a fresh confirmation.')
    this.pending.delete(token)
    if (p.expiresAt < this.now()) throw new Error('That confirmation expired. Try again.')
    return this.serial(() => this.remove(p.ids))
  }

  /** Items in the Trash for longer than `days` (only when you turned on automatic emptying). */
  purgeOlderThan(days: number): Promise<{ deleted: number }> {
    return this.serial(async () => {
      if (!(days > 0)) return { deleted: 0 }
      const cutoff = this.now() - days * 86_400_000
      const old = this.store.value.items.filter((i) => i.trashedAt < cutoff).map((i) => i.id)
      if (!old.length) return { deleted: 0 }
      log.info(`Emptying ${old.length} Trash item(s) older than ${days} days (setting is on)`)
      return this.remove(old)
    })
  }

  /** Deleting for good, journaled: once confirmed, an interrupted delete is finished at the next start. */
  private async remove(ids: string[]): Promise<{ deleted: number }> {
    await this.writeJournal({ op: 'delete', ids, at: this.now() })
    const out = await this.removeNow(ids)
    await this.clearJournal()
    return out
  }

  private async removeNow(ids: string[]): Promise<{ deleted: number }> {
    const wanted = new Set(ids)
    const items = this.store.value.items.filter((i) => wanted.has(i.id))
    const done = new Set<string>()
    for (const item of items) {
      try {
        for (const f of item.files) {
          const root = item.trashRoot ?? dirname(dirname(f.to))
          // Only files the Trash moved, inside the library's own .trash folder (no links).
          const real = await trustedTrashDir(root, dirname(root), false)
          if (!real) continue // the Trash folder is gone: nothing left to delete
          await assertTrashFile(f.to, root, item.id)
          await unlink(f.to).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') throw err
          })
          await removeIfEmpty(dirname(f.to))
        }
        done.add(item.id)
      } catch (err) {
        log.warn(`Couldn't delete Trash item ${item.id}: ${(err as Error).message}`)
      }
    }
    this.store.update((d) => {
      d.items = d.items.filter((i) => !done.has(i.id))
    })
    await this.store.flush()
    return { deleted: done.size }
  }

  /** Bytes the Trash's files take. */
  bytes(): number {
    return this.store.value.items.reduce((n, i) => n + i.files.reduce((m, f) => m + f.bytes, 0), 0)
  }

  async flush(): Promise<void> {
    await this.queue
    await this.store.idle()
  }
}
