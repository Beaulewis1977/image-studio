// The Trash (CLAUDE.md hard rule 1). Deleting a project, chat or image moves
// it here; nothing is deleted. Images' files move into a `.trash` folder in
// the library (a rename on the same drive), and come back on restore: to
// where they were, or next to it with a suffix if that name is taken now
// (never overwriting).
//
// Deleting for good is two steps: prepareDelete says what would go and gives
// a one-time token (the window shows that in its confirmation), and only
// deleteForever with that token, within 2 minutes, removes anything. It
// removes files the Trash itself moved, inside a `.trash` folder, and a file
// an image shared with another (left in place when trashed, its hash noted)
// once its last image goes, only if the confirmation counted it and it's
// still that file. One that can't be deleted keeps its items in the Trash.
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
//   the next start. If the library's drive isn't connected then, the journal
//   is kept and the Trash waits (nothing else in it changes) until it is.

import { randomBytes, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type {
  Asset,
  Collection,
  DeletePreview,
  DeleteResult,
  EntityKind,
  Project,
  RecipePreset,
  SkillRecord,
  StylePreset,
  Session,
  TrashEntry,
  TrashItem,
  TrashedFile
} from '@shared/entities'
import { plural } from '@shared/format'
import { uniqueName } from '@shared/naming'
import { JsonStore, writeFileAtomic } from '../core/json-store'
import { assertRealInside, isInside, UnsafeWriteError } from '../core/safe-paths'
import { mayDelete, sha256File } from '../core/delete-check'
import { log } from '../core/logger'
import { ownSidecar, sidecarOf } from '../core/sidecar'
import {
  copyMove,
  isRecordedFile,
  moveNoOverwrite,
  reachability,
  sameContent,
  sameFile,
  WontOverwriteError,
  writeFully,
  type CopyMark,
  type CopyMarks
} from '../core/file-moves'
import type { Database } from './db'
import type { SkillStore } from '../skills/store'

// Moved to src/main/core/file-moves.ts; still importable from here.
export {
  copyMove,
  moveNoOverwrite,
  reachability,
  sameContent,
  sameFile,
  WontOverwriteError,
  writeFully,
  type CopyMark,
  type CopyMarks
}

export const TRASH_DIR = '.trash'
export const DELETE_TOKEN_MS = 2 * 60_000
export const JOURNAL_FILE = 'trash-journal.json'

/**
 * A library file an item's image used that stayed where it was, because
 * another image record used it too when this one was trashed. Recorded with
 * its bytes' hash then (and its own sidecar's), so deleting the item for good
 * can delete it only if it's still that file and nothing else uses it.
 */
export interface KeptFile {
  path: string
  sha256: string
  bytes: number
  sidecar?: { path: string; sha256: string; bytes: number }
}

type StoredItem = TrashItem & { trashRoot?: string; kept?: KeptFile[] }

/** A kept file that deleting for good removes: no one else uses it now, and it's still that file. */
export interface SharedDelete extends KeptFile {
  library: string
  /** The Trash items being deleted whose images used it. */
  holders: string[]
}

interface TrashFile {
  version: 1
  items: StoredItem[]
}

/** What an operation is about to do (written before it touches anything). */

export interface MoveProgress {
  /** Copy-based moves and how far each got (written to disk before each step). */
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
  | {
      op: 'delete'
      ids: string[]
      /** The shared library files you confirmed (only these may go; none in an older journal). */
      shared?: SharedDelete[]
      at: number
    }

interface PendingDelete {
  ids: string[]
  /** The shared library files the confirmation counted: deleting never removes any other. */
  shared: SharedDelete[]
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
  /**
   * After a permanent delete you confirmed: the app's own data for what was
   * deleted (a chat's messages file in the data folder) is removed too.
   */
  onDeleted?: (entries: TrashEntry[]) => Promise<number | void>
  /**
   * Your skills (Phase 14a): a skill's record holds its whole SKILL.md, so
   * its file can be removed when it goes to the Trash and written again when
   * it's restored (as a copy if its name was taken meanwhile).
   */
  skills?: Pick<
    SkillStore,
    'record' | 'fileOf' | 'freeName' | 'forget' | 'dropEmptyFolder' | 'restore' | 'load'
  >
}

async function exists(p: string): Promise<boolean> {
  return lstat(p).then(
    () => true,
    () => false
  )
}

const same = (a: string, b: string): boolean =>
  resolve(a).toLowerCase() === resolve(b).toLowerCase()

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

/** An item's file isn't reachable now (a disconnected drive, a missing folder). */
export class FileUnavailableError extends Error {
  constructor(
    readonly label: string,
    readonly path: string
  ) {
    super(`${label}: its file isn’t available (${path}). Reconnect its drive and try again.`)
    this.name = 'FileUnavailableError'
  }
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
      await this.removeNow(j.ids, j.shared ?? [])
      await this.clearJournal()
      return
    }
    const item = j.item
    const library = item.trashRoot ? dirname(item.trashRoot) : this.o.libraryDir()
    const root = item.trashRoot ?? join(library, TRASH_DIR)
    // The drive must be connected: a file missing from a drive that isn't there
    // isn't gone. Until it's back, recovery stops here, the journal stays, and
    // the Trash waits (recoverPending), so nothing loses track of the file.
    const places = j.op === 'trash' ? item.files.map((f) => f.from) : j.moves.map((m) => m.to)
    for (const dir of new Set([library, ...places.map((p) => dirname(p))]))
      if ((await reachability(dir)) === 'unreachable')
        throw new FileUnavailableError(item.label, dir)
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
        if (await exists(f.from)) {
          const who = await this.whose(f.from, f.to, j)
          if (who === 'drop-dst') {
            // The move into the Trash stopped half-way and the original is intact
            // where it was: drop the Trash's copy (proven to be the app's own).
            await unlink(f.to)
            await removeIfEmpty(dirname(f.to))
            continue
          }
          // The Trash's file isn't proven to be the app's: left alone; the image is where it was.
          if (who === 'src-image') continue
          // Otherwise the move had finished and another file took the old name since.
        }
        // An earlier recovery's copy out of the Trash that stopped: dropped only if proven its own.
        for (const dst of [placed, f.from])
          if (
            dst &&
            j.copies?.[dst] &&
            (await exists(dst)) &&
            (await this.whose(f.to, dst, j)) === 'drop-dst'
          )
            await unlink(dst)
        let target = f.from
        if (await exists(f.from)) {
          // Another file has the old name now: a new name next to it, saved before moving.
          target = placed && !(await exists(placed)) ? placed : await freeName(f.from)
          if (target !== placed) {
            j.placed = { ...j.placed, [f.from]: target }
            await this.saveJournal(j)
          }
        }
        await moveNoOverwrite(f.to, target, (m) => this.markCopy(j, target, m))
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
        else if (e.kind === 'collection' && !db.collections.get(e.record.id))
          db.collections.put(e.record as Collection)
        else if (e.kind === 'preset' && !db.presets.get(e.record.id))
          db.presets.put(e.record as StylePreset)
        else if (e.kind === 'recipePreset' && !db.recipePresets.get(e.record.id))
          db.recipePresets.put(e.record as RecipePreset)
        // A skill's file is where the recovery put it: read your skills again.
        else if (e.kind === 'skill') await this.o.skills?.load()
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
        const placed = j.placed?.[m.from]
        // An earlier recovery's copy back into the Trash that stopped: dropped only if proven its own.
        for (const dst of [placed, m.from])
          if (
            dst &&
            j.copies?.[dst] &&
            (await exists(dst)) &&
            (await this.whose(m.to, dst, j)) === 'drop-dst'
          ) {
            await assertTrashFile(dst, root, item.id)
            await unlink(dst)
          }
        let target = m.from
        if (await exists(m.from)) {
          const who = await this.whose(m.from, m.to, j)
          // The restore stopped half-way and the Trash's file is intact: drop the
          // library's copy (proven to be the app's own).
          if (who === 'drop-dst') {
            await unlink(m.to)
            continue
          }
          // The library's file isn't proven to be the app's (e.g. it was there first): left alone.
          if (who !== 'dst-image') continue
          // The library's file is the app's complete copy, and the Trash's name holds
          // something else: back into the Trash under a new name, saved before moving.
          target = placed && !(await exists(placed)) ? placed : await freeName(m.from)
          if (target !== placed) {
            j.placed = { ...j.placed, [m.from]: target }
            await this.saveJournal(j)
          }
        }
        const real = await trustedTrashDir(root, library, true)
        if (!real) continue
        await mkdir(dirname(m.from), { recursive: true })
        await assertTrashFile(target, root, item.id)
        await moveNoOverwrite(m.to, target, (c) => this.markCopy(j, target, c))
      }
      // The item's files where they are now (a new name saved above, if one was needed).
      const files: TrashedFile[] = []
      for (const f of item.files) {
        const p = j.placed?.[f.to]
        files.push(p && (await exists(p)) ? { ...f, to: p } : f)
      }
      const back: StoredItem = { ...item, files }
      // The restored records out of their lists; the item back in the Trash list.
      for (const e of item.entries) this.removeRecord(e)
      this.store.update((d) => {
        d.items = [...d.items.filter((i) => i.id !== item.id), back]
      })
    }
    await Promise.all([db.flush(), this.store.flush()])
    await this.clearJournal()
  }

  /**
   * A move from `src` to `dst` may have stopped half-way; both exist. Whose is what?
   * - `drop-dst`: `dst` is provably the app's own leftover and `src` the intact
   *   file: one file under two names, a copy the app created (recorded identity)
   *   that never finished, or a finished copy with the same bytes.
   * - `src-image`: `src` is the image; `dst` isn't proven to be the app's (the
   *   create may have met someone else's file): left alone, never deleted.
   * - `dst-image`: `dst` is the app's complete copy and `src` holds other bytes
   *   (another file took that name after the source was removed).
   * - `unknown`: no copy was recorded: two unrelated files.
   */
  private async whose(
    src: string,
    dst: string,
    j: MoveProgress
  ): Promise<'drop-dst' | 'src-image' | 'dst-image' | 'unknown'> {
    if (await sameFile(src, dst)) return 'drop-dst'
    const mark = j.copies?.[dst]
    if (!mark) return 'unknown'
    const ours = await isRecordedFile(dst, mark)
    // Not finished: the source was never removed, so it's the intact image.
    if (mark.state !== 'copied') return ours ? 'drop-dst' : 'src-image'
    if (!ours) return 'src-image'
    return (await sameContent(src, dst)) ? 'drop-dst' : 'dst-image'
  }

  /** Save the journal again (its own operation's progress; never another operation's). */
  private async saveJournal(j: Journal): Promise<void> {
    await writeFileAtomic(this.journalPath, JSON.stringify(j), this.o.roots())
  }

  private async markCopy(j: MoveProgress, dst: string, mark: CopyMark | null): Promise<void> {
    const copies = { ...j.copies }
    if (mark) copies[dst] = mark
    else delete copies[dst]
    j.copies = copies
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
    return [...this.store.value.items]
      .sort((a, b) => b.trashedAt - a.trashedAt)
      .map(({ kept: _kept, ...i }) => i)
  }

  /** Move a project (with its chats), a chat, an image or a collection to the Trash. */
  trash(kind: EntityKind, id: string): Promise<TrashItem> {
    return this.serial(() => this.trashNow(kind, id))
  }

  /**
   * Move images to the Trash: one Trash item for all of them (restored
   * together, or one by one from inside it). Images saved to an earlier
   * library folder go to that folder's Trash, so it's one item per library.
   */
  trashImages(ids: readonly string[]): Promise<TrashItem[]> {
    return this.serial(async () => {
      const list = [...new Set(ids)]
        .map((id) => this.o.db.assets.get(id))
        .filter((a): a is Asset => !!a)
      if (!list.length) throw new Error('Those images no longer exist.')
      const groups = new Map<string, Asset[]>()
      for (const a of list) {
        const lib = this.libraryOf(a)
        groups.set(lib, [...(groups.get(lib) ?? []), a])
      }
      const out: TrashItem[] = []
      for (const [lib, group] of groups) out.push(await this.trashImagesNow(group, lib))
      return out
    })
  }

  /** The library folder an image's file is in: the one it was saved to, or the current one. */
  private libraryOf(a: Asset): string {
    const current = this.o.libraryDir()
    if (a.libraryRoot && !same(a.libraryRoot, current) && isInside(a.path, a.libraryRoot))
      return a.libraryRoot
    return current
  }

  private async trashImagesNow(list: Asset[], library: string): Promise<TrashItem> {
    const itemId = randomUUID()
    const trashRoot = join(library, TRASH_DIR)
    const files: TrashedFile[] = []
    const kept: KeptFile[] = []
    const names = new Set<string>()
    const moving = new Set(list.map((a) => a.id))
    // A file another record still uses (an image that stays, or one in the
    // Trash whose file stayed put) never moves: only these records go, and the
    // file stays put. A name a trashed image's moved file left free doesn't count.
    const usedElsewhere = new Set<string>()
    for (const a of this.o.db.assets.list())
      if (!moving.has(a.id)) usedElsewhere.add(a.path.toLowerCase())
    for (const i of this.store.value.items)
      for (const p of pathsInPlace(i)) usedElsewhere.add(p.toLowerCase())
    const taken = new Set<string>()
    const place = (base: string, ext: string): string => {
      // Two files with the same name (from different folders) each keep theirs.
      const name = uniqueName(base, ext, (n) => names.has(n.toLowerCase()))
      names.add(name.toLowerCase())
      return join(trashRoot, itemId, name)
    }
    for (const a of list) {
      // Only a file in its library folder moves. An upload or an image waiting
      // for the library (the app's own copy in its data folder) stays where it
      // is; it's removed only if you empty the Trash.
      const key = a.path?.toLowerCase()
      if (!a.path || !isInside(a.path, library) || !(await exists(a.path))) continue
      // Two records of one file in this move: it moves once.
      if (taken.has(key)) continue
      taken.add(key)
      if (usedElsewhere.has(key)) {
        // It stays for the other image. Noted (with its hash), so it can go with
        // the last image that used it, and never a file that only looks like it.
        const k = await keptFile(a, library)
        if (k) kept.push(k)
        continue
      }
      await assertRealInside(a.path, [library])
      await trustedTrashDir(trashRoot, library, true)
      const ext = extname(a.path)
      const to = place(basename(a.path, ext), ext)
      files.push({ from: a.path, to, bytes: (await stat(a.path)).size, ...(await hashOf(a.path)) })
      // The image's own sidecar .json goes with it (and comes back with it).
      const sc = await ownSidecar(a.path, a)
      if (sc && !taken.has(sc.toLowerCase())) {
        taken.add(sc.toLowerCase())
        await assertRealInside(sc, [library])
        files.push({
          from: sc,
          to: place(basename(to, extname(to)), '.json'),
          bytes: (await stat(sc)).size,
          sidecarFor: a.path,
          ...(await hashOf(sc))
        })
      }
    }
    return this.commitTrash(
      itemId,
      list.map((a) => ({ kind: 'image' as const, record: a })),
      files,
      imagesLabel(list),
      trashRoot,
      kept
    )
  }

  private async trashNow(kind: EntityKind, id: string): Promise<TrashItem> {
    const { db } = this.o
    const entries: TrashEntry[] = []
    const itemId = randomUUID()
    const library = this.o.libraryDir()
    const trashRoot = join(library, TRASH_DIR)
    let label: string

    if (kind === 'project') {
      const p = db.projects.get(id)
      if (!p) throw new Error('That project no longer exists.')
      const sessions = db.sessions.list().filter((s) => s.projectId === id)
      // Its presets go with it (its images don't: they stay in the gallery).
      const presets = db.presets.list().filter((x) => x.projectId === id)
      entries.push(
        { kind, record: p },
        ...sessions.map((s) => ({ kind: 'session' as const, record: s })),
        ...presets.map((x) => ({ kind: 'preset' as const, record: x }))
      )
      label = sessions.length
        ? `Project “${p.name}” and ${plural(sessions.length, 'chat')}`
        : `Project “${p.name}”`
    } else if (kind === 'session') {
      const s = db.sessions.get(id)
      if (!s) throw new Error('That chat no longer exists.')
      entries.push({ kind, record: s })
      label = `Chat “${s.title}”`
    } else if (kind === 'preset') {
      const x = db.presets.get(id)
      if (!x) throw new Error('That preset no longer exists.')
      entries.push({ kind, record: x })
      label = `Preset “${x.name}”`
    } else if (kind === 'recipePreset') {
      const x = db.recipePresets.get(id)
      if (!x) throw new Error('That conversion preset no longer exists.')
      entries.push({ kind, record: x })
      label = `Conversion preset “${x.name}”`
    } else if (kind === 'skill') {
      // Your skill: its SKILL.md moves into the Trash with its record, in the
      // same journaled move as any file (and comes back the same way).
      if (!this.o.skills) throw new Error('Skills can’t be deleted here.')
      const known = this.o.skills.record(id)
      const from = this.o.skills.fileOf(known.name)
      const st = await lstat(from).catch(() => null)
      if (!st?.isFile() || st.isSymbolicLink()) throw new Error('That skill’s file isn’t there.')
      // The record holds the file as it is now (it may have changed on disk
      // since the app last read it), so a restore never brings back older text.
      const r: SkillRecord = { ...known, text: await readFile(from, 'utf8') }
      await assertRealInside(from, this.o.roots())
      await trustedTrashDir(trashRoot, library, true)
      const to = join(trashRoot, itemId, 'SKILL.md')
      entries.push({ kind, record: r })
      const item = await this.commitTrash(
        itemId,
        entries,
        [{ from, to, bytes: st.size, skill: r.name, ...(await hashOf(from)) }],
        `Skill “${r.name}”`,
        trashRoot
      )
      await this.o.skills.dropEmptyFolder(r.name)
      return item
    } else if (kind === 'collection') {
      // Its record only: the images in it aren't touched (they keep its id, and it's back on restore).
      const c = db.collections.get(id)
      if (!c) throw new Error('That collection no longer exists.')
      entries.push({ kind, record: c })
      label = `Collection “${c.name}”`
    } else {
      const a = db.assets.get(id)
      if (!a) throw new Error('That image no longer exists.')
      return this.trashImagesNow([a], this.libraryOf(a))
    }
    return this.commitTrash(itemId, entries, [], label, trashRoot)
  }

  /** The journaled move to the Trash: files first, then the records and the Trash list. */
  private async commitTrash(
    itemId: string,
    entries: TrashEntry[],
    files: TrashedFile[],
    label: string,
    trashRoot: string,
    kept: KeptFile[] = []
  ): Promise<TrashItem> {
    const item: StoredItem = {
      id: itemId,
      entries,
      files,
      label,
      trashedAt: this.now(),
      trashRoot,
      ...(kept.length ? { kept } : {})
    }
    const journal: Journal = { op: 'trash', item, at: this.now() }
    return this.journaled(journal, async () => {
      if (files.length) await mkdir(join(trashRoot, itemId))
      for (const f of files) {
        await assertTrashFile(f.to, trashRoot, itemId)
        await moveNoOverwrite(f.from, f.to, (c) => this.markCopy(journal, f.to, c))
      }
      for (const e of entries) this.removeRecord(e)
      this.store.update((d) => {
        d.items.push(item)
      })
      await this.commit('trash')
      log.info(`Moved to Trash: ${entries.length} record(s), ${files.length} file(s)`)
      return item
    })
  }

  private removeRecord(e: TrashEntry): void {
    const { db } = this.o
    if (e.kind === 'project') db.projects.remove(e.record.id)
    else if (e.kind === 'session') db.sessions.remove(e.record.id)
    else if (e.kind === 'collection') db.collections.remove(e.record.id)
    else if (e.kind === 'preset') db.presets.remove(e.record.id)
    else if (e.kind === 'recipePreset') db.recipePresets.remove(e.record.id)
    // A skill's file moved with it: it's no longer used.
    else if (e.kind === 'skill') this.o.skills?.forget(e.record.id)
    else db.assets.remove(e.record.id)
  }

  /** Put items back. Files return to where they were, or get a suffix if that name is taken. */
  /**
   * Put items back. An item whose file isn't available (its drive is
   * disconnected) stays in the Trash and is listed in `unavailable`.
   */
  restore(
    ids: string[],
    /** Only these images from inside the item (one image from a bulk item); the rest stay. */
    only?: readonly string[]
  ): Promise<{ restored: number; renamed: string[]; unavailable: string[] }> {
    return this.serial(async () => {
      const renamed: string[] = []
      const unavailable: string[] = []
      let restored = 0
      const wanted = new Set(ids)
      // Projects first, so chats restored with them find their project.
      const hasProject = (i: TrashItem): number =>
        Number(i.entries.some((e) => e.kind === 'project'))
      const items = this.store.value.items
        .filter((i) => wanted.has(i.id))
        .sort((a, b) => hasProject(b) - hasProject(a))
      for (const item of items) {
        try {
          renamed.push(...(await this.restoreOne(item, only ? new Set(only) : undefined)))
          restored++
        } catch (err) {
          if (!(err instanceof FileUnavailableError)) throw err
          log.warn(err.message)
          unavailable.push(item.label)
        }
      }
      return { restored, renamed, unavailable }
    })
  }

  private async restoreOne(item: StoredItem, only?: ReadonlySet<string>): Promise<string[]> {
    const { db } = this.o
    // Some of a bulk item's images: those entries and their files; the rest stay in the Trash.
    const chosen = only
      ? item.entries.filter((e) => e.kind === 'image' && only.has(e.record.id))
      : item.entries
    if (!chosen.length) return []
    const chosenPaths = new Set(
      chosen.filter((e) => e.kind === 'image').map((e) => (e.record as Asset).path)
    )
    const files = (
      only
        ? item.files.filter(
            (f) => chosenPaths.has(f.from) || (!!f.sidecarFor && chosenPaths.has(f.sidecarFor))
          )
        : item.files
    )
      // Images first: a sidecar's name follows its image's.
      .slice()
      .sort((x, y) => Number(!!x.sidecarFor) - Number(!!y.sidecarFor))
    const rest: StoredItem | null =
      only && chosen.length < item.entries.length
        ? (() => {
            const entries = item.entries.filter((e) => !chosen.includes(e))
            const restPaths = new Set(entries.map((e) => (e.record as Asset).path?.toLowerCase()))
            const kept = (item.kept ?? []).filter((k) => restPaths.has(k.path.toLowerCase()))
            const { kept: _k, ...base } = item
            return {
              ...base,
              entries,
              files: item.files.filter((f) => !files.includes(f)),
              label: imagesLabel(entries.map((e) => e.record as Asset)),
              ...(kept.length ? { kept } : {})
            }
          })()
        : null
    const library = item.trashRoot ? dirname(item.trashRoot) : this.o.libraryDir()
    const root = item.trashRoot ?? join(library, TRASH_DIR)
    const moves: { from: string; to: string }[] = []
    const withSidecar = new Set(files.filter((f) => f.sidecarFor).map((f) => f.sidecarFor!))
    const renamed: string[] = []
    const newPaths = new Map<string, string>()
    const taken = new Set<string>()
    // Plan first: every file checked, every target name chosen (never one that exists).
    for (const f of files) {
      // A skill's SKILL.md isn't moved back: the skill is written new from its
      // record (below), so a restore that fails leaves the Trash as it was.
      if (f.skill) continue
      // A file that isn't there (its drive disconnected, e.g. an earlier library
      // location): the item stays in the Trash, and the caller says so.
      if (!(await trustedTrashDir(root, library, false)) || !(await exists(f.to)))
        throw new FileUnavailableError(item.label, f.to)
      await assertTrashFile(f.to, root, item.id)
      // A sidecar goes next to its image, with the image's name (a new one if it got one).
      const imageBack = f.sidecarFor ? newPaths.get(f.sidecarFor) : undefined
      const want = imageBack ? sidecarOf(imageBack) : f.from
      // Back into the app's folders, or the library it was in (if you changed the library since).
      await assertRealInside(want, [...this.o.roots(), library])
      const dir = dirname(want)
      const ext = extname(want)
      const names = new Set(
        (await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase())
      )
      const name = uniqueName(basename(want, ext), ext, (n) => {
        const key = join(dir, n).toLowerCase()
        if (names.has(n.toLowerCase()) || taken.has(key)) return true
        // An image with a sidecar needs a name free for both (fox.png and fox.json).
        if (!f.sidecarFor && withSidecar.has(f.from)) {
          const sc = sidecarOf(n).toLowerCase()
          return names.has(sc) || taken.has(join(dir, sc).toLowerCase())
        }
        return false
      })
      const target = join(dir, name)
      taken.add(target.toLowerCase())
      moves.push({ from: f.to, to: target })
      newPaths.set(f.from, target)
      // (A sidecar that only follows its image's new name isn't news.)
      if (!same(target, f.from) && !f.sidecarFor) renamed.push(target)
    }
    const journal: Journal = { op: 'restore', item, moves, at: this.now() }
    await this.journaled(journal, async () => {
      for (const m of moves) {
        await mkdir(dirname(m.to), { recursive: true })
        await moveNoOverwrite(m.from, m.to, (c) => this.markCopy(journal, m.to, c))
        await removeIfEmpty(dirname(m.from))
      }
      const ordered = [...chosen].sort(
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
        } else if (e.kind === 'collection') db.collections.put(e.record as Collection)
        else if (e.kind === 'preset') {
          const x = e.record as StylePreset
          // Its project may be gone: it comes back as a global preset.
          db.presets.put(
            x.projectId && !db.projects.get(x.projectId) ? { ...x, projectId: null } : x
          )
        } else if (e.kind === 'recipePreset') db.recipePresets.put(e.record as RecipePreset)
        // Your skill (Phase 14a): its SKILL.md is written again from the record
        // (as a copy if its name was taken meanwhile).
        else if (e.kind === 'skill') {
          if (this.o.skills) {
            const rec = e.record as SkillRecord
            // The Trash's copy of its file is the latest text: it wins over the
            // record when it's there (the record is for a backup without it).
            // If it can't be restored, nothing is removed and it can be tried again.
            const copy = files.find((f) => f.skill === rec.name)
            const onDisk = copy ? await readFile(copy.to, 'utf8').catch(() => null) : null
            const r: SkillRecord = onDisk !== null ? { ...rec, text: onDisk } : rec
            // Its name, or <name>-restored… when it's taken (and said so).
            const name = await this.o.skills.freeName(r.name)
            await this.o.skills.restore(r, name)
            if (name !== r.name) renamed.push(this.o.skills.fileOf(name))
            // The Trash's copy of its file goes now that its text is back as the skill.
            for (const f of files)
              if (f.skill === r.name && (await exists(f.to))) {
                await assertTrashFile(f.to, root, item.id)
                await unlink(f.to)
                await removeIfEmpty(dirname(f.to))
              }
          }
        } else {
          const a = e.record as Asset
          db.assets.put({ ...a, path: newPaths.get(a.path) ?? a.path })
        }
      }
      this.store.update((d) => {
        d.items = d.items.filter((i) => i.id !== item.id)
        if (rest)
          d.items.push({
            ...rest,
            entries: rest.entries.map((e) => {
              if (e.kind !== 'image') return e
              const a = e.record as Asset
              const moved = newPaths.get(a.path)
              return moved ? { ...e, record: { ...a, path: moved } } : e
            })
          })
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
    const shared = await this.lastUsers(new Set(chosen.map((i) => i.id)))
    for (const o of shared) {
      files += o.sidecar ? 2 : 1
      bytes += o.bytes + (o.sidecar?.bytes ?? 0)
    }
    const token = randomBytes(16).toString('hex')
    const expiresAt = this.now() + DELETE_TOKEN_MS
    // Older tokens that expired are forgotten.
    for (const [t, p] of this.pending) if (p.expiresAt < this.now()) this.pending.delete(t)
    // The token holds exactly what you were shown: deleting never removes a
    // shared file the confirmation didn't count (one that turned up since).
    this.pending.set(token, { ids: chosen.map((i) => i.id), shared, expiresAt })
    return { token, items: chosen.length, files, bytes, expiresAt }
  }

  /** Step two: delete for good, only with a token from prepareDelete. */
  async deleteForever(token: string): Promise<DeleteResult> {
    const p = typeof token === 'string' ? this.pending.get(token) : undefined
    if (!p) throw new Error('Deleting for good needs a fresh confirmation.')
    this.pending.delete(token)
    if (p.expiresAt < this.now()) throw new Error('That confirmation expired. Try again.')
    return this.serial(() => this.remove(p.ids, p.shared))
  }

  /** Items in the Trash for longer than `days` (only when you turned on automatic emptying). */
  purgeOlderThan(days: number): Promise<DeleteResult> {
    return this.serial(async () => {
      if (!(days > 0)) return { deleted: 0, unavailable: [], failed: [] }
      const cutoff = this.now() - days * 86_400_000
      const old = this.store.value.items.filter((i) => i.trashedAt < cutoff).map((i) => i.id)
      if (!old.length) return { deleted: 0, unavailable: [], failed: [] }
      log.info(`Emptying ${old.length} Trash item(s) older than ${days} days (setting is on)`)
      return this.remove(old, await this.lastUsers(new Set(old)))
    })
  }

  /** Deleting for good, journaled: once confirmed, an interrupted delete is finished at the next start. */
  private async remove(ids: string[], shared: SharedDelete[]): Promise<DeleteResult> {
    await this.writeJournal({ op: 'delete', ids, shared, at: this.now() })
    const out = await this.removeNow(ids, shared)
    await this.clearJournal()
    return out
  }

  /**
   * Delete items for good, and the shared library files in `allowed` (what
   * you confirmed) that still qualify. A shared file that can't be deleted
   * (open in another app) keeps its items in the Trash, to try again.
   */
  private async removeNow(ids: string[], allowed: readonly SharedDelete[]): Promise<DeleteResult> {
    const wanted = new Set(ids)
    const items = this.store.value.items.filter((i) => wanted.has(i.id))
    const done = new Set<string>()
    const unavailable: string[] = []
    const failed = new Set<string>()
    const fail = (item: StoredItem, err: unknown): void => {
      // The item stays in the Trash, and the caller is told which one and why.
      if (err instanceof FileUnavailableError) unavailable.push(item.label)
      else failed.add(item.label)
      log.warn(`Couldn't delete Trash item ${item.id}: ${(err as Error).message}`)
    }
    // First, every item's folders must be reachable (nothing is deleted yet).
    const ready: StoredItem[] = []
    for (const item of items) {
      try {
        // Its library can't be reached (a disconnected drive): the item stays, so
        // the file isn't left behind without a record; deleting works once it's
        // back. (A library folder that was deleted, on a drive that's here, has
        // nothing left to delete.)
        for (const f of item.files) {
          const root = item.trashRoot ?? dirname(dirname(f.to))
          if ((await reachability(dirname(root))) === 'unreachable')
            throw new FileUnavailableError(item.label, f.to)
        }
        for (const k of item.kept ?? [])
          if ((await reachability(dirname(k.path))) === 'unreachable')
            throw new FileUnavailableError(item.label, k.path)
        ready.push(item)
      } catch (err) {
        fail(item, err)
      }
    }
    // Every file deleted here passes one check (core/delete-check): inside a
    // folder taken from the current settings (the library's .trash folder, or
    // the library for a file left in place; never trash.json's), its bytes
    // what was recorded, and nothing else using it. Anything else stays on
    // disk and is counted.
    const library = this.o.libraryDir()
    const trashDir = join(library, TRASH_DIR)
    const used = this.usedBesides(new Set(ready.map((i) => i.id)))
    let left = 0
    const unlinkChecked = async (p: string, root: string, sha?: string): Promise<void> => {
      const c = await mayDelete(p, root, sha, used)
      if (c === 'no') left++
      if (c !== 'yes') return
      await unlink(p).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err
      })
    }
    // Shared files whose last images are these (an item that stays still uses
    // its files), only those you confirmed, and only if they're still the same.
    const ok = new Map(allowed.map((o) => [o.path.toLowerCase(), o]))
    const blocked = new Set<string>()
    for (const o of await this.lastUsers(new Set(ready.map((i) => i.id)))) {
      const want = ok.get(o.path.toLowerCase())
      if (!want || want.sha256 !== o.sha256) continue
      const sidecar = o.sidecar && want.sidecar?.sha256 === o.sidecar.sha256 ? o.sidecar : null
      try {
        // Its sidecar first: if the image can't go, it's still whole, and a retry finishes.
        if (sidecar) await unlinkChecked(sidecar.path, library, sidecar.sha256)
        await unlinkChecked(o.path, library, o.sha256)
      } catch (err) {
        for (const h of o.holders) blocked.add(h)
        log.warn(`Couldn't delete a shared image file: ${(err as Error).message}`)
      }
    }
    for (const item of ready) {
      if (blocked.has(item.id)) {
        fail(item, new Error('a shared image file in the library couldn’t be removed'))
        continue
      }
      try {
        // Only files the Trash moved, inside the current library's own .trash
        // folder (no links); a file trash.json places anywhere else stays.
        const real = item.files.length ? await trustedTrashDir(trashDir, library, false) : null
        for (const f of item.files) {
          if (!real || !same(dirname(f.to), join(trashDir, item.id))) {
            if (await lstat(f.to).catch(() => null)) left++
            continue
          }
          await assertTrashFile(f.to, trashDir, item.id)
          await unlinkChecked(f.to, trashDir, f.sha256 ?? recordedHash(item, f))
          await removeIfEmpty(dirname(f.to))
        }
        done.add(item.id)
      } catch (err) {
        fail(item, err)
      }
    }
    this.store.update((d) => {
      d.items = d.items.filter((i) => !done.has(i.id))
    })
    await this.store.flush()
    if (this.o.onDeleted && done.size)
      left += await this.o
        .onDeleted(items.filter((i) => done.has(i.id)).flatMap((i) => i.entries))
        .then((n) => n ?? 0)
        .catch((err: unknown) => {
          log.warn(`After deleting: ${(err as Error).message}`)
          return 0
        })
    if (left) log.info(`Emptying the Trash left ${left} file(s) on disk (not provably the Trash's)`)
    return { deleted: done.size, unavailable, failed: [...failed], ...(left ? { left } : {}) }
  }

  /**
   * The kept files of items `ids` (left in place because another image used
   * them when trashed) that nothing else uses now: no image record, and no
   * other Trash item. Only a regular file in that item's library whose bytes
   * are still what was recorded then, never a link; its sidecar only if it's
   * still that sidecar too.
   */
  private async lastUsers(ids: ReadonlySet<string>): Promise<SharedDelete[]> {
    const used = new Set(this.o.db.assets.list().map((a) => a.path.toLowerCase()))
    for (const i of this.store.value.items) {
      if (ids.has(i.id)) continue
      for (const p of pathsInPlace(i)) used.add(p.toLowerCase())
    }
    const checked = new Map<string, SharedDelete | null>()
    // The current library (from settings), never the one trash.json names.
    const library = this.o.libraryDir()
    for (const i of this.store.value.items) {
      if (!ids.has(i.id)) continue
      for (const k of i.kept ?? []) {
        const key = k.path.toLowerCase()
        if (used.has(key)) continue
        if (checked.has(key)) {
          checked.get(key)?.holders.push(i.id)
          continue
        }
        checked.set(key, await stillKept(k, library, i.id))
      }
    }
    return [...checked.values()].filter((o): o is SharedDelete => !!o)
  }

  /**
   * Every path something other than items `ids` uses (lower-cased): live
   * images, and the other Trash items' images in place (not the old name of a
   * file they moved), moved files and kept files. Deleting for good never
   * removes one of these.
   */
  private usedBesides(ids: ReadonlySet<string>): Set<string> {
    const used = new Set(this.o.db.assets.list().map((a) => a.path.toLowerCase()))
    for (const i of this.store.value.items) {
      if (ids.has(i.id)) continue
      for (const p of pathsInPlace(i)) used.add(p.toLowerCase())
      for (const f of i.files) used.add(f.to.toLowerCase())
      for (const k of i.kept ?? []) used.add(k.path.toLowerCase())
    }
    return used
  }

  /**
   * The library paths images in the Trash still use where they are (see
   * pathsInPlace): renaming a file one of them uses changes only the app's name.
   */
  inPlacePaths(): string[] {
    return this.store.value.items.flatMap(pathsInPlace)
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

/**
 * The paths an item's images still use where they were: every image record's
 * path except a file the Trash moved into its own folder. A moved file's old
 * name is free (a new image can be saved under it), so it never makes that
 * new image's file count as shared.
 */
function pathsInPlace(i: StoredItem): string[] {
  const moved = new Set(i.files.map((f) => f.from.toLowerCase()))
  return i.entries
    .filter((e) => e.kind === 'image')
    .map((e) => (e.record as Asset).path)
    .filter((p): p is string => !!p && !moved.has(p.toLowerCase()))
}

/** "Image “fox”", or "12 images". */
function imagesLabel(list: readonly Pick<Asset, 'name'>[]): string {
  return list.length === 1 ? `Image “${list[0].name}”` : `${list.length} images`
}

const sha256Of = sha256File

/** A file's hash to record when it's moved into the Trash ({} if it can't be read). */
async function hashOf(path: string): Promise<{ sha256?: string }> {
  const sha256 = await sha256File(path)
  return sha256 ? { sha256 } : {}
}

/** An older moved file with no hash of its own: its image record's (never a sidecar's or a skill's). */
function recordedHash(item: StoredItem, f: TrashedFile): string | undefined {
  if (f.sidecarFor || f.skill) return undefined
  const key = f.from.toLowerCase()
  for (const e of item.entries)
    if (e.kind === 'image' && (e.record as Asset).path?.toLowerCase() === key)
      return (e.record as Asset).sha256 || undefined
  return undefined
}

/** A shared file staying in place for another image: what it is now (null if it can't be proven). */
async function keptFile(a: Asset, library: string): Promise<KeptFile | null> {
  const st = await lstat(a.path).catch(() => null)
  if (!st?.isFile() || st.isSymbolicLink() || !isInside(a.path, library)) return null
  const sha256 = await sha256Of(a.path)
  if (!sha256) return null
  const sc = await ownSidecar(a.path, a)
  const scSt = sc ? await lstat(sc).catch(() => null) : null
  const scSha = sc && scSt?.isFile() && !scSt.isSymbolicLink() ? await sha256Of(sc) : null
  return {
    path: a.path,
    sha256,
    bytes: st.size,
    ...(sc && scSha && scSt ? { sidecar: { path: sc, sha256: scSha, bytes: scSt.size } } : {})
  }
}

/** A kept file, if it's still the same file (and its sidecar, if that is too). */
async function stillKept(
  k: KeptFile,
  library: string,
  holder: string
): Promise<SharedDelete | null> {
  if (!isInside(k.path, library)) return null
  const st = await lstat(k.path).catch(() => null)
  if (!st?.isFile() || st.isSymbolicLink()) return null
  if ((await sha256Of(k.path)) !== k.sha256) return null
  let sidecar: KeptFile['sidecar']
  if (k.sidecar && isInside(k.sidecar.path, library)) {
    const s = await lstat(k.sidecar.path).catch(() => null)
    if (s?.isFile() && !s.isSymbolicLink() && (await sha256Of(k.sidecar.path)) === k.sidecar.sha256)
      sidecar = { ...k.sidecar, bytes: s.size }
  }
  return {
    path: k.path,
    sha256: k.sha256,
    bytes: st.size,
    ...(sidecar ? { sidecar } : {}),
    library,
    holders: [holder]
  }
}
