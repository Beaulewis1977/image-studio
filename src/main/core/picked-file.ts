// A file you picked in the native file dialog, read safely (Phase 9b's audio
// picker; Phase 11's image and file picker use the same helper): where it
// really is is looked up once (links, junctions and shortcuts' targets
// followed); the app's own data folder (keys, records) is refused by that real
// place; then the file is opened once, and its size checked (before anything
// is read), its read and its copy are all done on that one handle.

import { open, realpath } from 'node:fs/promises'
import { isInside } from './safe-paths'

export interface PickedFile {
  /** Where the file really is. */
  real: string
  bytes: Uint8Array
}

export interface PickOptions {
  dataDir: string
  /** The error for a message (each picker has its own error type). */
  fail: (message: string) => Error
  /** Said when the file is in the app's own data folder. */
  refused: string
  /** The most bytes taken for this file (by its real path), checked before it's read. */
  maxBytes: (real: string) => number
  tooLarge: (size: number, max: number) => string
  /** More checks on the real path before it's opened (its extension, say). */
  check?: (real: string) => void
}

export async function readPickedFile(path: string, o: PickOptions): Promise<PickedFile> {
  const unreadable = (): Error => o.fail('That file couldn’t be read.')
  const real = await realpath(path).catch(() => null)
  if (!real) throw unreadable()
  const data = await realpath(o.dataDir).catch(() => o.dataDir)
  if (isInside(real, data) || isInside(real, o.dataDir)) throw o.fail(o.refused)
  o.check?.(real)
  const max = o.maxBytes(real)
  const fh = await open(real, 'r').catch(() => null)
  if (!fh) throw unreadable()
  let bytes: Uint8Array
  try {
    const st = await fh.stat()
    if (!st.isFile()) throw unreadable()
    if (st.size === 0) throw o.fail('The file is empty.')
    if (st.size > max) throw o.fail(o.tooLarge(st.size, max))
    bytes = await fh.readFile().then(
      (b) => new Uint8Array(b),
      () => {
        throw unreadable()
      }
    )
  } finally {
    await fh.close()
  }
  // It grew while it was read: still refused.
  if (bytes.byteLength > max) throw o.fail(o.tooLarge(bytes.byteLength, max))
  return { real, bytes }
}
