// The path guard for PC file access (Phase 12a, hard rule 9). Every access
// to an approved folder goes through here at the moment it happens (listing,
// search, a thumbnail, a preview, an attach, Show in folder); nothing is
// remembered from an earlier check.
//
// The window never sends a path: only an approved folder's id and the names
// below it. resolve():
//  1. the id is in the list of approved folders as it is now;
//  2. the folder is still itself: a folder, not a link, its real path still
//     exactly the one recorded when you approved it, and its identity (the
//     volume's serial number and the folder's file id) still the one recorded
//     then: another folder or drive at the same path isn't it (else it's
//     paused, or offline when its drive isn't there), and still one that may
//     be approved;
//  3. every name passes nameProblem() (no `..`, no `:`, no device names…);
//  4. walking down, each step is looked at with lstat: it exists, and none is
//     a link, junction or mount point (never followed, not even to somewhere
//     inside the same folder);
//  5. the target's real path equals, character for character, the folder's
//     real path plus the names: an 8.3 short name, another letter case or
//     anything a link changed leads elsewhere, and is refused;
//  6. no name below the folder is a key or credential name, and the target
//     isn't in the app's data folder;
//  7. a file with more than one name (a hard link) is refused: its other name
//     could be anywhere, the data folder included.
// read() then opens the file once and checks, on that handle, that it's the
// same file the walk found (a swap for a link or another file in between is
// refused), a regular file, and within its size limit before a byte is read;
// it reads only from that handle. Shortcuts (.lnk, .url) are never read.
// Once the file is open, the approved folder itself is checked again
// (sameRoot: its identity and real path), so a folder replaced while the
// names below it were walked is refused before a byte is read; the explorer
// does the same after a search and before Show in folder (a listing's last
// resolve() does it). Known limit: without native code a read can't be tied
// to the folder's handle, so a folder replaced and put back entirely
// between two checks isn't seen.
//
// Each approval has a generation (one per entry in the list: removing the
// folder ends it, adding it again starts a new one). A Resolved carries the
// generation it was checked under; live() refuses it once that has ended.
// The guard checks it before a read opens the file and after it (not
// between a read's pieces: a read under way finishes, and what it read is
// dropped); the explorer checks it before each step of a listing or search
// and before it returns anything.
//
// Approving a folder (checkPicked) looks up the picked folder's real path
// and identity, and refuses a drive's root, a network or UNC path, the app's data folder
// (in it, or holding it), Windows, Program Files, ProgramData and AppData (in
// them, or holding one), and a key or credential folder.

import type { BigIntStats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  isCredentialName,
  isShortcutName,
  nameProblem,
  ONLINE_ONLY_MIN_BYTES,
  REFUSED,
  type ApprovedFolder,
  type FolderState,
  type RefusalCode
} from '@shared/files'
import { reachability } from '../core/file-moves'
import { isInside } from '../core/safe-paths'

/** Why an access (or an approval) was refused: its code, and the words to show. */
export class FileAccessError extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string = REFUSED[code]
  ) {
    super(message)
    this.name = 'FileAccessError'
  }
}

function refuse(code: RefusalCode, message?: string): never {
  throw new FileAccessError(code, message)
}

export interface GuardDeps {
  /** The app's own data folder: never approved, never read. */
  dataDir: string
  /** Windows, Program Files (both), ProgramData, AppData: never approved, nor a folder holding one. */
  systemDirs: readonly string[]
  /** The approved folders as they are now (read at every access). */
  folders: () => readonly ApprovedFolder[]
}

/** A target that passed the guard. */
export interface Resolved {
  folder: ApprovedFolder
  /** The approval's generation this was checked under (live() refuses it once it has ended). */
  gen: number
  names: string[]
  /** The folder's real path plus the names: equal to the target's own real path. */
  path: string
  /** What lstat found for the target (the folder itself when there are no names). */
  st: BigIntStats
}

export interface FolderStatus {
  state: FolderState
  code?: RefusalCode
}

/** A folder you picked that may be approved: its real path and identity. */
export interface PickedFolder {
  real: string
  volume: string
  fileId: string
}

/** A folder's identity as file-access.json keeps it: its volume and file id, in decimal. */
export const identityOf = (st: BigIntStats): Pick<PickedFolder, 'volume' | 'fileId'> => ({
  volume: st.dev.toString(),
  fileId: st.ino.toString()
})

/**
 * The folders that are never approved, nor a folder holding one: Windows,
 * Program Files (both), ProgramData, and AppData (Roaming, Local and
 * LocalLow are in it), from Windows' own settings, and the usual places in
 * case one isn't set.
 */
export function systemFolders(env: NodeJS.ProcessEnv): string[] {
  const out = [
    env.SystemRoot,
    env.windir,
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    env.ProgramW6432,
    env.ProgramData,
    env.APPDATA,
    env.LOCALAPPDATA,
    'C:\\Windows',
    'C:\\Program Files',
    'C:\\Program Files (x86)',
    'C:\\ProgramData'
  ]
  for (const p of [env.APPDATA, env.LOCALAPPDATA])
    if (p && /[\\/](?:roaming|local)$/i.test(p)) out.push(dirname(p))
  return [...new Set(out.filter((p): p is string => !!p && isAbsolute(p)))]
}

/**
 * OneDrive's own folders on this PC, from its environment variables
 * (OneDrive, OneDriveConsumer, OneDriveCommercial). Phase 12b.
 */
export function oneDriveFolders(env: NodeJS.ProcessEnv): string[] {
  const out = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial]
  return [...new Set(out.filter((p): p is string => !!p && isAbsolute(p)))]
}

/**
 * A folder name the AI's file tools never go into (round 2 of the review):
 * one starting with "OneDrive", in any letter case (OneDrive's own folders
 * are named so), wherever it is below an approved folder, and (round 3) in
 * the approved folder's own path too (inOneDrive).
 */
export function oneDriveNamed(name: string): boolean {
  return /^onedrive/i.test(name)
}

/**
 * A folder in OneDrive (Phase 12b, round 1 of the review): inside one of
 * OneDrive's folders or holding one (round 2: an approved parent would
 * reach it below), or with a folder whose name starts with "OneDrive" (any
 * letter case, the same rule as below an approved folder: round 3) anywhere
 * on its path, itself included. A small online-only file there can't be
 * told from one on the disk without native code (it takes no room either
 * way), and reading it would download it before your OK: so the AI never
 * reads a folder in OneDrive. The switch, the check at start and every AI
 * access (FolderStore.aiOn) use it.
 */
export function inOneDrive(paths: readonly string[], oneDrive: readonly string[]): boolean {
  return paths.some(
    (p) =>
      oneDrive.some((d) => isInside(p, d) || isInside(d, p)) || p.split(/[\\/]/).some(oneDriveNamed)
  )
}

/** Probably online-only (OneDrive Files On-Demand): bigger than a few KB, with no room taken on the disk. */
export function isOnlineOnly(st: BigIntStats): boolean {
  return st.isFile() && st.size >= BigInt(ONLINE_ONLY_MIN_BYTES) && st.blocks === 0n
}

/** A path and a folder: one inside the other, either way (or the same). */
const touches = (a: string, b: string): boolean => isInside(a, b) || isInside(b, a)

export class FileGuard {
  private roots: Promise<{ data: string[]; system: string[] }> | undefined
  /** Each approval's generation, by its entry in the list (a new entry: a new generation). */
  private readonly gens = new WeakMap<ApprovedFolder, number>()
  private lastGen = 0

  constructor(private readonly d: GuardDeps) {}

  /** The data folder and the system folders, as given and as their real paths (looked up once). */
  private known(): Promise<{ data: string[]; system: string[] }> {
    this.roots ??= (async () => {
      const both = async (p: string): Promise<string[]> => [p, await realpath(p).catch(() => p)]
      return {
        data: await both(this.d.dataDir),
        system: (await Promise.all(this.d.systemDirs.filter(Boolean).map(both))).flat()
      }
    })()
    return this.roots
  }

  /**
   * Why a folder (by its real path) may not be approved, or null. The list's
   * own rules (nesting, how many) are the store's.
   */
  async approvalProblem(real: string): Promise<RefusalCode | null> {
    if (/^[\\/]{2}/.test(real)) return 'network'
    if (!/^[A-Za-z]:[\\/]/.test(real)) return 'not-a-folder'
    if (/^[A-Za-z]:[\\/]?$/.test(real)) return 'drive-root'
    const { data, system } = await this.known()
    if (data.some((p) => touches(real, p))) return 'data-folder'
    if (system.some((p) => touches(real, p))) return 'system'
    if (real.split(/[\\/]/).some((n) => n && isCredentialName(n))) return 'credential-folder'
    return null
  }

  /**
   * A folder you picked in the folder picker: its real path and identity, if
   * it may be approved (else a FileAccessError). A `\\server\share` path is
   * refused before anything is looked up on it. A mapped drive (Z:\…) is
   * known to be a network folder only from its real path, so looking that up
   * may already contact the share (as the folder picker itself may have)
   * before it's refused: a Known limit. Nothing is looked up on the network
   * path it gives.
   */
  async checkPicked(picked: string): Promise<PickedFolder> {
    if (typeof picked !== 'string' || !isAbsolute(picked)) refuse('not-a-folder')
    if (/^[\\/]{2}/.test(picked)) refuse('network')
    const real = await realpath(picked).catch(() => null)
    if (!real) return refuse('unreadable')
    // The rules before anything else is looked up: a mapped drive's real path
    // is its \\server\share path, refused here (finding that out may already
    // have reached the share; nothing more is asked of it).
    const problem = await this.approvalProblem(real)
    if (problem) refuse(problem)
    const st = await lstat(real, { bigint: true }).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return refuse('not-a-folder')
    return { real, ...identityOf(st) }
  }

  /** Where an approved folder stands now: ok, offline (its drive isn't there) or paused. */
  async status(f: ApprovedFolder): Promise<FolderStatus> {
    const problem = await this.approvalProblem(f.real)
    if (problem) return { state: 'paused', code: problem }
    const st = await lstat(f.real, { bigint: true }).catch(() => null)
    if (!st)
      return (await reachability(f.real)) === 'unreachable'
        ? { state: 'offline', code: 'offline' }
        : { state: 'paused', code: 'paused' }
    if (st.isSymbolicLink() || !st.isDirectory()) return { state: 'paused', code: 'paused' }
    // The folder you approved, not another one (or another drive) at its path.
    const now = identityOf(st)
    if (now.volume !== f.volume || now.fileId !== f.fileId)
      return { state: 'paused', code: 'paused' }
    const real = await realpath(f.real).catch(() => null)
    if (real !== f.real) return { state: 'paused', code: 'paused' }
    return { state: 'ok' }
  }

  /** The approved folder with this id, as the list is now. */
  private folder(id: string): ApprovedFolder {
    const f = this.d.folders().find((x) => x.id === id)
    return f ?? refuse('not-approved')
  }

  /** An approval's generation: its entry's own number, given the first time it's asked for. */
  private genOf(f: ApprovedFolder): number {
    let g = this.gens.get(f)
    if (g === undefined) this.gens.set(f, (g = ++this.lastGen))
    return g
  }

  /** Still approved: the same entry, in the same generation (removed, or added again: no). */
  stillApproved(r: Pick<Resolved, 'folder' | 'gen'>): boolean {
    const now = this.d.folders().find((x) => x.id === r.folder.id)
    return !!now && now.real === r.folder.real && this.genOf(now) === r.gen
  }

  /** Refuse once the approval `r` was checked under has ended (the folder was removed). */
  live(r: Pick<Resolved, 'folder' | 'gen'>): void {
    if (!this.stillApproved(r)) refuse('removed')
  }

  /**
   * The approved folder is still the one you approved, as status() checks it
   * (its identity and real path as recorded then); else refused. Checked
   * again after a file is opened, before a preview made from a file's
   * details only (nothing read), after a search and before Show in folder:
   * a folder replaced after resolve()'s first look at it (so the walk below
   * it found the replacement's names) is refused.
   */
  async sameRoot(r: Pick<Resolved, 'folder'>): Promise<void> {
    const s = await this.status(r.folder)
    if (s.state !== 'ok') refuse(s.code ?? 'paused')
  }

  /**
   * Check an access to `names` below the approved folder `id`. `want`: what
   * the target must be (a file, a folder, or either). Throws a FileAccessError.
   */
  async resolve(
    id: string,
    names: readonly string[],
    want: 'file' | 'folder' | 'any' = 'any'
  ): Promise<Resolved> {
    const folder = this.folder(id)
    const gen = this.genOf(folder)
    const status = await this.status(folder)
    if (status.state !== 'ok') refuse(status.code ?? 'paused')
    for (const n of names) {
      if (nameProblem(n)) refuse('bad-name')
      if (isCredentialName(n)) refuse('credential')
    }
    // The approved folder itself, then each step down: never a link.
    let path = folder.real
    let st = await lstat(path, { bigint: true }).catch(() => null)
    if (!st || st.isSymbolicLink() || !st.isDirectory()) refuse('paused')
    for (const n of names) {
      path = join(path, n)
      // A name below a file isn't there (Windows says so itself).
      const next = await lstat(path, { bigint: true }).catch((e: NodeJS.ErrnoException) => e)
      if (next instanceof Error)
        refuse(next.code === 'ENOENT' || next.code === 'ENOTDIR' ? 'not-found' : 'unreadable')
      st = next
      if (st.isSymbolicLink()) refuse('link')
    }
    // Exactly where the names say, character for character.
    const real = await realpath(path).catch(() => null)
    if (!real) return refuse('not-found')
    if (real !== path) refuse('elsewhere')
    // A second check (the rules above already keep it out): never the data folder.
    const { data } = await this.known()
    if (data.some((p) => isInside(real, p))) refuse('data-folder')
    const target = st as BigIntStats
    if (want === 'file' && !target.isFile()) refuse('not-a-file')
    if (want === 'folder' && !target.isDirectory()) refuse('not-a-folder')
    if (target.isFile() && target.nlink > 1n) refuse('hard-link')
    const out: Resolved = { folder, gen, names: [...names], path, st: target }
    this.live(out)
    return out
  }

  /**
   * Read a file that resolve() passed: opened once; on that handle the same
   * file (volume and file id) as resolve()'s lstat, a regular file with one
   * name, at most `maxBytes` (checked before reading, and again as it's read);
   * the approved folder still the one you approved (sameRoot) before a byte
   * is read; every byte from that handle. Never opened once the folder was
   * removed, and dropped if it was removed while it was read.
   */
  async read(r: Resolved, maxBytes: number): Promise<Uint8Array> {
    const name = r.names.at(-1) ?? ''
    if (!name) refuse('not-a-file')
    if (isShortcutName(name)) refuse('shortcut')
    this.live(r)
    const fh = await open(r.path, 'r').catch(() => null)
    if (!fh) return refuse('unreadable')
    let bytes: Uint8Array
    try {
      const st = await fh.stat({ bigint: true }).catch(() => null)
      if (!st) return refuse('unreadable')
      if (!st.isFile()) refuse('not-a-file')
      if (st.ino !== r.st.ino || st.dev !== r.st.dev) refuse('changed')
      if (st.nlink > 1n) refuse('hard-link')
      if (st.size > BigInt(maxBytes)) refuse('too-large')
      // The file is open: the approved folder itself, again. One replaced
      // while the names were walked (its replacement's file is what's open)
      // is refused here, before anything is read.
      await this.sameRoot(r)
      bytes = await readAtMost(fh, maxBytes)
    } finally {
      await fh.close().catch(() => undefined)
    }
    this.live(r)
    return bytes
  }
}

/** Everything from the handle's position on, refused once it passes `max` bytes. */
async function readAtMost(fh: FileHandle, max: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const room = max + 1 - total
    const b = Buffer.allocUnsafe(Math.min(1024 * 1024, room))
    const { bytesRead } = await fh
      .read(b, 0, b.length, null)
      .catch(() => refuse('unreadable') as never)
    if (!bytesRead) break
    total += bytesRead
    chunks.push(b.subarray(0, bytesRead))
    if (total > max) refuse('too-large')
  }
  return new Uint8Array(Buffer.concat(chunks, total))
}
