// Saving generated images (CLAUDE.md: Gallery → Files, and "Nothing gets
// lost"). The moment an image's bytes arrive:
//   1. they're written (atomically, synced) to the app's data folder,
//      pending/<asset id>.<ext>: that folder is always there;
//   2. the image's record is saved (pointing at that file);
//   3. the file moves into the library folder under the name pattern
//      (Settings → Library & files), never overwriting anything: a taken name
//      gets a suffix, and the move itself refuses an existing target
//      (moveNoOverwrite). A sidecar .json with its metadata goes next to it
//      when that's chosen.
// If the library folder can't be reached (a disconnected drive), the image
// stays in pending/ ("waiting for your library folder"), is shown as usual,
// and moves there later (retried every minute and at start).

import type { PrintSize } from '@shared/print'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path'
import type { Asset, AssetTool, KeptRecord } from '@shared/entities'
import type { SentRecord } from '@shared/sent'
import type { Lineage } from '@shared/edits'
import { renderPattern, uniqueName } from '@shared/naming'
import type { Cost, ModelRef } from '@shared/providers/types'
import type { LibrarySettings } from '@shared/types'
import { writeFileAtomic } from '../core/json-store'
import { isPng } from '../edits/png'
import { buildMeta, SAVED_FIELDS, sidecarText, withPngText } from '../gallery/metadata'
import { log } from '../core/logger'
import { assertRealInside } from '../core/safe-paths'
import type { Database } from '../services/db'
import { moveNoOverwrite, sameFile, WontOverwriteError, writeNewFile } from '../core/file-moves'
import { animFields } from '../media/anim-info'
import { videoRecord, type VideoInfo } from '../media/video-info'
import { isSvgMime, safeSvgBytes, svgSize } from '../media/svg-safe'

export const PENDING_DIR = 'pending'

export function extFor(mime: string): string {
  const m = mime.toLowerCase()
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg'
  if (m.includes('svg')) return 'svg'
  if (m.includes('webp')) return 'webp'
  if (m.includes('gif')) return 'gif'
  if (m.includes('mp4')) return 'mp4'
  if (m.includes('webm')) return 'webm'
  if (m.includes('avif')) return 'avif'
  return 'png'
}

/** Width and height from a PNG, JPEG, GIF or WebP header (undefined when unknown). */
export function imageSize(b: Uint8Array): { width: number; height: number } | undefined {
  const u = Buffer.from(b.buffer, b.byteOffset, b.byteLength)
  if (u.length > 24 && u.readUInt32BE(0) === 0x89504e47)
    return { width: u.readUInt32BE(16), height: u.readUInt32BE(20) }
  if (u.length > 10 && u.toString('ascii', 0, 3) === 'GIF')
    return { width: u.readUInt16LE(6), height: u.readUInt16LE(8) }
  if (
    u.length > 30 &&
    u.toString('ascii', 0, 4) === 'RIFF' &&
    u.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const kind = u.toString('ascii', 12, 16)
    if (kind === 'VP8X') return { width: 1 + u.readUIntLE(24, 3), height: 1 + u.readUIntLE(27, 3) }
    if (kind === 'VP8 ')
      return { width: u.readUInt16LE(26) & 0x3fff, height: u.readUInt16LE(28) & 0x3fff }
    if (kind === 'VP8L') {
      const bits = u.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
  }
  if (u.length > 4 && u[0] === 0xff && u[1] === 0xd8) {
    let i = 2
    while (i + 9 < u.length) {
      if (u[i] !== 0xff) return undefined
      const marker = u[i + 1]
      const len = u.readUInt16BE(i + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return { width: u.readUInt16BE(i + 7), height: u.readUInt16BE(i + 5) }
      i += 2 + len
    }
  }
  // SVG (Phase 7b): its own width and height, else its viewBox.
  const head = u
    .subarray(0, 8192)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
  if (head.startsWith('<') && /<svg\b/i.test(head)) return svgSize(head) ?? undefined
  // AVIF (Phase 7b): the first image's spatial extents box ("ispe": version
  // and flags, then width and height).
  if (
    u.length > 12 &&
    u.toString('ascii', 4, 8) === 'ftyp' &&
    /avi[fs]/.test(u.toString('ascii', 8, 40))
  ) {
    const at = u.subarray(0, 64 * 1024).indexOf('ispe', 0, 'ascii')
    if (at > 0 && at + 16 <= u.length)
      return { width: u.readUInt32BE(at + 8), height: u.readUInt32BE(at + 12) }
  }
  return undefined
}

export interface NewImage {
  bytes: Uint8Array
  mime: string
  /** The chat it came from (a conversion keeps its source's; may be none). */
  sessionId: string | null
  messageId: string | null
  sessionTitle?: string
  projectName?: string
  /** The image's number in its message (1-based). */
  n: number
  prompt?: string
  revisedPrompt?: string
  /** The model that made it (absent: made on this PC, e.g. a conversion). */
  imageRef?: ModelRef
  chatRef?: ModelRef
  /** Its name (default: from the prompt). */
  name?: string
  /** Videos (conversions): one play, in ms. */
  durationMs?: number
  /** Videos: their size, length, rate and frames, read with ffmpeg (the bytes can't say). */
  video?: VideoInfo
  options?: Record<string, unknown>
  cost?: Cost
  parentId?: string | null
  /** How it was made from earlier images (edits, variations…). */
  lineage?: Lineage
  /** The tool that made it (registry tools). */
  tool?: AssetTool
  /** What was sent for it (Phase 14a). */
  sent?: SentRecord
  /** The print size it was made for (Phase 14c; passed through to the record). */
  print?: PrintSize
  /** Kept outside the mask (Phase 14c; passed through to the record). */
  kept?: KeptRecord
}

export interface ImageStoreDeps {
  dataDir: string
  libraryDir: () => string
  library: () => LibrarySettings
  db: Database
  now?: () => Date
}

export class ImageStore {
  private retryTimer: NodeJS.Timeout | undefined
  private moving = new Set<string>()
  private listeners = new Set<(a: Asset) => void>()

  constructor(private readonly d: ImageStoreDeps) {}

  private roots(): string[] {
    return [this.d.dataDir, this.d.libraryDir()]
  }

  /** An asset changed (moved into the library). */
  onChange(fn: (a: Asset) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** Save an image now (steps 1–2), then move it into the library (step 3; never fails the save). */
  async save(img: NewImage): Promise<Asset> {
    // An SVG is kept only cleaned (no scripts, handlers or outside links): it
    // may be opened outside the app later.
    if (isSvgMime(img.mime)) {
      const safe = safeSvgBytes(img.bytes)
      if (!safe) throw new Error('The SVG couldn’t be read, so it wasn’t saved.')
      if (safe.removed.length)
        log.warn(`Removed from an SVG before saving: ${safe.removed.join(', ')}`)
      img = { ...img, bytes: safe.bytes }
    }
    const id = randomUUID()
    const ext = extFor(img.mime)
    const pending = join(this.d.dataDir, PENDING_DIR, `${id}.${ext}`)
    const size = imageSize(img.bytes)
    const now = (this.d.now?.() ?? new Date()).getTime()
    const title = (img.revisedPrompt ?? img.prompt ?? 'image').split(/\s+/).slice(0, 8).join(' ')
    const asset: Asset = {
      id,
      path: pending,
      name: (img.name ?? title).slice(0, 80) || 'image',
      ...(size ? { width: size.width, height: size.height } : {}),
      ...animFields(img.bytes),
      bytes: img.bytes.byteLength,
      // Locate… checks a file you point it to is this one (Phase 4).
      sha256: createHash('sha256').update(img.bytes).digest('hex'),
      format: ext,
      mime: img.mime,
      ...(img.prompt ? { prompt: img.prompt } : {}),
      ...(img.revisedPrompt ? { revisedPrompt: img.revisedPrompt } : {}),
      ...(img.imageRef ? { imageModel: img.imageRef.model, imageRef: img.imageRef } : {}),
      ...(img.mime.startsWith('video/')
        ? {
            media: 'video' as const,
            ...(img.durationMs ? { durationMs: img.durationMs } : {}),
            ...(img.video ? videoRecord(img.video) : {})
          }
        : {}),
      ...(img.chatRef ? { chatModel: img.chatRef.model, chatRef: img.chatRef } : {}),
      ...(img.options ? { options: img.options } : {}),
      ...(img.cost ? { cost: img.cost, costUsd: img.cost.usd } : {}),
      sessionId: img.sessionId,
      messageId: img.messageId,
      parentId: img.parentId ?? null,
      ...(img.lineage ? { lineage: img.lineage } : {}),
      ...(img.tool ? { tool: img.tool } : {}),
      ...(img.sent ? { sent: img.sent } : {}),
      ...(img.print && !img.mime.startsWith('video/') ? { print: img.print } : {}),
      ...(img.kept ? { kept: img.kept } : {}),
      pending: true,
      createdAt: now
    }
    // Settings → Library & files → Metadata "In the PNG": the prompt, model and
    // options go inside the file as text (other formats get a sidecar).
    let bytes = img.bytes
    if (this.d.library().metadata === 'png-text' && isPng(bytes)) {
      try {
        bytes = new Uint8Array(withPngText(bytes, buildMeta(asset, SAVED_FIELDS)))
      } catch (err) {
        log.warn(`The PNG text couldn’t be added: ${(err as Error).message}`)
      }
    }
    asset.bytes = bytes.byteLength
    asset.sha256 = createHash('sha256').update(bytes).digest('hex')
    await writeFileAtomic(pending, bytes, [this.d.dataDir])
    this.d.db.assets.put(asset)
    await this.d.db.assets.flush()
    const placed = await this.place(asset, img).catch((err: unknown) => {
      log.warn(`Image ${id} waits for the library folder: ${(err as Error).message}`)
      this.scheduleRetry()
      return asset
    })
    return placed
  }

  /**
   * A paid image whose save failed (1.8.3): kept in pending/ with its record,
   * like an image waiting for the library folder, and moved into the library
   * later (every minute and at start). Only what keeping it needs: no PNG
   * text, no sidecar, no move now. Never an SVG (kept only once it's cleaned).
   */
  async keepPending(img: NewImage): Promise<Asset> {
    if (isSvgMime(img.mime)) throw new Error('An SVG is kept only once it’s cleaned.')
    const id = randomUUID()
    const ext = extFor(img.mime)
    const pending = join(this.d.dataDir, PENDING_DIR, `${id}.${ext}`)
    const size = imageSize(img.bytes)
    const title = (img.prompt ?? 'image').split(/\s+/).slice(0, 8).join(' ')
    const asset: Asset = {
      id,
      path: pending,
      name: title.slice(0, 80) || 'image',
      ...(size ? { width: size.width, height: size.height } : {}),
      ...animFields(img.bytes),
      bytes: img.bytes.byteLength,
      sha256: createHash('sha256').update(img.bytes).digest('hex'),
      format: ext,
      mime: img.mime,
      ...(img.prompt ? { prompt: img.prompt } : {}),
      ...(img.imageRef ? { imageModel: img.imageRef.model, imageRef: img.imageRef } : {}),
      ...(img.cost ? { cost: img.cost, costUsd: img.cost.usd } : {}),
      sessionId: img.sessionId,
      messageId: img.messageId,
      parentId: img.parentId ?? null,
      ...(img.tool ? { tool: img.tool } : {}),
      pending: true,
      createdAt: (this.d.now?.() ?? new Date()).getTime()
    }
    await writeFileAtomic(pending, img.bytes, [this.d.dataDir])
    this.d.db.assets.put(asset)
    await this.d.db.assets.flush()
    this.scheduleRetry()
    return asset
  }

  /** Move a pending image into the library under the name pattern. */
  private async place(
    asset: Asset,
    img?: Pick<NewImage, 'sessionTitle' | 'projectName' | 'n'>
  ): Promise<Asset> {
    const lib = this.d.library()
    if (!lib.autoSave) return asset
    if (this.moving.has(asset.id)) return asset
    this.moving.add(asset.id)
    try {
      const library = this.d.libraryDir()
      const session = img?.sessionTitle ?? this.d.db.sessions.get(asset.sessionId ?? '')?.title
      const projectId = this.d.db.sessions.get(asset.sessionId ?? '')?.projectId
      const project =
        img?.projectName ?? (projectId ? this.d.db.projects.get(projectId)?.name : undefined)
      // A project's own pattern (Phase 14a) over the global one.
      const pattern =
        (projectId ? this.d.db.projects.get(projectId)?.defaults?.namePattern : undefined) ||
        lib.namePattern
      const rel = renderPattern(pattern, {
        project,
        session,
        title: asset.name,
        model: asset.imageModel,
        n: img?.n ?? 1,
        date: new Date(asset.createdAt)
      })
      const folder = join(
        library,
        ...dirname(rel)
          .split('/')
          .filter((s) => s && s !== '.')
      )
      const base = basename(rel)
      const ext = extname(asset.path).slice(1) || asset.format
      await assertRealInside(join(folder, 'x'), [library])
      await mkdir(folder, { recursive: true })
      let target = ''
      for (let attempt = 0; attempt < 20; attempt++) {
        const name = uniqueName(base, ext, (n) => this.taken(join(folder, n)))
        target = join(folder, name)
        await assertRealInside(target, [library])
        // Where it's going is saved first: a crash in the middle of the move
        // (pending copy gone, record not updated yet) is reconciled at start.
        this.d.db.assets.put({ ...asset, placingTo: target, placingRoot: library })
        await this.d.db.assets.flush()
        try {
          await moveNoOverwrite(asset.path, target)
          break
        } catch (err) {
          // Someone made that name in between: try the next one.
          if (err instanceof WontOverwriteError) {
            this.takenNow.add(target.toLowerCase())
            target = ''
            continue
          }
          throw err
        }
      }
      if (!target) throw new Error('No free file name in the library folder.')
      const placed: Asset = { ...asset, path: target, libraryRoot: library }
      delete (placed as Partial<Asset>).pending
      delete (placed as Partial<Asset>).placingTo
      delete (placed as Partial<Asset>).placingRoot
      this.d.db.assets.put(placed)
      await this.d.db.assets.flush()
      if (lib.metadata === 'sidecar' || (lib.metadata === 'png-text' && placed.format !== 'png'))
        await this.writeSidecar(placed).catch(() => undefined)
      for (const l of this.listeners) l(placed)
      return placed
    } finally {
      this.moving.delete(asset.id)
      this.takenNow.clear()
    }
  }

  /** Names found taken during one placement (a race lost to another program). */
  private takenNow = new Set<string>()

  /** A likely-free name check (moveNoOverwrite is the real, atomic check). */
  private taken(p: string): boolean {
    return this.takenNow.has(p.toLowerCase()) || existsSync(p)
  }

  /** A sidecar JSON next to the image (never over an existing file). */
  private async writeSidecar(a: Asset): Promise<void> {
    const path = a.path.replace(/\.[^.\\/]+$/, '') + '.json'
    await assertRealInside(path, [this.d.libraryDir()])
    const meta = buildMeta(a, SAVED_FIELDS)
    // Never seen half-written, even if a forced quit cuts it short; never over a file.
    await writeNewFile(path, Buffer.from(sidecarText(meta), 'utf8')).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    })
  }

  /** Move every waiting image into the library (at start, and every minute while some wait). */
  async retryPending(): Promise<number> {
    let moved = 0
    for (const a of this.d.db.assets.list()) {
      if (!a.pending) continue
      const exists = (p: string): Promise<boolean> =>
        lstat(p).then(
          () => true,
          () => false
        )
      const here = await exists(a.path)
      if (a.placingTo) {
        const settled = await this.finishMove(a, here)
        if (settled === 'moved') {
          moved++
          continue
        }
      }
      if (!here) continue
      try {
        await this.place(a)
        moved++
      } catch {
        this.scheduleRetry()
      }
    }
    return moved
  }

  /**
   * An image whose move into the library was cut short (the app stopped in the
   * middle). Checked against the library folder it was going to (saved with
   * it), before anything is touched:
   *   - the file is at its destination and the staged copy is gone (or is the
   *     same file under its old name, the move's last step): the record points
   *     there, and only then does the staged name (the app's own, in its data
   *     folder) go;
   *   - the staged copy is gone and the destination can't be seen (its drive
   *     may be offline): the record keeps it, and it's checked again later;
   *   - otherwise the move never happened (or the name is someone else's
   *     file): the record forgets it and the image is placed as usual.
   */
  private async finishMove(a: Asset, here: boolean): Promise<'moved' | 'retry'> {
    const target = a.placingTo!
    const root = a.placingRoot ?? this.d.libraryDir()
    const inside = await assertRealInside(target, [root]).then(
      () => true,
      () => false
    )
    const there =
      inside &&
      (await lstat(target).then(
        (s) => s.isFile(),
        () => false
      ))
    const same = here && there && (await sameFile(a.path, target).catch(() => false))
    if (there && (!here || same)) {
      const fixed: Asset = { ...a, path: target, libraryRoot: root }
      delete (fixed as Partial<Asset>).pending
      delete (fixed as Partial<Asset>).placingTo
      delete (fixed as Partial<Asset>).placingRoot
      this.d.db.assets.put(fixed)
      await this.d.db.assets.flush()
      if (same) {
        const staged = await assertRealInside(a.path, [join(this.d.dataDir, PENDING_DIR)]).then(
          () => true,
          () => false
        )
        if (staged) await unlink(a.path).catch(() => undefined)
      }
      for (const l of this.listeners) l(fixed)
      return 'moved'
    }
    // Only the staged copy can be placed again: without it, never forget where it went.
    if (!here) {
      this.scheduleRetry()
      return 'retry'
    }
    const cleared: Asset = { ...a }
    delete (cleared as Partial<Asset>).placingTo
    delete (cleared as Partial<Asset>).placingRoot
    this.d.db.assets.put(cleared)
    await this.d.db.assets.flush()
    return 'retry'
  }

  /**
   * Images saved before the library folder was recorded with each one: they're
   * in the current folder (checked at start, before you can choose another).
   */
  async rememberLibraryRoots(): Promise<number> {
    const library = this.d.libraryDir()
    let n = 0
    for (const a of this.d.db.assets.list()) {
      if (a.pending || a.libraryRoot) continue
      const rel = relative(library, a.path)
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue
      this.d.db.assets.put({ ...a, libraryRoot: library })
      n++
    }
    if (n) await this.d.db.assets.flush()
    return n
  }

  private scheduleRetry(): void {
    if (this.retryTimer) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void this.retryPending().catch(() => undefined)
    }, 60_000)
    this.retryTimer.unref?.()
  }

  stop(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = undefined
  }

  /** An image's file and type (for the window's studio-asset:// protocol). Known assets only. */
  async fileOf(id: string): Promise<{ path: string; mime: string } | null> {
    const a = this.d.db.assets.get(id)
    // A file you attached to discuss (Phase 11) is never served to a window or
    // the phone (a text file can be HTML): only read to send it (documentBytes).
    if (!a || a.media === 'document') return null
    try {
      // The library folder it was saved to counts too (you may have chosen another since).
      await assertRealInside(a.path, [...this.roots(), ...(a.libraryRoot ? [a.libraryRoot] : [])])
    } catch {
      return null
    }
    return { path: a.path, mime: a.mime ?? `image/${a.format === 'jpg' ? 'jpeg' : a.format}` }
  }

  /**
   * A document you attached (Phase 11): its bytes, from the app's own uploads
   * only, and only while they're the bytes it was attached with (the size and
   * SHA-256 on its record): 'changed' otherwise, null when it's gone.
   */
  async documentBytes(id: string): Promise<Uint8Array | 'changed' | null> {
    const a = this.d.db.assets.get(id)
    if (!a || a.media !== 'document' || a.source !== 'upload') return null
    let bytes: Uint8Array
    try {
      await assertRealInside(a.path, this.roots())
      bytes = new Uint8Array(await readFile(a.path))
    } catch {
      return null
    }
    if (
      bytes.byteLength !== a.bytes ||
      !a.sha256 ||
      createHash('sha256').update(bytes).digest('hex') !== a.sha256
    )
      return 'changed'
    return bytes
  }

  /** The bytes of an image the app has (to send it back to a provider). */
  async bytesOf(id: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
    const f = await this.fileOf(id)
    if (!f) return null
    return { bytes: new Uint8Array(await readFile(f.path)), mime: f.mime }
  }
}
