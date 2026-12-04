// The one rule for deleting a file for good (1.7.2). Emptying the Trash and
// the cleanup after it are the app's only permanent deletes, so every file
// they remove passes this check first:
// - its real path (no `..`, links or junctions) is inside `root`, a folder the
//   caller takes from the app's current settings and paths (the library's
//   .trash folder, the library for a file left in place, or the app's own
//   uploads/pending folders), never from trash.json or a record;
// - it's a regular file whose bytes match the SHA-256 recorded for it (no
//   hash recorded, or another one: it stays);
// - nothing else uses it (`used`: lower-cased paths of live images and of
//   other Trash items, moved or in place).
// Anything that fails stays on disk; the caller counts it.

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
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

export async function mayDelete(
  file: string,
  root: string,
  sha256: string | undefined,
  used: ReadonlySet<string>
): Promise<DeleteCheck> {
  const st = await lstat(file).catch((err: NodeJS.ErrnoException) =>
    err.code === 'ENOENT' ? null : undefined
  )
  if (st === null) return 'gone'
  if (!st || !st.isFile() || st.isSymbolicLink()) return 'no'
  if (!sha256 || used.has(file.toLowerCase()) || !isInside(file, root)) return 'no'
  const [real, realRoot] = await Promise.all([
    realpath(file).catch(() => null),
    realpath(root).catch(() => null)
  ])
  if (!real || !realRoot || !isInside(real, realRoot)) return 'no'
  if (used.has(real.toLowerCase())) return 'no'
  return (await sha256File(file)) === sha256 ? 'yes' : 'no'
}
