// Images you attach (Phase 3): picked, pasted or dropped. Each is COPIED into
// the app's data folder (uploads\<id>.<ext>): your file is only ever read,
// never moved, changed or deleted. The copy is checked first: its real type
// (from its bytes, not its name), its size and its metadata, location
// included. Copies the app makes from it (without location, a PNG copy, a
// smaller copy) are new files next to it, made only with your OK (or by the
// "Remove location before sending" setting).
//
// Masks and markup layers you paint are saved the same way (layers\<id>.png),
// after checking they're PNGs with transparency, the same size as the image
// they're for.

import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { Asset } from '@shared/entities'
import {
  MAX_UPLOAD_BYTES,
  REFUSED_TYPES,
  UPLOAD_TYPES,
  type CopyChange,
  type ImageFacts
} from '@shared/edits'
import { log } from '../core/logger'
import type { Database } from '../services/db'
import { extFor } from '../chat/image-store'
import { isSvg, sanitizeSvg, svgPixelSize } from '../media/svg-safe'
import { inspectImage, sniffType } from './inspect'
import { removeLocation } from './location'
import { firstReusable, oneCopyAtATime, reusable, saveCopy } from './save-copy'
import { isPng, pngAlpha, pngChunks, pngHasAlpha, transparentShare } from './png'
import { sniffDocument } from './documents'
import { tooLargeText, uploadLimit, type DocFacts } from '@shared/documents'
import { readPickedFile } from '../core/picked-file'

export const UPLOADS_DIR = 'uploads'

/** A document dropped or pasted on the PC (they attach only through the file picker). */
export const USE_ATTACH_FILE = 'Use Attach a file for documents.'
export const LAYERS_DIR = 'layers'

/** Why a file can't be attached (shown as it is). */
export class UploadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UploadError'
  }
}

export interface UploadDeps {
  dataDir: string
  db: Database
  now?: () => number
}

export interface Attached {
  asset: Asset
  facts: ImageFacts
}

/** A file attached to discuss (Phase 11: text or a PDF). */
export interface AttachedDoc {
  asset: Asset
  doc: DocFacts
}

function typeName(mime: string): string {
  return mime ? mime.replace('image/', '').toUpperCase() : 'unknown'
}

/** A file name without any folder, safe to show (and never a path). */
export function displayName(name: string | undefined): string {
  const n = [...basename(String(name ?? '').replace(/\\/g, '/'))]
    .filter((c) => c.charCodeAt(0) >= 0x20)
    .join('')
  return n.slice(0, 200) || 'image'
}

export class UploadStore {
  constructor(private readonly d: UploadDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now()
  }

  /** Check bytes as an attachment: throws an UploadError with the reason. */
  check(bytes: Uint8Array): ImageFacts {
    if (bytes.byteLength === 0) throw new UploadError('The file is empty.')
    if (bytes.byteLength > MAX_UPLOAD_BYTES)
      throw new UploadError(
        `The file is too large (${Math.round(bytes.byteLength / 1e6)} MB; at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB).`
      )
    const mime = sniffType(bytes)
    if (REFUSED_TYPES[mime]) throw new UploadError(REFUSED_TYPES[mime])
    if (!UPLOAD_TYPES.includes(mime))
      throw new UploadError(
        `${mime ? `${typeName(mime)} images` : 'This file'} can’t be attached: use PNG, JPEG, WebP or GIF.`
      )
    let facts: ImageFacts
    try {
      facts = inspectImage(bytes)
    } catch {
      throw new UploadError('The image file is damaged or cut short.')
    }
    if (!facts.width || !facts.height) throw new UploadError('The image’s size couldn’t be read.')
    return facts
  }

  /**
   * Read a file you chose (only read), and attach a copy: with the pickers'
   * shared helper (core/picked-file.ts): the real place looked up once, the
   * app's data folder refused there, its size limit (by type) checked before
   * anything is read, and one handle.
   */
  async addFromPath(
    path: string,
    /** false: "Attach images" (a document picked there is refused). */
    documents = true
  ): Promise<Attached | AttachedDoc> {
    const { bytes } = await readPickedFile(path, {
      dataDir: this.d.dataDir,
      fail: (m) => new UploadError(m),
      refused: 'That file can’t be attached.',
      maxBytes: (real) => uploadLimit(basename(real)),
      tooLarge: tooLargeText
    })
    return this.add(bytes, basename(path), documents)
  }

  /** Attach a copy of these bytes (a pasted image, or a file's contents). */
  add(
    bytes: Uint8Array,
    name?: string,
    /** false: images only (the PC's paste and drop; files go through Attach a file). */
    documents = true
  ): Promise<Attached | AttachedDoc> {
    return oneCopyAtATime(this.d.db, () => this.addNow(bytes, name, documents))
  }

  private async addNow(
    bytes: Uint8Array,
    name: string | undefined,
    documents: boolean
  ): Promise<Attached | AttachedDoc> {
    if (bytes.byteLength === 0) throw new UploadError('The file is empty.')
    // A file to discuss (Phase 11), when its bytes are one: checked the same way.
    const doc = sniffDocument(bytes, name)
    if (doc && !documents) throw new UploadError(USE_ATTACH_FILE)
    if (doc) return this.addDocument(bytes, displayName(name), doc)
    const facts = this.check(bytes)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    // The same file attached again: a copy the app has whose file is there
    // (otherwise a new upload: nothing is ever written over a file).
    const had = await firstReusable(
      this.d.db,
      this.d.db.assets
        .list()
        .filter((a) => a.source === 'upload' && a.sha256 === sha256 && !a.derivedFrom),
      (m) => new UploadError(m)
    )
    if (had) {
      // Its record gets today's findings (location found by a newer check, say).
      if (JSON.stringify(had.facts) !== JSON.stringify(facts)) {
        const fresh = { ...had, facts }
        this.d.db.assets.put(fresh)
        await this.d.db.assets.flush()
        return { asset: fresh, facts }
      }
      return { asset: had, facts }
    }
    const asset = await this.write(bytes, facts, {
      name: displayName(name),
      sha256
    })
    log.info(`Attached an image (${typeName(facts.mime)}, ${facts.width}×${facts.height})`)
    return { asset, facts }
  }

  /**
   * A document: every attach is a fresh copy with a new id (nothing in the
   * uploads folder is read or compared; its SHA-256 is checked before each send).
   */
  private async addDocument(bytes: Uint8Array, name: string, doc: DocFacts): Promise<AttachedDoc> {
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const id = randomUUID()
    // Saved as .pdf or .txt (backup copies uploads by a 2–5 letter extension);
    // the file's own type stays in `mime`, its name in `originalName`.
    const ext = doc.kind === 'pdf' ? 'pdf' : 'txt'
    const path = join(this.d.dataDir, UPLOADS_DIR, `${id}.${ext}`)
    const ext0 = extname(name)
    const stem = (ext0 ? name.slice(0, -ext0.length) : name) || 'file'
    const asset: Asset = {
      id,
      path,
      name: stem.slice(0, 80),
      bytes: bytes.byteLength,
      format: ext,
      mime: doc.mime,
      media: 'document',
      doc,
      createdAt: this.now(),
      source: 'upload',
      originalName: name,
      sha256
    }
    await saveCopy(this.d.db, this.d.dataDir, asset, bytes, (m) => new UploadError(m))
    log.info(`Attached a file (${doc.kind}, ${doc.bytes} bytes)`)
    return { asset, doc }
  }

  private async write(
    bytes: Uint8Array,
    facts: ImageFacts,
    o: { name: string; sha256: string; derivedFrom?: Asset['derivedFrom'] }
  ): Promise<Asset> {
    const id = randomUUID()
    const ext = extFor(facts.mime)
    const path = join(this.d.dataDir, UPLOADS_DIR, `${id}.${ext}`)
    // The name without its extension (path utilities: no pattern built from the name).
    const ext0 = extname(o.name)
    const stem = (ext0 ? o.name.slice(0, -ext0.length) : o.name) || 'image'
    const asset: Asset = {
      id,
      path,
      name: stem.slice(0, 80),
      width: facts.width,
      height: facts.height,
      bytes: bytes.byteLength,
      format: ext,
      mime: facts.mime,
      createdAt: this.now(),
      source: 'upload',
      originalName: o.name,
      sha256: o.sha256,
      facts,
      ...(o.derivedFrom ? { derivedFrom: o.derivedFrom } : {})
    }
    await saveCopy(this.d.db, this.d.dataDir, asset, bytes, (m) => new UploadError(m))
    return asset
  }

  private async bytesOf(a: Asset): Promise<Uint8Array> {
    try {
      return new Uint8Array(await readFile(a.path))
    } catch {
      throw new UploadError('The image isn’t available any more.')
    }
  }

  /**
   * The size an image is shown at, which a copy or a layer of it must match.
   * An SVG: the size its pixels were drawn at (SvgShow.pixels), read from its
   * file when it was saved before sizes were kept.
   */
  private async shownSize(a: Asset): Promise<{ width: number; height: number }> {
    const svg = isSvg({ path: a.path, mime: a.mime ?? '' })
      ? sanitizeSvg(await this.bytesOf(a))?.svg
      : undefined
    if (svg !== undefined) return svgPixelSize(a, svg)
    return {
      width: a.facts?.shownWidth ?? a.width ?? 0,
      height: a.facts?.shownHeight ?? a.height ?? 0
    }
  }

  /**
   * The file's findings checked again from its bytes (before it's sent):
   * a record saved by an older check, or with none, gets today's. Only the
   * record changes; the file is only read. Null: the file can't be read or
   * isn't an image the checks know (the caller treats that as unknown).
   */
  async refreshFacts(assetId: string): Promise<ImageFacts | null> {
    const a = this.d.db.assets.get(assetId)
    if (!a) return null
    let facts: ImageFacts
    try {
      facts = inspectImage(await this.bytesOf(a))
    } catch {
      return null
    }
    if (JSON.stringify(a.facts) !== JSON.stringify(facts)) {
      this.d.db.assets.put({ ...a, facts })
      await this.d.db.assets.flush()
    }
    return facts
  }

  /** A copy of an image without its location data (null: it had none). */
  withoutLocation(assetId: string): Promise<Attached | null> {
    return oneCopyAtATime(this.d.db, () => this.withoutLocationNow(assetId))
  }

  private async withoutLocationNow(assetId: string): Promise<Attached | null> {
    const a = this.d.db.assets.get(assetId)
    if (!a) throw new UploadError('That image no longer exists.')
    // A copy made before (newest first), checked again: one an older check
    // made may still hold location it didn't know about; then a new one is made.
    const made = this.d.db.assets
      .list()
      .filter(
        (x) =>
          x.derivedFrom?.assetId === assetId &&
          x.derivedFrom.changes.length === 1 &&
          x.derivedFrom.changes[0] === 'no-location'
      )
      .reverse()
    for (const x of made) {
      // Its file gone or not readable as an image: a new one is made.
      const facts = await this.refreshFacts(x.id)
      if (facts && !facts.location && (await reusable(this.d.db, x, (m) => new UploadError(m))))
        return { asset: this.d.db.assets.get(x.id) ?? x, facts }
    }
    const r = removeLocation(await this.bytesOf(a))
    if (!r.removed.length) return null
    const facts = inspectImage(r.bytes)
    const asset = await this.write(r.bytes, facts, {
      name: a.originalName ?? `${a.name}.${a.format}`,
      sha256: createHash('sha256').update(r.bytes).digest('hex'),
      derivedFrom: { assetId, changes: ['no-location'], removed: r.removed }
    })
    return { asset, facts }
  }

  /** The copies the app already made of this image with these changes. */
  private copiesOf(assetId: string, changes: CopyChange[]): Asset[] {
    const want = [...changes].sort().join(',')
    return this.d.db.assets
      .list()
      .filter(
        (x) =>
          x.derivedFrom?.assetId === assetId && [...x.derivedFrom.changes].sort().join(',') === want
      )
  }

  /**
   * A copy made in the window (as PNG, or smaller), checked here: a real PNG,
   * JPEG or WebP; a PNG copy has the image's shown size; a smaller copy keeps
   * its shape and is smaller. Its location data is gone (the window's canvas
   * keeps none).
   */
  addCopy(
    assetId: string,
    bytes: Uint8Array,
    changes: CopyChange[],
    removed: string[] = []
  ): Promise<Attached> {
    return oneCopyAtATime(this.d.db, () => this.addCopyNow(assetId, bytes, changes, removed))
  }

  private async addCopyNow(
    assetId: string,
    bytes: Uint8Array,
    changes: CopyChange[],
    removed: string[]
  ): Promise<Attached> {
    const a = this.d.db.assets.get(assetId)
    if (!a) throw new UploadError('That image no longer exists.')
    if (a.source === 'mask' || a.source === 'markup')
      throw new UploadError(`A ${a.source} can’t be copied as an image.`)
    const facts = this.check(bytes)
    // An SVG that isn't drawn live (1.14.0): the window has no pixels of it.
    if (a.svgDrawn?.ok === false)
      throw new UploadError('This SVG is too complex to draw, so it can’t be attached.')
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(facts.mime))
      throw new UploadError('The copy isn’t a PNG, JPEG or WebP image.')
    if (changes.includes('png') && facts.mime !== 'image/png')
      throw new UploadError('The PNG copy isn’t a PNG.')
    const { width: w0, height: h0 } = await this.shownSize(a)
    if (changes.includes('smaller')) {
      if (facts.width >= w0 && facts.height >= h0)
        throw new UploadError('The smaller copy isn’t smaller.')
      const r0 = w0 / h0
      const r1 = facts.width / facts.height
      if (Math.abs(r0 - r1) / r0 > 0.02) throw new UploadError('The smaller copy changed shape.')
    } else if (facts.width !== w0 || facts.height !== h0)
      throw new UploadError('The PNG copy isn’t the same size as the image.')
    const made = await firstReusable(
      this.d.db,
      this.copiesOf(assetId, changes).filter(
        (x) => x.width === facts.width && x.height === facts.height
      ),
      (m) => new UploadError(m)
    )
    if (made) return { asset: made, facts: made.facts! }
    const asset = await this.write(bytes, facts, {
      name: a.originalName ?? `${a.name}.${a.format}`,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      derivedFrom: {
        assetId,
        changes,
        removed: [
          ...removed,
          ...(a.facts?.metadata.length ? ['Other metadata (the copy has none)'] : [])
        ]
      }
    })
    return { asset, facts }
  }

  /**
   * Save a mask or markup layer for an image. A mask: transparent where the
   * image may change. Markup: your drawing on a transparent background. Both
   * must be PNGs with transparency, the image's shown size.
   */
  async saveLayer(kind: 'mask' | 'markup', forId: string, bytes: Uint8Array): Promise<Asset> {
    const target = this.d.db.assets.get(forId)
    if (!target) throw new UploadError('That image no longer exists.')
    if (!isPng(bytes)) throw new UploadError(`The ${kind} must be a PNG.`)
    let alpha: { width: number; height: number; alpha: Uint8Array }
    try {
      if (!pngHasAlpha(pngChunks(bytes)))
        throw new UploadError(`The ${kind} has no transparency (an alpha channel).`)
      alpha = await pngAlpha(bytes)
    } catch (err) {
      if (err instanceof UploadError) throw err
      throw new UploadError(`The ${kind} couldn’t be read: ${(err as Error).message}`)
    }
    const { width: w, height: h } = await this.shownSize(target)
    if (alpha.width !== w || alpha.height !== h)
      throw new UploadError(
        `The ${kind} is ${alpha.width}×${alpha.height}, but the image is ${w}×${h}: they must be the same size.`
      )
    const share = transparentShare(alpha.alpha)
    if (share === 0)
      throw new UploadError(
        kind === 'mask'
          ? 'The mask has no painted area: paint where the image should change.'
          : 'The markup layer has no transparent pixels.'
      )
    if (kind === 'markup' && share === 1)
      throw new UploadError('The markup layer is empty: draw on the image first.')
    const id = randomUUID()
    const path = join(this.d.dataDir, LAYERS_DIR, `${id}.png`)
    const asset: Asset = {
      id,
      path,
      name: `${kind} for ${target.name}`.slice(0, 80),
      width: alpha.width,
      height: alpha.height,
      bytes: bytes.byteLength,
      format: 'png',
      mime: 'image/png',
      createdAt: this.now(),
      source: kind,
      layerFor: forId,
      transparentShare: share
    }
    await saveCopy(this.d.db, this.d.dataDir, asset, bytes, (m) => new UploadError(m))
    return asset
  }
}
