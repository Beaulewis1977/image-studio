// The folders you approved for file access (Phase 12a), in file-access.json
// in the app's data folder (written atomically). Not part of settings.json,
// so Settings → Reset never touches it (like your keys and endpoints); never
// backed up, so importing a backup never approves a folder; never sent to the
// phone. Removing a folder removes only its approval: its files stay as they
// are, and nothing goes to the Trash.
//
// Adding: the guard's checks on the folder you picked (its real path and
// identity, both kept: every access checks them again), then
// the list's own rules: not inside or around an approved folder, at most 20.
// An entry only counts once it's saved. Removing takes effect at once (the
// next access is refused), even before the file is written; a removal whose
// save fails says so (it could come back after a restart), stays removed in
// memory, and is saved again a little later and when the app quits. The quit
// writes the file only then (a change not saved yet): a file that couldn't
// be read at the start (the list was empty in memory) is never replaced by
// an empty list when nothing changed.
//
// A hand-edited file can't add a folder the app wouldn't: every entry is
// checked again when the file is read, and one that fails is left out.
//
// "The AI may read" (Phase 12b): the ids of the folders the chat model's file
// tools may use, off for every folder until you turn it on (a folder approved
// before 1.12.0 too). Kept apart from the entries (an entry's own object is
// its approval's generation in the guard: switching never ends a listing or
// a preview under way). Turning it on counts only once it's saved; turning it
// off takes effect at once, like a removal (saved right after, and again when
// the app quits if that fails). Removing a folder turns it off; adding it again
// starts off.

import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import { z } from 'zod'
import { MAX_FOLDERS, REFUSED, type ApprovedFolder } from '@shared/files'
import { JsonStore } from '../core/json-store'
import { log } from '../core/logger'
import { isInside } from '../core/safe-paths'
import { FileAccessError, inOneDrive, type FileGuard } from './guard'

export const FILE_ACCESS_FILE = 'file-access.json'

const folderSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  name: z.string().min(1).max(260),
  path: z.string().min(1).max(4000),
  real: z.string().min(1).max(4000),
  volume: z.string().regex(/^\d{1,40}$/),
  fileId: z.string().regex(/^\d{1,40}$/),
  addedAt: z.number().finite()
})

interface FileAccessFile {
  version: 1
  folders: ApprovedFolder[]
  /** The folders the AI may read (Phase 12b), by id; absent: none. */
  ai?: string[]
}

const empty = (): FileAccessFile => ({ version: 1, folders: [] })

/** Any saved shape: entries that aren't valid are dropped (and said so in the log). */
export function parseFolders(raw: unknown): FileAccessFile {
  const list = (raw as { folders?: unknown } | null)?.folders
  const out: ApprovedFolder[] = []
  for (const e of Array.isArray(list) ? list : []) {
    const r = folderSchema.safeParse(e)
    if (!r.success || out.some((o) => o.id === r.data.id)) {
      log.warn('An approved folder in file-access.json couldn’t be read; it was left out.')
      continue
    }
    out.push(r.data)
  }
  // The AI's folders: only ids of folders in the list, once each.
  const ids = (raw as { ai?: unknown } | null)?.ai
  const ai = Array.isArray(ids)
    ? ids.filter(
        (id, i, all): id is string =>
          typeof id === 'string' && all.indexOf(id) === i && out.some((f) => f.id === id)
      )
    : []
  return { version: 1, folders: out, ...(ai.length ? { ai } : {}) }
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** Why `real` can't join `list` (inside or around one there), or null. */
function nestingProblem(real: string, list: readonly ApprovedFolder[]): FileAccessError | null {
  for (const f of list) {
    if (same(f.real, real) || isInside(real, f.real))
      return new FileAccessError(
        'inside-approved',
        same(f.real, real)
          ? `That folder is approved already (${f.name}).`
          : `That folder is approved already, as part of ${f.name}.`
      )
    if (isInside(f.real, real))
      return new FileAccessError(
        'around-approved',
        `That folder holds ${f.name}, which is approved already: remove it first.`
      )
  }
  return null
}

export class FolderStore {
  private readonly store: JsonStore<FileAccessFile>
  /** Changes run one at a time, each from the list the one before it left. */
  private queue: Promise<unknown> = Promise.resolve()
  /** Being saved: not approved until the save is done. */
  private readonly saving = new Set<string>()
  /** A change whose save failed (a removal): written again when the app quits. */
  private unsaved = false
  /** Being turned on for the AI: not on until its save is done. */
  private readonly pendingAi = new Set<string>()
  /** "The AI may read" was on for these at start, and they're in OneDrive: turned off (their note says so). */
  private readonly turnedOff = new Set<string>()

  constructor(
    path: string,
    roots: readonly string[],
    private readonly guard: FileGuard,
    private readonly now: () => number = Date.now,
    /** OneDrive's folders on this PC (oneDriveFolders): the AI never reads a folder in them. */
    private readonly oneDrive: readonly string[] = []
  ) {
    this.store = new JsonStore<FileAccessFile>(path, roots, empty, { parse: parseFolders })
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  /** The list and the AI's folders as they'll be kept (only ids still in the list). */
  private put(folders: ApprovedFolder[], ai: readonly string[] = this.store.value.ai ?? []): void {
    const keep = ai.filter((id) => folders.some((f) => f.id === id))
    this.store.set({ version: 1, folders, ...(keep.length ? { ai: keep } : {}) })
  }

  /** Read the file; every entry checked again (the guard's rules, nesting, how many). */
  async load(): Promise<void> {
    const { folders } = await this.store.load()
    const kept: ApprovedFolder[] = []
    for (const f of folders) {
      const problem =
        (await this.guard.approvalProblem(f.real)) ??
        nestingProblem(f.real, kept)?.code ??
        (kept.length >= MAX_FOLDERS ? 'too-many' : null)
      if (problem) {
        log.warn(
          `An approved folder in file-access.json may not be approved (${problem}); it was left out.`
        )
        continue
      }
      kept.push(f)
    }
    this.store.value.folders = kept
    const listed = (this.store.value.ai ?? []).filter((id) => kept.some((f) => f.id === id))
    // A folder in OneDrive (round 1 of the review): turned off, with a note,
    // and written so the next time it's saved (and when the app quits).
    for (const id of listed) if (this.inOneDrive(id)) this.turnedOff.add(id)
    const ai = listed.filter((id) => !this.turnedOff.has(id))
    if (this.turnedOff.size) this.unsaved = true
    if (ai.length) this.store.value.ai = ai
    else delete this.store.value.ai
  }

  /** The approved folders now (one still being saved isn't yet). */
  list(): readonly ApprovedFolder[] {
    const all = this.store.value.folders
    return this.saving.size ? all.filter((f) => !this.saving.has(f.id)) : all
  }

  /**
   * Approve the folder you picked (checked by the guard, then the list's
   * rules). A removed folder comes back only this way (there's no Undo).
   */
  add(picked: string): Promise<ApprovedFolder> {
    return this.serial(async () => {
      const { real, volume, fileId } = await this.guard.checkPicked(picked)
      // The list as it is now (a removal may have come meanwhile): checked and
      // changed with nothing awaited in between.
      const list = this.list()
      const nested = nestingProblem(real, list)
      if (nested) throw nested
      if (list.length >= MAX_FOLDERS) throw new FileAccessError('too-many')
      const entry: ApprovedFolder = {
        id: randomBytes(8).toString('hex'),
        name: basename(real) || real,
        path: picked,
        real,
        volume,
        fileId,
        addedAt: this.now()
      }
      this.saving.add(entry.id)
      this.put([...list, entry])
      try {
        await this.store.flush()
        // The whole list as it is now was written (an earlier unsaved removal too).
        this.unsaved = false
      } catch (err) {
        // Not saved: not approved (only this entry goes; anything else as it is now).
        this.put(this.store.value.folders.filter((f) => f.id !== entry.id))
        await this.store.flush().catch(() => undefined)
        throw err
      } finally {
        this.saving.delete(entry.id)
      }
      log.info('A folder was approved for file access')
      return entry
    })
  }

  /**
   * Remove an approval (your files stay as they are). Effective at once;
   * saved right after. `saved: false`: the save failed, so it could come
   * back after a restart (it stays removed now, and is saved again a little
   * later and when the app quits).
   */
  remove(id: string): Promise<{ folder: ApprovedFolder; saved: boolean } | null> {
    const gone = this.list().find((f) => f.id === id) ?? null
    if (!gone) return Promise.resolve(null)
    // Out of the list now: the next access is refused, whatever the disk does.
    this.put(this.store.value.folders.filter((f) => f.id !== id))
    return this.serial(async () => {
      const saved = await this.store.flush().then(
        () => true,
        (err: unknown) => {
          // Kept out in memory, and saved again a little later (it retries).
          log.warn(`Couldn’t save file-access.json: ${(err as Error).message}`)
          this.store.set(this.store.value)
          return false
        }
      )
      this.unsaved = !saved
      log.info('A folder was removed from file access')
      return { folder: gone, saved }
    })
  }

  /** The AI may read this approved folder (Phase 12b): never one in OneDrive. */
  aiOn(id: string): boolean {
    return (
      !this.pendingAi.has(id) &&
      (this.store.value.ai ?? []).includes(id) &&
      this.list().some((f) => f.id === id) &&
      !this.inOneDrive(id)
    )
  }

  /** The folder is in OneDrive (by its path as approved or its real path): the AI never reads it. */
  inOneDrive(id: string): boolean {
    const f = this.store.value.folders.find((x) => x.id === id)
    return !!f && inOneDrive([f.path, f.real], this.oneDrive)
  }

  /** Why "The AI may read" can't be on for this folder (in OneDrive), or nothing. */
  aiNote(id: string): string | undefined {
    if (!this.inOneDrive(id)) return undefined
    const why = REFUSED['ai-onedrive']
    return this.turnedOff.has(id) ? `“The AI may read” was turned off. ${why}` : why
  }

  /** The approved folders the AI may read, in the list's order. */
  aiFolders(): readonly ApprovedFolder[] {
    return this.list().filter((f) => this.aiOn(f.id))
  }

  /**
   * Turn "The AI may read" on or off for an approved folder (null: it isn't
   * approved). On counts only once it's saved (a save that fails throws, and
   * it stays off). Off takes effect at once; `saved: false`: the save failed,
   * so it could come back on after a restart (it's saved again a little later
   * and when the app quits).
   */
  setAi(id: string, on: boolean): Promise<{ folder: ApprovedFolder; saved: boolean } | null> {
    const folder = this.list().find((f) => f.id === id) ?? null
    if (!folder) return Promise.resolve(null)
    // Never on for a folder in OneDrive (round 1 of the review).
    if (on && this.inOneDrive(id)) return Promise.reject(new FileAccessError('ai-onedrive'))
    const without = (): string[] => (this.store.value.ai ?? []).filter((x) => x !== id)
    if (!on) {
      // Off now: the next file tool call is refused, whatever the disk does.
      this.put(this.store.value.folders, without())
      return this.serial(async () => {
        const saved = await this.store.flush().then(
          () => true,
          (err: unknown) => {
            log.warn(`Couldn’t save file-access.json: ${(err as Error).message}`)
            this.store.set(this.store.value)
            return false
          }
        )
        this.unsaved = !saved
        return { folder, saved }
      })
    }
    return this.serial(async () => {
      // Removed meanwhile: nothing to turn on.
      if (!this.list().some((f) => f.id === id)) return null
      const before = this.store.value.ai ?? []
      if (before.includes(id)) return { folder, saved: true }
      // Saved first, on only then: the store's value is what's written, so it
      // holds the id while it's written, and the AI's checks read `on` below.
      this.pendingAi.add(id)
      this.put(this.store.value.folders, [...before, id])
      try {
        await this.store.flush()
        this.unsaved = false
      } catch (err) {
        this.put(this.store.value.folders, without())
        await this.store.flush().catch(() => undefined)
        throw err
      } finally {
        this.pendingAi.delete(id)
      }
      log.info('A folder was opened to the AI’s file tools')
      return { folder, saved: true }
    })
  }

  /**
   * When the app quits: write the list only if a change isn't saved yet (a
   * removal whose save failed). Nothing changed: nothing is written, so a
   * file that couldn't be read at the start keeps its folders.
   */
  flush(): Promise<void> {
    return this.serial(async () => {
      if (!this.unsaved) return
      await this.store.flush()
      this.unsaved = false
    })
  }

  /** Saves under way, done. */
  idle(): Promise<void> {
    return this.queue.then(() => this.store.idle())
  }
}
