// The Files page's work (Phase 12a): approving and removing folders, listing
// one, searching by name, thumbnails, the preview pane, attaching a file to a
// chat's composer, and Show in folder. Read-only: nothing here writes,
// renames, moves or deletes anything in your folders, and nothing opens a
// file in another program (Show in folder only selects it in Explorer).
//
// Every call goes through the guard (guard.ts) at the moment it happens, and
// every refusal is a line in the access log (thumbnails: once per file and
// reason). The approval's generation is checked before each step of a
// listing or search, before a file is opened and after it's read, and
// before anything is returned: removing a folder stops its listings,
// searches and queued thumbnails at their next step, and nothing read from
// it is returned (an attach already past its read and its last check is
// copied in as usual). What's read:
// - listing and search: names, and lstat for each entry's kind, size and
//   date (never readdir's own kinds: Windows reports every reparse point,
//   OneDrive's files included, as a link there); links, junctions and
//   shortcuts are listed, never followed; key and credential names and names
//   the app can't use are left out (counted); each folder's identity (volume
//   and file id) and real path are checked just before it's read and again
//   after: a folder swapped meanwhile drops the listing or the whole search;
// - thumbnails: PNG, JPEG, WebP and GIF up to 64 MB, made by the gallery's
//   worker window and kept in memory only (never written to the disk), never
//   for a file that looks online-only unless you asked;
// - a preview: the file itself (an image up to 40 MP, or the first 256 KB of
//   a text file's text); over 40 MP a 512 px picture made from the same read
//   as its SHA-256 (the window attaches only once it has shown it);
//   a PDF's size only; an online-only file only once you ask;
// - an attach: the same bytes as the preview (by SHA-256; a file changed
//   since is refused), into the app through the same path as Attach images
//   and Attach a file (its checks and limits), never anything else; the
//   folder's approval is checked last after the read, before the copy (a
//   file read while approved is attached as usual).

import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { AttachResult } from '@shared/api'
import { isLargeImage } from '@shared/edits'
import {
  fileTypeOf,
  isCredentialName,
  isShortcutName,
  MAX_IMAGE_READ_BYTES,
  MAX_LEVELS,
  MAX_LIST_ENTRIES,
  nameProblem,
  PREVIEW_TEXT_CHARS,
  readLimit,
  REFUSED,
  SEARCH_LIMITS,
  type AccessLogEntry,
  type ApprovedFolder,
  type FileEntry,
  type FileFail,
  type FilePreview,
  type FileType,
  type FolderInfo,
  type FolderListing,
  type FolderResult,
  type FileResult,
  type LogTried,
  type SearchHit,
  type SearchResult
} from '@shared/files'
import { kindsWords } from '@shared/file-tools'
import { log } from '../core/logger'
import { decodeText, isPdf } from '../edits/documents'
import { inspectImage, sniffType } from '../edits/inspect'
import type { ThumbRenderer, ThumbSize } from '../gallery/thumbs'
import type { AccessLog, LogFilter } from './access-log'
import {
  FileAccessError,
  isOnlineOnly,
  oneDriveNamed,
  type FileGuard,
  type Resolved
} from './guard'
import type { FolderStore } from './store'

/** Images the app previews and attaches (by their bytes). */
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
/** Thumbnails kept in memory, at most (bytes of WebP). */
const THUMB_CACHE_BYTES = 64 * 1024 * 1024
/** Entries looked at together (lstat). */
const BATCH = 32

export interface ExplorerDeps {
  guard: FileGuard
  folders: FolderStore
  log: AccessLog
  /** Makes a WebP thumbnail from an image's bytes (the gallery's worker window). */
  render: ThumbRenderer
  /** Attach bytes exactly as Attach images / Attach a file does (attach-result.ts). */
  attach: (bytes: Uint8Array, name: string, documents: boolean) => Promise<AttachResult>
  /** Select a file or folder in Explorer (never opens it). */
  showInFolder: (path: string) => void
  /** A chat's title, for the log's "attached to". */
  chatTitle: (sessionId: string) => string | undefined
  /** Thumbnails made at once (default 2). */
  concurrency?: number
  now?: () => number
}

/** Runs at most `max` at once; the newest waiting one goes first (the tiles on screen now). */
class Slots {
  private running = 0
  private readonly waiting: (() => void)[] = []
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) await new Promise<void>((r) => this.waiting.push(r))
    this.running++
    try {
      return await fn()
    } finally {
      this.running--
      this.waiting.pop()?.()
    }
  }
}

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

/** An entry as the page lists it (null: something the app doesn't list). */
function entryOf(name: string, st: BigIntStats): FileEntry | null {
  const modified = Number(st.mtimeMs)
  if (st.isSymbolicLink()) return { name, kind: 'link', size: 0, modified }
  if (st.isDirectory()) return { name, kind: 'folder', size: 0, modified }
  if (!st.isFile()) return null
  return {
    name,
    kind: isShortcutName(name) ? 'shortcut' : 'file',
    size: Number(st.size),
    modified,
    ...(isOnlineOnly(st) ? { onlineOnly: true } : {})
  }
}

/** A name the page may list: one the guard would take, and not a key or credential. */
const listable = (name: string): boolean => !nameProblem(name) && !isCredentialName(name)

/** A folder's identity: its volume and file id. */
const identityOf = (st: BigIntStats): string => `${st.dev}:${st.ino}`

/**
 * A folder as it is on the disk now: its identity, if it's a plain folder
 * (not a link) whose real path is still exactly `path`; else null.
 */
async function folderNow(path: string): Promise<string | null> {
  const st = await lstat(path, { bigint: true }).catch(() => null)
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return null
  if ((await realpath(path).catch(() => null)) !== path) return null
  return identityOf(st)
}

/**
 * The folder read is still the one recorded before (`was`: its identity) at
 * its own real path; else what was read from it is dropped and it's refused.
 */
async function sameFolder(path: string, was: string): Promise<void> {
  if ((await folderNow(path)) !== was) throw new FileAccessError('folder-changed')
}

function tooLargeWords(type: FileType): string {
  if (type === 'text') return 'Too large to preview or attach (text files: at most 1 MB).'
  if (type === 'pdf') return 'Too large to attach (PDFs: at most 10 MB).'
  return 'Too large to preview or attach (images: at most 64 MB).'
}

export class FileExplorer {
  private readonly slots: Slots
  private readonly thumbs = new Map<string, Uint8Array>()
  private thumbBytes = 0
  /** Thumbnail refusals already in the log (one line per file and reason). */
  private readonly refusedThumbs = new Set<string>()
  private searchSeq = 0

  constructor(private readonly d: ExplorerDeps) {
    this.slots = new Slots(d.concurrency ?? 2)
  }

  private now(): number {
    return this.d.now?.() ?? Date.now()
  }

  private nameOf(id: string): string | undefined {
    return this.d.folders.list().find((f) => f.id === id)?.name
  }

  /** A refusal: logged (what was tried, and why; `by` the AI for its file tools), and said in words. */
  fail(
    err: unknown,
    tried: LogTried,
    id?: string,
    names?: string[],
    by: 'you' | 'ai' = 'you'
  ): FileFail {
    if (err instanceof FileAccessError) {
      void this.d.log.add({
        by,
        action: 'refused',
        tried,
        code: err.code,
        ...(id ? { folderId: id, folder: this.nameOf(id) } : {}),
        ...(names ? { names } : {})
      })
      return { ok: false, code: err.code, error: err.message }
    }
    log.warn(`File access (${tried}) failed: ${(err as Error)?.message}`)
    return { ok: false, code: 'failed', error: REFUSED.unreadable }
  }

  /** A line of the AI's file tools (Phase 12b): sent or not, never content. */
  aiLog(e: Omit<AccessLogEntry, 't' | 'by'>): void {
    void this.d.log.add({ ...e, by: 'ai' })
  }

  /**
   * A request from the window that failed its own checks (ipc-files.ts):
   * logged as refused, with what was tried and why only (never what it sent).
   */
  badRequest(tried: LogTried): void {
    void this.d.log.add({ action: 'refused', tried, code: 'bad-request' })
  }

  private async info(f: ApprovedFolder): Promise<FolderInfo> {
    const s = await this.d.guard.status(f)
    return {
      id: f.id,
      name: f.name,
      path: f.path,
      addedAt: f.addedAt,
      state: s.state,
      ...(s.state !== 'ok' && s.code ? { problem: REFUSED[s.code] } : {}),
      ai: this.d.folders.aiOn(f.id),
      ...(this.d.folders.aiNote(f.id) ? { aiNote: this.d.folders.aiNote(f.id) } : {})
    }
  }

  // ─── Approved folders ──────────────────────────────────────────────────

  /** The approved folders, each with where it stands now. */
  folders(): Promise<FolderInfo[]> {
    return Promise.all(this.d.folders.list().map((f) => this.info(f)))
  }

  /** Approve a folder the folder picker gave. */
  async add(picked: string): Promise<FolderResult> {
    try {
      const f = await this.d.folders.add(picked)
      void this.d.log.add({ action: 'approve', folderId: f.id, folder: f.name, path: f.real })
      return { ok: true, folder: await this.info(f) }
    } catch (err) {
      if (err instanceof FileAccessError) {
        void this.d.log.add({ action: 'refused', tried: 'approve', code: err.code, path: picked })
        return { ok: false, code: err.code, error: err.message }
      }
      log.warn(`Approving a folder failed: ${(err as Error)?.message}`)
      return { ok: false, code: 'failed', error: 'The folder couldn’t be saved. Try again.' }
    }
  }

  /**
   * Remove an approval (your files stay as they are; the window asks first).
   * There's no Undo: adding it again goes through the folder picker.
   */
  async remove(
    id: string
  ): Promise<FileResult<{ folder: { id: string; name: string }; saved: boolean }>> {
    const r = await this.d.folders.remove(id)
    // Not approved (removed already, say a second time): refused, and logged.
    if (!r) return this.fail(new FileAccessError('not-approved'), 'remove', id)
    const f = r.folder
    void this.d.log.add({ action: 'remove', folderId: f.id, folder: f.name, path: f.real })
    return { ok: true, folder: { id: f.id, name: f.name }, saved: r.saved }
  }

  /**
   * Turn "The AI may read" on or off for an approved folder (Phase 12b).
   * `saved: false` (turning it off): it's off now, but the save failed.
   */
  async setAi(
    id: string,
    on: boolean
  ): Promise<FileResult<{ folder: FolderInfo; saved: boolean }>> {
    try {
      const r = await this.d.folders.setAi(id, on)
      if (!r) return this.fail(new FileAccessError('not-approved'), 'switch', id)
      void this.d.log.add({ action: on ? 'ai-on' : 'ai-off', folderId: id, folder: r.folder.name })
      return { ok: true, folder: await this.info(r.folder), saved: r.saved }
    } catch (err) {
      // A folder in OneDrive: refused, and logged (round 1 of the review).
      if (err instanceof FileAccessError) return this.fail(err, 'switch', id)
      log.warn(`“The AI may read” couldn’t be saved: ${(err as Error)?.message}`)
      return {
        ok: false,
        code: 'failed',
        error: 'It couldn’t be saved, so it stays off. Try again.'
      }
    }
  }

  /**
   * The AI's file tools (Phase 12b) may use this folder now: approved, with
   * "The AI may read" on (checked before every step, like the approval's
   * generation: turned off meanwhile, nothing more is read or returned).
   */
  aiAllowed(id: string): void {
    if (!this.d.folders.aiOn(id)) throw new FileAccessError('not-for-ai')
  }

  // ─── Listing and search ────────────────────────────────────────────────

  /**
   * One folder's entries (names below the approved folder; [] for itself).
   * `ai`: for the AI's file tools (Phase 12b): only a folder it may read,
   * checked at every step, and its refusals logged as the AI's.
   */
  async list(
    id: string,
    names: string[],
    ai = false
  ): Promise<FileResult<{ listing: FolderListing }>> {
    try {
      if (ai) this.aiAllowed(id)
      // Never into a folder named like OneDrive's (round 2 of the review).
      if (ai && names.some(oneDriveNamed)) throw new FileAccessError('ai-onedrive')
      const r = await this.d.guard.resolve(id, names, 'folder')
      // The folder resolve() found (its identity), at its own real path, just
      // before it's read and again after its names and their lstat: a swap in
      // between (for a link, or another folder) drops the listing.
      const live = (): void => {
        this.d.guard.live(r)
        if (ai) this.aiAllowed(id)
      }
      const was = identityOf(r.st)
      live()
      await sameFolder(r.path, was)
      live()
      const all = await readdir(r.path)
      const entries: FileEntry[] = []
      let hidden = 0
      let truncated = false
      for (let i = 0; i < all.length && !truncated; i += BATCH) {
        const part = all.slice(i, i + BATCH)
        live()
        const sts = await Promise.all(
          part.map((n) =>
            listable(n) ? lstat(join(r.path, n), { bigint: true }).catch(() => null) : null
          )
        )
        for (const [k, n] of part.entries()) {
          const e = sts[k] ? entryOf(n, sts[k]) : null
          if (!e) {
            hidden++
            continue
          }
          if (entries.length >= MAX_LIST_ENTRIES) {
            truncated = true
            break
          }
          entries.push(e)
        }
      }
      live()
      await sameFolder(r.path, was)
      // Still where its names say, still approved (the same approval), and
      // the approved folder itself still the one you approved (its status()).
      await this.d.guard.resolve(id, names, 'folder')
      live()
      return { ok: true, listing: { folderId: id, names, entries, hidden, truncated } }
    } catch (err) {
      return this.fail(err, 'list', id, names, ai ? 'ai' : 'you')
    }
  }

  /**
   * Names containing `query` (any letter case) in the folder and below, by
   * the same rules as a listing; never into a link. Stops at the limits; a
   * newer search ends this one. `ai`: the AI's file tools' search (Phase
   * 12b): only a folder it may read, checked at every step, its refusals
   * logged as the AI's; it never ends your Files-page search, nor is ended
   * by it (the limits bound it).
   */
  async search(
    id: string,
    names: string[],
    query: string,
    ai = false
  ): Promise<FileResult<{ result: SearchResult }>> {
    const seq = ai ? 0 : ++this.searchSeq
    /** A newer search of yours started (never for the AI's). */
    const ended = (): boolean => !ai && seq !== this.searchSeq
    const q = query.trim().toLowerCase()
    if (!q) return { ok: true, result: { hits: [], stopped: false } }
    try {
      if (ai) this.aiAllowed(id)
      // Never in or into a folder named like OneDrive's (round 2 of the review).
      if (ai && names.some(oneDriveNamed)) throw new FileAccessError('ai-onedrive')
      const r = await this.d.guard.resolve(id, names, 'folder')
      const live = (): void => {
        this.d.guard.live(r)
        if (ai) this.aiAllowed(id)
      }
      // A newer search started: this one ends, and returns nothing.
      const cancelled = { ok: true as const, result: { hits: [], stopped: true, cancelled: true } }
      const started = this.now()
      const hits: SearchHit[] = []
      let looked = 0
      let stopped = false
      // Each folder with its identity as it was found (resolve(), or its
      // parent's listing): checked at its own real path just before it's
      // read and again after its names and their lstat. A swap in between
      // (for a link, or another folder) drops the whole search.
      const queue: { path: string; names: string[]; level: number; was: string }[] = [
        { path: r.path, names, level: 0, was: identityOf(r.st) }
      ]
      while (queue.length && !stopped) {
        const dir = queue.shift()!
        if (ended()) return cancelled
        live()
        await sameFolder(dir.path, dir.was)
        live()
        const list = await readdir(dir.path).catch(() => [] as string[])
        for (let i = 0; i < list.length; i += BATCH) {
          if (ended()) return cancelled
          if (
            looked >= SEARCH_LIMITS.entries ||
            hits.length >= SEARCH_LIMITS.results ||
            this.now() - started > SEARCH_LIMITS.ms
          ) {
            stopped = true
            break
          }
          const part = list.slice(i, i + BATCH)
          looked += part.length
          live()
          const sts = await Promise.all(
            part.map((n) =>
              listable(n) ? lstat(join(dir.path, n), { bigint: true }).catch(() => null) : null
            )
          )
          for (const [k, n] of part.entries()) {
            const e = sts[k] ? entryOf(n, sts[k]) : null
            if (!e) continue
            const at = [...dir.names, n]
            if (n.toLowerCase().includes(q)) {
              // One more than the most: there's more to find.
              if (hits.length >= SEARCH_LIMITS.results) stopped = true
              else
                hits.push({
                  names: at,
                  kind: e.kind,
                  size: e.size,
                  modified: e.modified,
                  ...(e.onlineOnly ? { onlineOnly: true } : {})
                })
            }
            if (
              e.kind === 'folder' &&
              !(ai && oneDriveNamed(n)) &&
              dir.level + 1 < SEARCH_LIMITS.levels &&
              at.length < MAX_LEVELS
            )
              queue.push({
                path: join(dir.path, n),
                names: at,
                level: dir.level + 1,
                was: identityOf(sts[k]!)
              })
          }
        }
        live()
        await sameFolder(dir.path, dir.was)
      }
      if (ended()) return cancelled
      // The approved folder itself, again: one replaced after resolve()'s
      // first look at it (the search then walked the replacement) is refused.
      await this.d.guard.sameRoot(r)
      if (ended()) return cancelled
      live()
      return { ok: true, result: { hits, stopped } }
    } catch (err) {
      return this.fail(err, 'search', id, names, ai ? 'ai' : 'you')
    }
  }

  // ─── Thumbnails ────────────────────────────────────────────────────────

  /**
   * A WebP thumbnail of an image (null: none). Never for an online-only file
   * unless `force` (you asked for it). Kept in memory only.
   */
  async thumb(
    id: string,
    names: string[],
    size: ThumbSize,
    force = false
  ): Promise<Uint8Array | null> {
    try {
      const r = await this.d.guard.resolve(id, names, 'file')
      const name = names.at(-1) ?? ''
      if (fileTypeOf(name) !== 'image') return null
      if (isOnlineOnly(r.st) && !force) return null
      if (r.st.size > BigInt(MAX_IMAGE_READ_BYTES)) return null
      const key = [id, ...names, size, r.st.size, r.st.mtimeMs, r.st.ino].join('\u0000')
      const hit = this.thumbs.get(key)
      if (hit) {
        // Most recently used last (the oldest go first).
        this.thumbs.delete(key)
        this.thumbs.set(key, hit)
        return hit
      }
      const webp = await this.slots.run(async () => {
        // Waited for a slot: still approved? (read() checks again before it opens.)
        this.d.guard.live(r)
        const bytes = await this.d.guard.read(r, MAX_IMAGE_READ_BYTES)
        const mime = sniffType(bytes)
        if (!IMAGE_MIMES.includes(mime)) return null
        return this.d.render(bytes, mime, size)
      })
      if (!webp?.byteLength) return null
      this.d.guard.live(r)
      this.keep(key, webp)
      return webp
    } catch (err) {
      // A thumbnail of a folder you just removed: dropped quietly (you removed it).
      if (err instanceof FileAccessError && err.code === 'removed') return null
      if (err instanceof FileAccessError) {
        const once = [id, ...names, err.code].join('\u0000')
        if (!this.refusedThumbs.has(once)) {
          if (this.refusedThumbs.size > 1000) this.refusedThumbs.clear()
          this.refusedThumbs.add(once)
          this.fail(err, 'thumbnail', id, names)
        }
      } else log.warn(`A thumbnail couldn’t be made: ${(err as Error)?.message}`)
      return null
    }
  }

  private keep(key: string, webp: Uint8Array): void {
    this.thumbs.set(key, webp)
    this.thumbBytes += webp.byteLength
    for (const [k, v] of this.thumbs) {
      if (this.thumbBytes <= THUMB_CACHE_BYTES) break
      this.thumbs.delete(k)
      this.thumbBytes -= v.byteLength
    }
  }

  // ─── The AI's read (Phase 12b) ─────────────────────────────────────────

  /**
   * A file's bytes for the AI's read_file: only in a folder the AI may read
   * (checked before the read and after it), through the guard (one handle,
   * the same file, its limit before a byte is read), never an online-only
   * file (reading it would download it before your OK), a shortcut or a kind
   * the AI doesn't read (`kinds`). Refusals are the AI's lines in the log.
   * Nothing goes anywhere from here: the file card shows it first.
   */
  async readForAi(
    id: string,
    names: string[],
    kinds: readonly FileType[]
  ): Promise<FileResult<{ type: FileType; bytes: Uint8Array }>> {
    try {
      this.aiAllowed(id)
      // Never in a folder named like OneDrive's (round 2 of the review).
      if (names.slice(0, -1).some(oneDriveNamed)) throw new FileAccessError('ai-onedrive')
      const r = await this.d.guard.resolve(id, names, 'file')
      const type = fileTypeOf(names.at(-1) ?? '')
      if (type === 'shortcut') throw new FileAccessError('shortcut')
      if (!kinds.includes(type)) throw new FileAccessError('ai-kind', kindsWords(kinds))
      if (isOnlineOnly(r.st)) throw new FileAccessError('online-only')
      const max = readLimit(type)
      if (r.st.size > BigInt(max)) throw new FileAccessError('too-large', tooLargeWords(type))
      // Again right before the file is opened (round 1 of the review): turned
      // off while it was looked up, and nothing is opened.
      this.aiAllowed(id)
      const bytes = await this.d.guard.read(r, max)
      this.d.guard.live(r)
      this.aiAllowed(id)
      return { ok: true, type, bytes }
    } catch (err) {
      return this.fail(err, 'read', id, names, 'ai')
    }
  }

  // ─── Preview, attach, Show in folder ───────────────────────────────────

  /** What the preview pane shows for a file. An online-only file only when `force`. */
  async preview(
    id: string,
    names: string[],
    force = false
  ): Promise<FileResult<{ preview: FilePreview }>> {
    try {
      const r = await this.d.guard.resolve(id, names, 'file')
      const type = fileTypeOf(names.at(-1) ?? '')
      const size = Number(r.st.size)
      if (type === 'shortcut') throw new FileAccessError('shortcut')
      const max = readLimit(type)
      const details: FilePreview | null =
        type === 'other'
          ? { kind: 'none', size, why: 'No preview for this kind of file.' }
          : isOnlineOnly(r.st) && !force
            ? { kind: 'online', size }
            : size > max
              ? { kind: 'none', size, why: tooLargeWords(type) }
              : null
      if (details) {
        // Only the file's details, nothing read, so read()'s own check of the
        // approved folder doesn't run: done here. One replaced as the names
        // were walked (`r.st` is then its replacement's file) is refused.
        await this.d.guard.sameRoot(r)
        this.d.guard.live(r)
        return { ok: true, preview: details }
      }
      const bytes = await this.d.guard.read(r, max)
      let preview = this.previewOf(type, bytes)
      // Over 40 MP: its picture from these very bytes (the ones its SHA-256 is of).
      if (preview.kind === 'large') {
        const { mime } = preview
        const thumb = await this.slots.run(() => this.d.render(bytes, mime, 512)).catch(() => null)
        if (thumb?.byteLength) preview = { ...preview, thumb }
      }
      this.d.guard.live(r)
      if (preview.kind !== 'none')
        void this.d.log.add({ action: 'preview', folderId: id, folder: r.folder.name, names })
      return { ok: true, preview }
    } catch (err) {
      return this.fail(err, 'preview', id, names)
    }
  }

  private previewOf(type: FileType, bytes: Uint8Array): FilePreview {
    const size = bytes.byteLength
    const sha256 = sha(bytes)
    if (type === 'image') {
      const mime = sniffType(bytes)
      if (!IMAGE_MIMES.includes(mime))
        return { kind: 'none', size, why: 'This isn’t a PNG, JPEG, WebP or GIF image.' }
      let facts: ReturnType<typeof inspectImage>
      try {
        facts = inspectImage(bytes)
      } catch {
        return { kind: 'none', size, why: 'The image file is damaged or cut short.' }
      }
      const width = facts.shownWidth ?? facts.width
      const height = facts.shownHeight ?? facts.height
      if (!width || !height)
        return { kind: 'none', size, why: 'The image’s size couldn’t be read.' }
      // Over 40 MP: the window shows the 512 px thumbnail (the 1.10.0 rules).
      if (isLargeImage(facts)) return { kind: 'large', mime, width, height, size, sha256 }
      return { kind: 'image', bytes, mime, width, height, size, sha256 }
    }
    if (type === 'text') {
      let text: string
      try {
        text = decodeText(bytes)
      } catch {
        return {
          kind: 'none',
          size,
          why: 'This file isn’t text the app can read (UTF-8 or UTF-16).'
        }
      }
      return {
        kind: 'text',
        text: text.length > PREVIEW_TEXT_CHARS ? text.slice(0, PREVIEW_TEXT_CHARS) : text,
        cut: text.length > PREVIEW_TEXT_CHARS,
        chars: text.length,
        size,
        sha256
      }
    }
    if (type === 'pdf' && isPdf(bytes)) return { kind: 'pdf', size, sha256 }
    return { kind: 'none', size, why: 'This file isn’t a PDF.' }
  }

  /**
   * Attach a file to a chat's composer: the bytes read now must be the ones
   * its preview showed (`sha256`); then the same path as Attach images and
   * Attach a file (its checks, limits and the location setting).
   */
  async attach(
    id: string,
    names: string[],
    sha256: string,
    sessionId: string
  ): Promise<AttachResult> {
    const name = names.at(-1) ?? 'file'
    try {
      const r = await this.d.guard.resolve(id, names, 'file')
      const type = fileTypeOf(name)
      if (type === 'shortcut') throw new FileAccessError('shortcut')
      if (type === 'other') {
        this.refusedAttach(r, names)
        return {
          ok: false,
          name,
          error: 'Only PNG, JPEG, WebP and GIF images, text files and PDFs can be attached.'
        }
      }
      const bytes = await this.d.guard.read(r, readLimit(type))
      if (sha(bytes) !== sha256) throw new FileAccessError('mismatch')
      // The last check, after the read and right before the copy: removed by
      // now, nothing is copied in or kept. Read while it was approved, it's
      // attached as usual, even if the folder is removed while it's copied.
      this.d.guard.live(r)
      const res = await this.d.attach(bytes, name, type !== 'image')
      // Attach's own checks (its kind, size, content) refused it: logged too.
      if (!res.ok) this.refusedAttach(r, names)
      if (res.ok)
        void this.d.log.add({
          action: 'attach',
          folderId: id,
          folder: r.folder.name,
          names,
          bytes: bytes.byteLength,
          sha256,
          ...(sessionId ? { chat: this.d.chatTitle(sessionId) ?? 'a chat' } : {})
        })
      return res
    } catch (err) {
      return { ok: false, name, error: this.fail(err, 'attach', id, names).error }
    }
  }

  /** Attach's own checks refused a file: a line in the log (its code, never its content). */
  private refusedAttach(r: Resolved, names: string[]): void {
    void this.d.log.add({
      action: 'refused',
      tried: 'attach',
      code: 'attach-check',
      folderId: r.folder.id,
      folder: r.folder.name,
      names
    })
  }

  /** Select a file or folder in Explorer (never opens it). */
  async show(id: string, names: string[]): Promise<FileResult<object>> {
    try {
      const r: Resolved = await this.d.guard.resolve(id, names, 'any')
      // The approved folder itself, again (one replaced while its names were walked: refused).
      await this.d.guard.sameRoot(r)
      this.d.guard.live(r)
      this.d.showInFolder(r.path)
      void this.d.log.add({ action: 'show', folderId: id, folder: r.folder.name, names })
      return { ok: true }
    } catch (err) {
      return this.fail(err, 'show', id, names)
    }
  }

  // ─── The log ───────────────────────────────────────────────────────────

  accessLog(f: LogFilter): Promise<AccessLogEntry[]> {
    return this.d.log.list(f)
  }

  clearLog(): Promise<void> {
    return this.d.log.clear()
  }
}
