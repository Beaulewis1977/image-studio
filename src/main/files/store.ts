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

import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import { z } from 'zod'
import { MAX_FOLDERS, type ApprovedFolder } from '@shared/files'
import { JsonStore } from '../core/json-store'
import { log } from '../core/logger'
import { isInside } from '../core/safe-paths'
import { FileAccessError, type FileGuard } from './guard'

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
  return { version: 1, folders: out }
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

  constructor(
    path: string,
    roots: readonly string[],
    private readonly guard: FileGuard,
    private readonly now: () => number = Date.now
  ) {
    this.store = new JsonStore<FileAccessFile>(path, roots, empty, { parse: parseFolders })
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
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
      this.store.set({ version: 1, folders: [...list, entry] })
      try {
        await this.store.flush()
        // The whole list as it is now was written (an earlier unsaved removal too).
        this.unsaved = false
      } catch (err) {
        // Not saved: not approved (only this entry goes; anything else as it is now).
        this.store.set({
          version: 1,
          folders: this.store.value.folders.filter((f) => f.id !== entry.id)
        })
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
    this.store.set({ version: 1, folders: this.store.value.folders.filter((f) => f.id !== id) })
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
