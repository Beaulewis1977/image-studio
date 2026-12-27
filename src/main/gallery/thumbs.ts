// Thumbnails for the gallery (Phase 4), made locally and cached in the app's
// data folder (thumbs\). No native modules: the pixels are decoded and scaled
// by Chromium in a hidden, sandboxed worker window (thumb-worker.ts); this
// file only decides what to make, keeps the cache, and checks files.
//
// Cache key: the file's path, size and modification time, so a file changed
// in Explorer gets a new thumbnail. Thumbnails are WebP, at most 256 or 512
// pixels on the long edge, written atomically, only inside thumbs\. An older
// thumbnail of the same image (another key) is removed when a new one is
// made: thumbs\ is the app's own cache, never your files.
//
// File checks: a file that can't be read is "missing" when its drive is
// connected (the folder above it opens) and "offline" when it isn't. That's
// shown in the gallery; nothing is repaired or deleted because of it.

import { mkdir, readdir, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Asset } from '@shared/entities'
import type { FileState } from '@shared/gallery'
import { isGalleryAsset } from '@shared/gallery'
import { reachability } from '../core/file-moves'
import { writeFileAtomic } from '../core/json-store'
import { log } from '../core/logger'
import { assertRealInside } from '../core/safe-paths'
import { mayRemove, removeFile } from '../core/delete-check'
import { SVG_CHECK } from '../media/svg-show'
import { shortHash } from './query'

export const THUMBS_DIR = 'thumbs'
export const THUMB_SIZES = [256, 512] as const
export type ThumbSize = (typeof THUMB_SIZES)[number]

/** Formats the worker can decode (Chromium's image decoders). */
const DECODABLE = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'])

/** Makes a WebP thumbnail from an image's bytes (the worker window; a fake in tests). */
export type ThumbRenderer = (
  bytes: Uint8Array,
  mime: string,
  size: ThumbSize
) => Promise<Uint8Array>

export interface ThumbDeps {
  dataDir: string
  /** The image's file, checked to be inside the app's folders (ImageStore.fileOf). */
  fileOf: (id: string) => Promise<{ path: string; mime: string } | null>
  /** A video's poster (its first frame, a PNG the app made when converting), or null. */
  posterOf?: (id: string) => Promise<string | null>
  /**
   * An animated SVG's first frame (a PNG; 1.14.0), or null: other SVGs have no
   * thumbnail. One not checked yet is checked here (SvgShow.still).
   */
  svgStill?: (id: string, bytes: Uint8Array) => Promise<Uint8Array | null>
  asset: (id: string) => Asset | undefined
  assets: () => readonly Asset[]
  render: ThumbRenderer
  readFile: (path: string) => Promise<Uint8Array>
  /** What a file check found. */
  onFileState: (id: string, state: FileState) => void
  /** Thumbnails made at once (default 2). */
  concurrency?: number
}

interface Job {
  id: string
  size: ThumbSize
  resolve: (path: string | null) => void
}

export class ThumbnailService {
  private queue: Job[] = []
  private inFlight = new Map<string, Promise<string | null>>()
  private running = 0
  /** Made, and failed (by cache path), for the numbers in Settings → Advanced. */
  readonly stats = { made: 0, failed: 0, served: 0 }

  constructor(private readonly d: ThumbDeps) {}

  get dir(): string {
    return join(this.d.dataDir, THUMBS_DIR)
  }

  private pathFor(id: string, size: ThumbSize, key: string): string {
    return join(this.dir, id.slice(0, 2).toLowerCase(), `${id}-${size}-${key}.webp`)
  }

  /** Check one image's file: ok, missing (drive connected) or offline (drive not there). */
  async check(id: string): Promise<FileState> {
    const a = this.d.asset(id)
    if (!a) return 'missing'
    const state = await fileStateOf(a.path)
    this.d.onFileState(id, state)
    return state
  }

  /**
   * Check every gallery image's file (stat only, a few at a time), e.g. when
   * the gallery opens or the window comes back. Returns how many aren't ok.
   */
  async checkAll(concurrency = 8): Promise<number> {
    const list = this.d.assets().filter(isGalleryAsset)
    let i = 0
    let bad = 0
    const next = async (): Promise<void> => {
      while (i < list.length) {
        const a = list[i++]
        const s = await fileStateOf(a.path)
        this.d.onFileState(a.id, s)
        if (s !== 'ok') bad++
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, next))
    return bad
  }

  /**
   * The cached thumbnail's path, made first if needed (null: it can't be
   * made, e.g. the file is missing or isn't an image the worker decodes).
   * Newer requests go first: the tiles on screen now are the ones asked last.
   */
  async get(id: string, size: ThumbSize): Promise<string | null> {
    const key = `${id}:${size}`
    const running = this.inFlight.get(key)
    if (running) return running
    const p = new Promise<string | null>((resolve) => {
      this.queue.push({ id, size, resolve })
      this.pump()
    }).finally(() => this.inFlight.delete(key))
    this.inFlight.set(key, p)
    return p
  }

  private pump(): void {
    const max = this.d.concurrency ?? 2
    while (this.running < max && this.queue.length) {
      const job = this.queue.pop()!
      this.running++
      void this.make(job.id, job.size)
        .catch((err: unknown) => {
          this.stats.failed++
          log.warn(`Thumbnail ${job.id} failed: ${(err as Error)?.message}`)
          return null
        })
        .then((p) => {
          job.resolve(p)
          this.running--
          this.pump()
        })
    }
  }

  private async make(id: string, size: ThumbSize): Promise<string | null> {
    const a = this.d.asset(id)
    if (!a) return null
    const f = await this.d.fileOf(id)
    if (!f) {
      await this.check(id)
      return null
    }
    const st = await stat(f.path).catch(() => null)
    if (!st?.isFile()) {
      await this.check(id)
      return null
    }
    this.d.onFileState(id, 'ok')
    const key = shortHash(`${f.path.toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`)
    const out = this.pathFor(id, size, key)
    // An SVG's picture from before the drawing limits changed (1.14.0) is
    // served only once the SVG passed today's check: until then it's made as
    // a new one is, and one that's too complex has none.
    const svg = a.format.toLowerCase() === 'svg'
    if (
      (!svg || (a.svgDrawn?.check === SVG_CHECK && a.svgDrawn.ok)) &&
      (await stat(out).then(
        (s) => s.size > 0,
        () => false
      ))
    ) {
      this.stats.served++
      return out
    }
    // A video: its poster frame (thumbnails are always still images).
    const poster = a.media === 'video' ? await this.d.posterOf?.(id) : null
    if (a.media === 'video' && !poster) return null
    // An SVG that moves, or may (not checked yet).
    const moves = svg && (!!a.animated || !a.svgDrawn) && !!this.d.svgStill
    if (!poster && !moves && !DECODABLE.has(a.format.toLowerCase())) return null
    const file = await this.d.readFile(poster ?? f.path)
    const bytes = moves ? await this.d.svgStill!(id, file) : file
    if (!bytes) return null
    const webp = await this.d.render(bytes, poster || moves ? 'image/png' : f.mime, size)
    if (!webp.byteLength) throw new Error('The worker made an empty thumbnail')
    await assertRealInside(out, [this.dir])
    await mkdir(dirname(out), { recursive: true })
    await writeFileAtomic(out, webp, [this.dir])
    this.stats.made++
    await this.dropOlder(id, size, out)
    return out
  }

  /** Older thumbnails of this image and size (another cache key), in thumbs\ only. */
  private async dropOlder(id: string, size: ThumbSize, keep: string): Promise<void> {
    const folder = dirname(keep)
    const prefix = `${id}-${size}-`.toLowerCase()
    const names = await readdir(folder).catch(() => [] as string[])
    for (const n of names) {
      const p = join(folder, n)
      if (!n.toLowerCase().startsWith(prefix) || !n.endsWith('.webp') || p === keep) continue
      // Through the delete check: thumbs's real path inside the data folder's.
      if ((await mayRemove(p, this.dir, [this.d.dataDir])) === 'yes')
        await unlink(p).catch(() => undefined)
    }
  }

  /**
   * Remove an image's thumbnails (after it's deleted for good). Returns how
   * many stay on disk because the delete check refused them.
   */
  async forget(id: string): Promise<number> {
    const folder = join(this.dir, id.slice(0, 2).toLowerCase())
    const names = await readdir(folder).catch(() => [] as string[])
    let left = 0
    for (const n of names)
      if (n.toLowerCase().startsWith(`${id}-`.toLowerCase()) && n.endsWith('.webp')) {
        // Through the delete check: thumbs's real path inside the data folder's.
        // Refused, or it couldn't be deleted: it stays, counted.
        const c = await mayRemove(join(folder, n), this.dir, [this.d.dataDir])
        if (c === 'no' || (c === 'yes' && !(await removeFile(join(folder, n))))) left++
      }
    return left
  }

  /**
   * Empty the thumbnail cache (Settings → Data, after you confirm). Only
   * `.webp` files in thumbs\'s own two-letter folders; anything else is left.
   */
  async clear(): Promise<number> {
    let n = 0
    const top = await readdir(this.dir, { withFileTypes: true }).catch(() => [])
    for (const e of top) {
      if (!e.isDirectory() || !/^[a-z0-9-]{1,2}$/i.test(e.name)) continue
      const folder = join(this.dir, e.name)
      for (const f of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        if (!f.isFile() || !f.name.endsWith('.webp')) continue
        const p = join(folder, f.name)
        // Through the delete check: thumbs's real path inside the data folder's.
        if ((await mayRemove(p, this.dir, [this.d.dataDir])) !== 'yes') continue
        if (
          await unlink(p).then(
            () => true,
            () => false
          )
        )
          n++
      }
    }
    return n
  }
}

/** Where a file stands: there, missing (its drive is connected), or offline. */
export async function fileStateOf(path: string): Promise<FileState> {
  const st = await stat(path).catch((e: NodeJS.ErrnoException) => e)
  if (!(st instanceof Error)) return st.isFile() ? 'ok' : 'missing'
  if (st.code !== 'ENOENT' && st.code !== 'ENOTDIR') return 'offline'
  return (await reachability(dirname(path))) === 'unreachable' ? 'offline' : 'missing'
}
