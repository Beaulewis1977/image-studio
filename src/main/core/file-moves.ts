// Moving files without ever replacing one, and telling files apart after an
// interrupted move. Moved here unchanged from src/main/services/trash.ts
// (Phase 4), so the Trash and the gallery's rename, Locate… and import share
// one implementation.

import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { link, lstat, open, stat, unlink, type FileHandle } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { guardWrite } from './write-guard'

/**
 * A copy-based move's progress (drives without hard links), by destination:
 * - `creating`: about to create the destination (it may be someone else's file
 *   if that failed): never ours to delete.
 * - `copying`: the app created the destination (its identity recorded); the copy
 *   may be incomplete, and the source hasn't been removed.
 * - `copied`: the copy is complete and on disk; then the source is removed.
 */
export interface CopyMark {
  state: 'creating' | 'copying' | 'copied'
  /** The destination's file identity (volume and file id) once the app created it. */
  dev?: string
  ino?: string
}
export type CopyMarks = Record<string, CopyMark>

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
 * (copyMove, then the original is removed). Interrupted in between, both
 * names exist; recovery tells that case apart (sameFile) and keeps the file.
 */
export function moveNoOverwrite(
  from: string,
  to: string,
  mark?: (m: CopyMark | null) => Promise<void>
): Promise<void> {
  // Never cut short by a forced quit: finished, or not started.
  return guardWrite(() => moveNow(from, to, mark))
}

async function moveNow(
  from: string,
  to: string,
  mark?: (m: CopyMark | null) => Promise<void>
): Promise<void> {
  try {
    await link(from, to)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? ''
    if (code === 'EEXIST') throw new WontOverwriteError(to)
    if (!NO_LINKS.has(code)) throw err
    await copyMoveNow(from, to, mark)
    return
  }
  await unlink(from)
}

/**
 * The copy-based move (drives without hard links). Each step is in the
 * journal (on disk) before the next one:
 *  1. `creating`, then the destination is created exclusively (never an
 *     existing file; if one is there, the move stops and it's left alone);
 *  2. `copying` with the new file's identity (so recovery can prove the file
 *     it finds there is the one the app made), then the bytes are copied
 *     through that handle (every byte: short writes are written again) and
 *     synced, and the copy's size must match the source's;
 *  3. `copied`; only then is the source removed.
 */
export function copyMove(
  from: string,
  to: string,
  mark?: (m: CopyMark | null) => Promise<void>
): Promise<void> {
  return guardWrite(() => copyMoveNow(from, to, mark))
}

async function copyMoveNow(
  from: string,
  to: string,
  mark?: (m: CopyMark | null) => Promise<void>
): Promise<void> {
  await mark?.({ state: 'creating' })
  let out
  try {
    out = await open(to, 'wx')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
      // Someone else's file: not ours, never touched (the mark is withdrawn).
      await mark?.(null)
      throw new WontOverwriteError(to)
    }
    throw e
  }
  let id: { dev: string; ino: string }
  try {
    const st = await out.stat({ bigint: true })
    id = { dev: String(st.dev), ino: String(st.ino) }
    await mark?.({ state: 'copying', ...id })
    const src = await open(from, 'r')
    let copied = 0
    let size: number
    try {
      const buf = Buffer.allocUnsafe(1 << 20)
      for (;;) {
        const { bytesRead } = await src.read(buf, 0, buf.length, copied)
        if (!bytesRead) break
        await writeFully(out, buf, bytesRead, copied)
        copied += bytesRead
      }
      size = (await src.stat()).size
    } finally {
      await src.close()
    }
    await out.sync()
    // Only a complete copy counts: the source stays until the copy has every byte.
    const written = (await out.stat()).size
    if (copied !== size || written !== size)
      throw new Error(`The copy of ${basename(from)} is incomplete (${written} of ${size} bytes)`)
  } finally {
    await out.close()
  }
  await mark?.({ state: 'copied', ...id })
  await unlink(from)
}

/**
 * Write a new file, never over one, and never seen half-written: the bytes go
 * to a hidden-in-plain-sight `<name>.<random>.part` next to it first (every
 * byte, synced), then the file appears under its name in one step (a hard
 * link, which refuses an existing name), and the part file goes. Cut short
 * at any moment (a forced quit), the name is either missing or complete; at
 * worst a `.part` file is left.
 *
 * Where links aren't possible (FAT/exFAT, some network shares) there's no way
 * (in Node) to put a finished file under a name without possibly replacing one
 * another program made there in between, so the name is claimed with an
 * exclusive create and the bytes are written into that file through its own
 * handle: nothing is ever renamed over or deleted by name, so no other file is
 * touched. There a failed write leaves the claimed file empty (truncated
 * through its handle; the error names it), and a forced quit mid-write (only
 * if the disk stalls past the quit's write wait) can leave it partial. An
 * existing name rejects with EEXIST (nothing touched).
 */
export function writeNewFile(path: string, data: Uint8Array): Promise<void> {
  return guardWrite(async () => {
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    const part = `${path}.${randomBytes(4).toString('hex')}.part`
    const fh = await open(part, 'wx')
    try {
      await writeFully(fh, buf, buf.length, 0)
      await fh.sync()
    } finally {
      await fh.close()
    }
    try {
      await link(part, path)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? ''
      if (code === 'EEXIST' || !NO_LINKS.has(code)) throw err
      await writeIntoClaim(path, buf)
    } finally {
      await unlink(part).catch(() => undefined)
    }
  })
}

/**
 * No hard links here: claim `path` (exclusive create: EEXIST if the name is
 * taken) and write every byte into that file through its handle. On a failure
 * it's emptied through the same handle (never deleted by name: by then the name
 * could be someone else's), and the error says an empty file was left.
 */
async function writeIntoClaim(path: string, buf: Buffer): Promise<void> {
  const fh = await open(path, 'wx')
  try {
    await writeFully(fh, buf, buf.length, 0)
    await fh.sync()
  } catch (err) {
    await fh.truncate(0).catch(() => undefined)
    throw new Error(
      `${(err as Error).message} (an empty ${basename(path)} was left; it can be deleted)`,
      { cause: err }
    )
  } finally {
    await fh.close()
  }
}

/**
 * Write all `length` bytes of `buf` at `position`. A write can transfer fewer
 * bytes than asked (Node returns `bytesWritten`), so the rest is written again
 * until none is left; a write that takes nothing (a full disk) is an error.
 */
export async function writeFully(
  out: Pick<FileHandle, 'write'>,
  buf: Buffer,
  length: number,
  position: number
): Promise<void> {
  let done = 0
  while (done < length) {
    const { bytesWritten } = await out.write(buf, done, length - done, position + done)
    if (!(bytesWritten > 0)) throw new Error('The disk took no more data (is it full?)')
    done += bytesWritten
  }
}

/** The file at `path` is the one recorded (same volume and file id). */
export async function isRecordedFile(path: string, m: CopyMark | undefined): Promise<boolean> {
  if (!m?.ino || !m.dev || m.ino === '0') return false
  const st = await stat(path, { bigint: true }).catch(() => null)
  return !!st && String(st.ino) === m.ino && String(st.dev) === m.dev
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

/**
 * Whether a folder can be reached now:
 * - `here`: it opens;
 * - `gone`: it isn't there, but the nearest folder above it that is opens (its
 *   drive is connected: the folder was deleted, or never made);
 * - `unreachable`: it, or the nearest thing above it, is there but can't be
 *   opened (a mount point or link whose volume isn't connected, a share that's
 *   offline, access denied), or not even its drive is there.
 * Something unreachable may come back, so nothing is concluded from what's missing in it.
 */
export async function reachability(dir: string): Promise<'here' | 'gone' | 'unreachable'> {
  const start = resolve(dir)
  for (let p = start; ;) {
    const st = await stat(p).catch((e: NodeJS.ErrnoException) => e)
    if (!(st instanceof Error)) return p === start && st.isDirectory() ? 'here' : 'gone'
    if (st.code !== 'ENOENT' && st.code !== 'ENOTDIR') return 'unreachable'
    if (await lstat(p).then(Boolean, () => false)) return 'unreachable' // leads nowhere now
    const up = dirname(p)
    if (up === p) return 'unreachable' // the drive itself isn't there
    p = up
  }
}
