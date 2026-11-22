// Moving files without ever replacing one, and telling files apart after an
// interrupted move. Moved here unchanged from src/main/services/trash.ts
// (Phase 4), so the Trash and the gallery's rename, Locate… and import share
// one implementation.

import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { link, lstat, open, rename, stat, unlink, type FileHandle } from 'node:fs/promises'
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
 * Where links aren't possible (FAT/exFAT, some network shares) the name is
 * claimed first with an empty file made exclusively (so nothing else's file is
 * ever replaced), then the complete part file is renamed over that empty
 * claim in one step. There, cut short in between, an empty file can be left
 * under the name: never a partial one. An existing name rejects with EEXIST
 * (nothing touched).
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
      await claimThenReplace(part, path)
    } finally {
      await unlink(part).catch(() => undefined)
    }
  })
}

/**
 * No hard links here: claim `path` with an empty file of the app's own
 * (exclusive create: EEXIST if the name is taken), then rename the complete
 * `part` over it. The claim is checked to still be the app's empty file just
 * before; if anything fails, the claim is removed only while it's still that.
 */
async function claimThenReplace(part: string, path: string): Promise<void> {
  const claim = await open(path, 'wx')
  let id: { dev: bigint; ino: bigint }
  try {
    const st = await claim.stat({ bigint: true })
    id = { dev: st.dev, ino: st.ino }
  } finally {
    await claim.close()
  }
  const stillOurs = async (): Promise<boolean> => {
    const st = await lstat(path, { bigint: true }).catch(() => null)
    return !!st && st.dev === id.dev && st.ino === id.ino && st.size === 0n
  }
  try {
    if (!(await stillOurs())) throw new WontOverwriteError(path)
    await rename(part, path)
  } catch (err) {
    if (await stillOurs()) await unlink(path).catch(() => undefined)
    throw err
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
