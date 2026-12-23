// Save for print (Phase 14c): a PNG at a print size's exact pixels with the
// PPI written in (pHYs), named after the image, into a folder you pick. Never
// stretched: a few extra pixels are trimmed evenly from the edges; a different
// size is scaled evenly with the pinned ffmpeg (the scale step's Lanczos,
// fixed arguments) to cover the target, then trimmed; cutting more than a
// little (another shape) needs your OK. Never over a file: "keep both" adds a
// suffix, Cancel writes nothing. Location is removed as Export does, and the
// metadata is never written into the PNG: only a sidecar file, when Export's
// defaults say so. The originals are only read.
//
// An SVG (1.14.0) is never enlarged as a picture: the hidden window draws its
// cleaned shapes at the print's pixels, then it's trimmed like the others.

import { randomUUID } from 'node:crypto'
import { access, mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Asset } from '@shared/entities'
import type { PrintItem } from '@shared/api'
import type { ExportField } from '@shared/gallery'
import type { MetadataExport } from '@shared/types'
import { cutsMuch, printFit, printPixels, type PrintSize } from '@shared/print'
import { safeSegment, uniqueName } from '@shared/naming'
import { JsonStore } from '../core/json-store'
import { writeNewFile } from '../core/file-moves'
import { log } from '../core/logger'
import { removeLocation } from '../edits/location'
import {
  isPng,
  physChunk,
  pngChunk,
  pngChunks,
  pngHeader,
  joinPaced,
  breathe,
  SLICE_PIXELS,
  pngPixels,
  PNG_SIGNATURE,
  withPhys,
  writeRgbaPng,
  type RgbaImage
} from '../edits/png'
import { isExifSegment, jpegSegments, readExif, webpChunks } from '../edits/inspect'
import { imageSize } from '../chat/image-store'
import type { FfmpegExe } from '../media/ffmpeg-run'
import { runFfmpeg } from '../media/ffmpeg-run'
import { PRINT_SCALE, printScaleArgs, sniffInput } from '../media/recipe-args'
import { CONVERT_TMP } from '../media/convert'
import { isSvgMime, sanitizeSvg, svgBox } from '../media/svg-safe'
import type { SvgFrameRenderer } from '../media/svg-tiles'
import type { Database } from '../services/db'
import { buildMeta, sidecarText } from './metadata'
import { contextOf } from './export'

/** The largest print Save for print makes (pixels; only this path). */
export const PRINT_MAX_PIXELS = 40_000_000

export type { PrintItem }

export interface PrintSaveDeps {
  db: Database
  dataDir: string
  roots: readonly string[]
  fileOf: (id: string) => Promise<{ path: string; mime: string } | null>
  ffmpeg: () => Promise<FfmpegExe | null>
  /** Draws SVGs (the hidden window); absent: SVGs are refused. */
  svg?: Pick<SvgFrameRenderer, 'frames'>
  removeLocation: () => boolean
  exportMeta: () => { metadata: MetadataExport; fields: ExportField[] }
  /** The native "choose a folder" dialog, starting in `defaultPath`. */
  pickFolder: (defaultPath: string | undefined) => Promise<string | null>
  openPath: (path: string) => Promise<string>
  showItem: (path: string) => void
  timeoutMs?: number
}

const STILLS: Record<string, 'png_pipe' | 'jpeg_pipe' | 'webp_pipe'> = {
  'image/png': 'png_pipe',
  'image/jpeg': 'jpeg_pipe',
  'image/webp': 'webp_pipe'
}

/** Ancillary chunks a re-encoded RGBA PNG keeps (colour, time), in order. */
const KEEP = new Set(['iCCP', 'sRGB', 'gAMA', 'cHRM', 'cICP', 'tIME'])

/** A PNG's text and EXIF chunks: dropped, never inflated (the sidecar keeps the metadata). */
const DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf'])

/** The PNG without its text and EXIF chunks (nothing else changes; copied in slices). */
async function withoutText(bytes: Uint8Array): Promise<Uint8Array> {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks = pngChunks(bytes)
  if (!chunks.some((c) => DROP.has(c.type))) return bytes
  return joinPaced([
    PNG_SIGNATURE,
    ...chunks
      .filter((c) => !DROP.has(c.type))
      .map((c) => b.subarray(c.at, c.at + 12 + c.data.length))
  ])
}

function keptChunks(bytes: Uint8Array): Buffer[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return pngChunks(bytes)
    .filter((c) => KEEP.has(c.type))
    .map((c) => b.subarray(c.at, c.at + 12 + c.data.length))
}

/** The centre `w` × `h` of a picture at least that big (rows copied in slices). */
async function cropCentre(img: RgbaImage, w: number, h: number): Promise<RgbaImage> {
  const x0 = Math.floor((img.width - w) / 2)
  const y0 = Math.floor((img.height - h) / 2)
  const data = new Uint8Array(w * h * 4)
  let done = 0
  for (let y = 0; y < h; y++) {
    data.set(
      img.data.subarray(((y0 + y) * img.width + x0) * 4, ((y0 + y) * img.width + x0 + w) * 4),
      y * w * 4
    )
    if ((done += w) >= SLICE_PIXELS) {
      done = 0
      await breathe()
    }
  }
  return { width: w, height: h, data }
}

export class PrintSaveService {
  private readonly folders: JsonStore<{ folders: Record<string, string> }>
  /** Folders you picked (token → path) and files just saved (token → path): only these are used. */
  private readonly picked = new Map<string, string>()
  private readonly saved = new Map<string, string>()
  private loaded: Promise<unknown> | null = null

  constructor(private readonly d: PrintSaveDeps) {
    this.folders = new JsonStore(join(d.dataDir, 'print-folders.json'), d.roots, () => ({
      folders: {}
    }))
  }

  private load(): Promise<unknown> {
    this.loaded ??= this.folders.load()
    return this.loaded
  }

  /** What saving these images would do (nothing is written). */
  async plan(ids: readonly string[], print?: PrintSize): Promise<PrintItem[]> {
    const hasFfmpeg = !!(await this.d.ffmpeg())
    const out: PrintItem[] = []
    for (const id of ids.slice(0, 500)) {
      const a = this.d.db.assets.get(id)
      if (a)
        out.push(await this.planOne(a, print, hasFfmpeg).catch((e: Error) => this.failed(a, e)))
    }
    return out
  }

  private failed(a: Asset, e: Error): PrintItem {
    return {
      id: a.id,
      name: a.name,
      fileName: `${safeSegment(a.name, 'image', 100)}.png`,
      from: { width: a.width ?? 0, height: a.height ?? 0 },
      to: { width: 0, height: 0 },
      ppi: 0,
      problem: e.message
    }
  }

  private async planOne(
    a: Asset,
    override: PrintSize | undefined,
    hasFfmpeg: boolean
  ): Promise<PrintItem> {
    const p = a.print ?? override
    const base: PrintItem = {
      id: a.id,
      name: a.name,
      fileName: `${safeSegment(a.name, 'image', 100)}.png`,
      from: { width: a.width ?? 0, height: a.height ?? 0 },
      to: { width: 0, height: 0 },
      ppi: p?.ppi ?? 0,
      ...(p ? { print: p.name } : {})
    }
    if (!p) return { ...base, problem: 'Pick a print size: this image wasn’t made for one.' }
    const to = printPixels(p)
    base.to = to
    if (to.width * to.height > PRINT_MAX_PIXELS)
      return { ...base, problem: 'That print is over 40 million pixels: pick a lower PPI.' }
    const f = await this.d.fileOf(a.id)
    if (!f) return { ...base, problem: 'Its file isn’t available.' }
    if (isSvgMime(f.mime) && this.d.svg) {
      if (a.animated) return { ...base, problem: `${NOT_STILL} (this SVG is animated)` }
      const drawn = await readSvg(f.path)
      if (!drawn) return { ...base, problem: 'Its SVG couldn’t be read.' }
      return { ...base, ...drawPlan(drawn.box, to) }
    }
    // The type from the record first: nothing of a video or another kind of file is read.
    if (a.media === 'video' || !STILLS[f.mime]) return { ...base, problem: NOT_STILL }
    // A PNG's header chunks; a JPEG or WebP whole (by its first bytes); nothing else.
    const head = await readHead(f.path)
    const sniffed = sniffInput(head)
    if (!sniffed || sniffed.moving) return { ...base, problem: NOT_STILL }
    // The size and orientation from the file's own bytes (never the records).
    const size = readFacts(head)
    if (!size) return { ...base, problem: 'Its size couldn’t be read.' }
    if (size.rotated) return { ...base, problem: ROTATED }
    const { width: w, height: h } = size
    base.from = { width: w, height: h }
    const fit = printFit({ width: w, height: h }, to, isPng(head))
    if (fit.how === 'exact') return { ...base, how: 'exact' }
    if (fit.how === 'trim') return { ...base, how: 'trim', cut: fit.cut }
    const { width: sw, height: sh } = fit.scaled
    const item: PrintItem = {
      ...base,
      how: 'resize',
      factor: Math.round((sw * 100) / w) / 100,
      cut: fit.cut,
      crop: fit.crop
    }
    if (sw > PRINT_SCALE.maxEdge || sh > PRINT_SCALE.maxEdge || sw * sh > PRINT_SCALE.maxPixels)
      return { ...item, problem: 'That print is too large to make from this image.' }
    if (!hasFfmpeg)
      return {
        ...item,
        problem:
          'Resizing needs ffmpeg (Settings → Video & animation); only a small trim works without it.'
      }
    return item
  }

  /** Pick the folder (starting in the one last used for this project): a token, and the names taken there. */
  async chooseFolder(
    ids: readonly string[]
  ): Promise<{ token: string; folder: string; taken: string[] } | null> {
    await this.load()
    // Remembered per project: the first image's chat's project ('_' = none).
    const first = ids.length ? this.d.db.assets.get(ids[0]) : undefined
    const session = first?.sessionId ? this.d.db.sessions.get(first.sessionId) : undefined
    const key = session?.projectId ?? '_'
    const folder = await this.d.pickFolder(this.folders.value.folders[key])
    if (!folder) return null
    this.folders.update((x) => {
      x.folders[key] = folder
    })
    const token = randomUUID()
    this.picked.set(token, folder)
    await mkdir(folder, { recursive: true })
    const names = new Set((await readdir(folder)).map((n) => n.toLowerCase()))
    // Taken: already in the folder, or the same name twice in this batch (asked the same way).
    const seen = new Set<string>()
    const taken = new Set<string>()
    for (const id of ids) {
      const a = this.d.db.assets.get(id)
      if (!a) continue
      const n = `${safeSegment(a.name, 'image', 100)}.png`
      if (names.has(n.toLowerCase()) || seen.has(n.toLowerCase())) taken.add(n)
      seen.add(n.toLowerCase())
    }
    return { token, folder: basename(folder), taken: [...taken] }
  }

  /** Save them into the folder you picked. A taken name: kept both (a suffix), or skipped. */
  async save(
    folderToken: string,
    ids: readonly string[],
    o: { print?: PrintSize; keepBoth: boolean; cropOk: boolean }
  ): Promise<{
    saved: { id: string; name: string; token: string }[]
    skipped: { name: string; why: string }[]
  }> {
    const folder = this.picked.get(folderToken)
    if (!folder) throw new Error('Pick the folder again.')
    const items = await this.plan(ids, o.print)
    const saved: { id: string; name: string; token: string }[] = []
    const skipped: { name: string; why: string }[] = []
    for (const it of items) {
      if (it.problem) {
        skipped.push({ name: it.name, why: it.problem })
        continue
      }
      if (it.crop && !o.cropOk) {
        skipped.push({ name: it.name, why: 'It would cut off part of the image.' })
        continue
      }
      try {
        const r = await this.write(it, folder, o)
        if (r) saved.push(r)
        else skipped.push({ name: it.name, why: 'A file with that name is already there.' })
      } catch (err) {
        log.warn(`Save for print: ${it.name}: ${(err as Error).message}`)
        skipped.push({ name: it.name, why: (err as Error).message })
      }
    }
    log.info(
      `Saved ${saved.length} image(s) for print${skipped.length ? `, ${skipped.length} skipped` : ''}`
    )
    return { saved, skipped }
  }

  private async write(
    it: PrintItem,
    folder: string,
    o: { print?: PrintSize; keepBoth: boolean }
  ): Promise<{ id: string; name: string; token: string } | null> {
    const a = this.d.db.assets.get(it.id)
    const f = a && (await this.d.fileOf(a.id))
    if (!a || !f) throw new Error('Its file isn’t available.')
    const p = (a.print ?? o.print)!
    let src: Uint8Array = it.how === 'draw' ? await this.draw(f.path, it) : await readFile(f.path)
    // What's written is planned from these very bytes: the same size, no rotation flag.
    const size = readFacts(src)
    if (size?.rotated) throw new Error(ROTATED)
    if (
      it.how !== 'draw' &&
      (!size || size.width !== it.from.width || size.height !== it.from.height)
    )
      throw new Error('Its file changed: try again.')
    // A PNG loses its text and EXIF chunks (never inflated); a JPEG or WebP
    // (nothing compressed in its metadata) has its location removed as Export does.
    if (isPng(src)) src = await withoutText(src)
    else if (this.d.removeLocation()) {
      const r = removeLocation(src)
      if (r.removed.length) src = r.bytes
    }
    let out: Buffer
    if (it.how === 'exact') out = await withPhys(src, p.ppi)
    else {
      const big = it.how === 'resize' ? await this.scale(src, f.mime, it) : src
      const img = await pngPixels(big, PRINT_SCALE.maxPixels)
      if (img.width < it.to.width || img.height < it.to.height)
        throw new Error('It couldn’t be made big enough.')
      if (
        cutsMuch(img.width - it.to.width - (it.cut?.x ?? 0), it.to.width) ||
        cutsMuch(img.height - it.to.height - (it.cut?.y ?? 0), it.to.height)
      )
        throw new Error('The resized image wasn’t the size expected.')
      const kept = it.how === 'trim' ? keptChunks(src) : []
      // RGB when nothing is transparent (smaller files, the same pixels; 1.7.1).
      out = await writeRgbaPng(
        await cropCentre(img, it.to.width, it.to.height),
        [...kept, physChunk(p.ppi)],
        { rgbIfOpaque: true }
      )
    }
    const { metadata, fields } = this.d.exportMeta()
    // Never into the PNG (the dialog promises text metadata is left out): a sidecar only.
    const meta =
      metadata !== 'sidecar'
        ? null
        : {
            ...buildMeta(a, fields, contextOf(this.d.db, a)),
            print: { name: p.name, ppi: p.ppi, width: it.to.width, height: it.to.height }
          }
    // Never over a file: exclusive create; a taken name gets a suffix only with "keep both".
    const stem = safeSegment(a.name, 'image', 100)
    for (let attempt = 0; attempt < 20; attempt++) {
      const names = new Set((await readdir(folder)).map((n) => n.toLowerCase()))
      const first = `${stem}.png`
      if (names.has(first.toLowerCase()) && !o.keepBoth) return null
      const name = uniqueName(stem, '.png', (n) => names.has(n.toLowerCase()))
      const target = join(folder, name)
      try {
        await writeNewFile(target, out)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw err
      }
      if (meta) {
        const scNames = new Set((await readdir(folder)).map((n) => n.toLowerCase()))
        const sc = uniqueName(name.slice(0, -4), '.json', (n) => scNames.has(n.toLowerCase()))
        await writeNewFile(join(folder, sc), Buffer.from(sidecarText(meta), 'utf8'))
      }
      const token = randomUUID()
      this.saved.set(token, target)
      return { id: a.id, name, token }
    }
    throw new Error('No free name in that folder.')
  }

  /** An SVG's cleaned shapes, drawn at the size planned (a PNG, in the app's own temp folder). */
  private async draw(path: string, it: PrintItem): Promise<Uint8Array> {
    const s = await readSvg(path)
    const now = s && drawPlan(s.box, it.to)
    if (!s || now?.cut?.x !== it.cut?.x || now?.cut?.y !== it.cut?.y)
      throw new Error('Its file changed: try again.')
    const dir = join(this.d.dataDir, CONVERT_TMP, randomUUID())
    await mkdir(dir, { recursive: true })
    try {
      const [png] = await this.d.svg!.frames(
        s.svg,
        it.to.width + it.cut!.x,
        it.to.height + it.cut!.y,
        [0],
        dir,
        new AbortController().signal
      )
      return new Uint8Array(await readFile(png))
    } finally {
      // Only the app's own temp folder for this job.
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** Scale evenly with ffmpeg (fixed arguments) into a PNG, in the app's own temp folder. */
  private async scale(src: Uint8Array, mime: string, it: PrintItem): Promise<Uint8Array> {
    const exe = await this.d.ffmpeg()
    if (!exe) throw new Error('Resizing needs ffmpeg (Settings → Video & animation).')
    const demuxer = STILLS[mime]
    if (!demuxer || !isStill(src)) throw new Error('Only still images can be saved for print.')
    const dir = join(this.d.dataDir, CONVERT_TMP, randomUUID())
    await mkdir(dir, { recursive: true })
    try {
      const input = join(dir, 'in')
      const output = join(dir, 'out.png')
      await writeFile(input, src, { flag: 'wx' })
      const width = it.to.width + it.cut!.x
      const r = await runFfmpeg(exe, printScaleArgs(input, demuxer, width, output), {
        cwd: dir,
        timeoutMs: this.d.timeoutMs ?? 120_000
      })
      if (r.code !== 0)
        throw new Error(r.timedOut ? 'Resizing took too long.' : 'ffmpeg couldn’t resize it.')
      const bytes = new Uint8Array(await readFile(output))
      if (!isPng(bytes)) throw new Error('ffmpeg didn’t make a PNG.')
      pngHeader(pngChunks(bytes))
      return bytes
    } finally {
      // Only the app's own temp folder for this job.
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** Open a file Save for print just made, in Windows' default app. */
  async open(token: string): Promise<void> {
    const err = await this.d.openPath(await this.savedPath(token))
    if (err) throw new Error(err)
  }

  /** Show a file Save for print just made in its folder. */
  async show(token: string): Promise<void> {
    this.d.showItem(await this.savedPath(token))
  }

  /** A path this app saved in this session, by its token (never a path from the window). */
  private async savedPath(token: string): Promise<string> {
    const path = this.saved.get(token)
    if (!path) throw new Error('That file isn’t one this window just saved.')
    // Moved or deleted since: said (Windows' Show in folder gives no answer of its own).
    await access(path).catch(() => {
      throw new Error('The file isn’t there any more')
    })
    return path
  }

  /**
   * Writes only a change still waiting to be saved: never the defaults over
   * the remembered folders when the store wasn't read this run.
   */
  async close(): Promise<void> {
    await this.folders.idle().catch(() => undefined)
  }
}

const ROTATED = 'This image has a rotation flag: rotate it first in Conversions'
/** An SVG's cleaned text and its exact shape, or null. */
async function readSvg(
  path: string
): Promise<{ svg: string; box: { width: number; height: number } } | null> {
  const safe = sanitizeSvg(await readFile(path))
  return safe && { svg: safe.svg, box: svgBox(safe.svg) ?? { width: 1024, height: 1024 } }
}

/**
 * An SVG at a print's pixels: drawn to cover it (exactly, when it has its
 * shape), then trimmed evenly. With another shape it's drawn a pixel larger
 * on each side, so no edge is a part-empty row.
 */
function drawPlan(
  box: { width: number; height: number },
  to: { width: number; height: number }
): Pick<PrintItem, 'from' | 'how' | 'cut' | 'crop' | 'problem'> {
  const from = {
    width: Math.max(1, Math.round(box.width)),
    height: Math.max(1, Math.round(box.height))
  }
  const same = Math.abs((box.width * to.height) / (box.height * to.width) - 1) < 1e-9
  const k = same ? 0 : Math.max((to.width + 2) / box.width, (to.height + 2) / box.height)
  const width = same ? to.width : Math.ceil(box.width * k)
  const height = same ? to.height : Math.ceil(box.height * k)
  const cut = { x: width - to.width, y: height - to.height }
  if (
    width > PRINT_SCALE.maxEdge ||
    height > PRINT_SCALE.maxEdge ||
    width * height > PRINT_SCALE.maxPixels
  )
    return { from, problem: 'That print is too large to make from this image.' }
  return {
    from,
    how: 'draw',
    cut,
    crop: cutsMuch(cut.x, to.width) || cutsMuch(cut.y, to.height)
  }
}

const NOT_STILL = 'Save for print works on still images'

/** A PNG's chunks planning needs (size, frames, EXIF); others are skipped unread. */
const HEAD_CHUNKS = new Set(['IHDR', 'acTL', 'eXIf'])

/**
 * What planning reads of an image file: a PNG's signature and the chunks it
 * needs before its first IDAT, in small async reads (as a tiny PNG: an empty
 * IDAT and IEND after them); a JPEG or WebP whole (asynchronously: its EXIF
 * can be anywhere, so the preview and the save always agree).
 */
async function readHead(path: string): Promise<Uint8Array> {
  const fh = await open(path, 'r')
  try {
    const sig = Buffer.alloc(8)
    await fh.read(sig, 0, 8, 0)
    if (!sig.equals(PNG_SIGNATURE)) {
      // Only a JPEG or WebP is read whole (its EXIF can be anywhere); anything else: its first bytes.
      const head = Buffer.alloc(12)
      await fh.read(head, 0, 12, 0)
      const jpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
      const webp =
        head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP'
      return jpeg || webp ? await readFile(path) : head
    }
    const parts: Buffer[] = [PNG_SIGNATURE]
    let at = 8
    for (let n = 0; n < 1000; n++) {
      const hdr = Buffer.alloc(8)
      if ((await fh.read(hdr, 0, 8, at)).bytesRead < 8) break
      const len = hdr.readUInt32BE(0)
      const type = hdr.toString('latin1', 4, 8)
      if (type === 'IDAT' || type === 'IEND') break
      if (HEAD_CHUNKS.has(type) && len <= 1024 * 1024) {
        const body = Buffer.alloc(len + 4)
        if ((await fh.read(body, 0, len + 4, at + 8)).bytesRead < len + 4) break
        parts.push(hdr, body)
      }
      at += 12 + len
    }
    return Buffer.concat([
      ...parts,
      pngChunk('IDAT', Buffer.alloc(0)),
      pngChunk('IEND', Buffer.alloc(0))
    ])
  } finally {
    await fh.close()
  }
}

/**
 * The stored pixels' size (a PNG's IHDR, a JPEG's or WebP's header), and
 * whether an EXIF orientation other than 1 is set (only the EXIF is read:
 * never a text chunk, nothing inflated).
 */
function readFacts(b: Uint8Array): { width: number; height: number; rotated: boolean } | null {
  try {
    const size = imageSize(b)
    if (!size?.width || !size.height) return null
    const u = Buffer.from(b.buffer, b.byteOffset, b.byteLength)
    let exif: Buffer | undefined
    if (isPng(u)) exif = pngChunks(u).find((c) => c.type === 'eXIf')?.data
    else if (u[0] === 0xff && u[1] === 0xd8)
      exif = jpegSegments(u).find(isExifSegment)?.data.subarray(6)
    else if (u.toString('latin1', 8, 12) === 'WEBP') {
      const c = webpChunks(u).find((x) => x.fourcc === 'EXIF')?.data
      exif = c && c.toString('latin1', 0, 6) === 'Exif\0\0' ? c.subarray(6) : c
    }
    const o = exif ? readExif(exif).orientation : undefined
    return { ...size, rotated: !!o && o !== 1 }
  } catch {
    return null
  }
}

function isStill(b: Uint8Array): boolean {
  const s = sniffInput(b)
  return !!s && !s.moving
}
