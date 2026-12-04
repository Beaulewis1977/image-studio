// The one rule for deleting a file for good (1.7.2). Emptying the Trash and
// the cleanup after it are the app's only permanent deletes, so every file
// they remove passes this check first:
// - the folder it's deleted from (`root`) is one the caller takes from the
//   app's current settings and paths (the library's .trash folder, the
//   data folder's uploads, pending, db\messages or thumbs), never from
//   trash.json or a record, and that folder's REAL path is inside the real
//   path of one of `bases` (the data folder, the library's .trash folder): a
//   junction for uploads, say, can't lead a delete anywhere else;
// - the file is a regular file (no link) whose real path is inside that
//   folder's real path;
// - for the Trash's own files and the app's copies (mayDelete): its bytes
//   match the SHA-256 recorded for it (none, or another: it stays), and
//   nothing else uses it (live images, other Trash items), compared by path
//   and by real path, so a junction can't hide a use.
// Anything that fails stays on disk; the caller counts it once.

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, realpath, unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import { isInside } from './safe-paths'

/** A file's SHA-256 (hex), or null when it can't be read. */
export async function sha256File(path: string): Promise<string | null> {
  try {
    const h = createHash('sha256')
    for await (const chunk of createReadStream(path)) h.update(chunk as Buffer)
    return h.digest('hex')
  } catch {
    return null
  }
}

/**
 * `yes`: it may be deleted. `no`: it stays (and is counted as left on disk).
 * `gone`: there's no file there (nothing to delete or count).
 */
export type DeleteCheck = 'yes' | 'no' | 'gone'

/** `root`'s real path, if it's inside the real path of one of `bases`; else null. */
export async function trustedRoot(root: string, bases: readonly string[]): Promise<string | null> {
  const real = await realpath(root).catch(() => null)
  if (!real) return null
  for (const b of bases) {
    const rb = await realpath(b).catch(() => null)
    if (rb && isInside(real, rb)) return real
  }
  return null
}

/**
 * May the app remove `file` from `root` (a cache or history file, with no
 * recorded hash)? A regular file, in a trusted root, its real path inside it.
 */
export async function mayRemove(
  file: string,
  root: string,
  bases: readonly string[]
): Promise<DeleteCheck> {
  const st = await lstat(file).catch((err: NodeJS.ErrnoException) =>
    err.code === 'ENOENT' ? null : undefined
  )
  if (st === null) return 'gone'
  if (!st || !st.isFile() || st.isSymbolicLink() || !isInside(file, root)) return 'no'
  const realRoot = await trustedRoot(root, bases)
  const real = await realpath(file).catch(() => null)
  return realRoot && real && isInside(real, realRoot) ? 'yes' : 'no'
}

/**
 * Paths something uses (live images, other Trash items), checked by path and
 * by real path. Only paths with the file's own name are resolved: a junction
 * changes the folders on the way, never the file's name (a link to the file
 * itself is never recorded: Locate… and the library refuse links).
 */
export class Uses {
  private readonly lower = new Set<string>()
  private readonly byName = new Map<string, string[]>()
  private readonly reals = new Map<string, string | null>()

  constructor(paths: Iterable<string>) {
    for (const p of paths) {
      if (!p) continue
      this.lower.add(p.toLowerCase())
      const n = basename(p).toLowerCase()
      this.byName.set(n, [...(this.byName.get(n) ?? []), p])
    }
  }

  async has(file: string, real: string): Promise<boolean> {
    if (this.lower.has(file.toLowerCase()) || this.lower.has(real.toLowerCase())) return true
    for (const p of this.byName.get(basename(file).toLowerCase()) ?? []) {
      if (!this.reals.has(p)) this.reals.set(p, await realpath(p).catch(() => null))
      if (this.reals.get(p)?.toLowerCase() === real.toLowerCase()) return true
    }
    return false
  }
}

/**
 * Delete a file that passed the check. False when it's still there (Windows
 * can let another app read a file but not delete it): the caller counts it as
 * left on disk. A file already gone counts as removed.
 */
export async function removeFile(file: string): Promise<boolean> {
  return unlink(file).then(
    () => true,
    (err: NodeJS.ErrnoException) => err.code === 'ENOENT'
  )
}

/** The Trash's own files and the app's copies: mayRemove, plus the recorded bytes and no other use. */
export async function mayDelete(
  file: string,
  root: string,
  bases: readonly string[],
  sha256: string | undefined,
  used: Uses
): Promise<DeleteCheck> {
  const c = await mayRemove(file, root, bases)
  if (c !== 'yes') return c
  if (!sha256) return 'no'
  const real = await realpath(file).catch(() => null)
  if (!real || (await used.has(file, real))) return 'no'
  return (await sha256File(file)) === sha256 ? 'yes' : 'no'
}
