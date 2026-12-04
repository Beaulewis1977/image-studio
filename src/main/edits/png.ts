// PNG reading and writing (pure JS with node:zlib: no native modules): the
// chunk list, and the alpha of every pixel, so a mask or markup layer can be
// checked before it's sent (an alpha channel, the same size as the image,
// some transparent pixels); every pixel's RGBA and a writer (Phase 14c: keep
// outside the mask, Save for print), and the pHYs chunk (pixels per metre).

import { crc32 as zlibCrc32, createDeflate, deflateSync, inflate } from 'node:zlib'
import { promisify } from 'node:util'

const inflateAsync = promisify(inflate)

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** CRC-32 with Node's own zlib.crc32 (native: a big IDAT doesn't hold up the main process). */
export function crc32(buf: Uint8Array): number {
  return zlibCrc32(buf) >>> 0
}

export function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const name = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(zlibCrc32(data, zlibCrc32(name)) >>> 0)
  return Buffer.concat([len, name, data, crc])
}

export interface PngChunk {
  type: string
  /** Offset of the chunk (its length field) in the file. */
  at: number
  data: Buffer
}

export function isPng(b: Uint8Array): boolean {
  return b.length > 8 && Buffer.from(b.buffer, b.byteOffset, 8).equals(PNG_SIGNATURE)
}

/** The chunks of a PNG (throws when it's not one, or is cut short). */
export function pngChunks(bytes: Uint8Array): PngChunk[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (!isPng(b)) throw new Error('Not a PNG file.')
  const out: PngChunk[] = []
  let o = 8
  while (o + 12 <= b.length) {
    const len = b.readUInt32BE(o)
    if (o + 12 + len > b.length) throw new Error('The PNG file is cut short.')
    const type = b.toString('latin1', o + 4, o + 8)
    out.push({ type, at: o, data: b.subarray(o + 8, o + 8 + len) })
    o += 12 + len
    if (type === 'IEND') break
  }
  return out
}

/** A PNG with chunks left out or replaced (kept in order; CRCs recomputed for replaced ones). */
export function rebuildPng(
  bytes: Uint8Array,
  change: (c: PngChunk) => Buffer | null | undefined
): Buffer {
  const parts: Buffer[] = [PNG_SIGNATURE]
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const c of pngChunks(bytes)) {
    const next = change(c)
    if (next === null) continue
    if (next === undefined) parts.push(b.subarray(c.at, c.at + 12 + c.data.length))
    else parts.push(pngChunk(c.type, next))
  }
  return Buffer.concat(parts)
}

export interface PngHeader {
  width: number
  height: number
  bitDepth: number
  colorType: number
  interlaced: boolean
}

export function pngHeader(chunks: PngChunk[]): PngHeader {
  const h = chunks[0]
  if (!h || h.type !== 'IHDR' || h.data.length < 13) throw new Error('The PNG has no header.')
  return {
    width: h.data.readUInt32BE(0),
    height: h.data.readUInt32BE(4),
    bitDepth: h.data[8],
    colorType: h.data[9],
    interlaced: h.data[12] === 1
  }
}

/** The PNG can carry transparency (an alpha channel, or a transparency chunk). */
export function pngHasAlpha(chunks: PngChunk[]): boolean {
  const { colorType } = pngHeader(chunks)
  return colorType === 4 || colorType === 6 || chunks.some((c) => c.type === 'tRNS')
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

/** Undo one row's PNG filter (its filter byte is at `at`) into `cur`. */
function unfilterLine(
  raw: Uint8Array,
  at: number,
  stride: number,
  bpp: number,
  prev: Uint8Array,
  cur: Uint8Array
): void {
  const f = raw[at]
  const line = raw.subarray(at + 1, at + 1 + stride)
  for (let i = 0; i < stride; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0
    const b = prev[i]
    const c = i >= bpp ? prev[i - bpp] : 0
    let v = line[i]
    if (f === 1) v += a
    else if (f === 2) v += b
    else if (f === 3) v += (a + b) >> 1
    else if (f === 4) {
      const p = a + b - c
      const pa = Math.abs(p - a)
      const pb = Math.abs(p - b)
      const pc = Math.abs(p - c)
      v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
    }
    cur[i] = v & 255
  }
}

/** Let the main process breathe between slices of a big picture. */
export const breathe = (): Promise<void> => new Promise((r) => setImmediate(r))
/** Every pixel loop breathes after this many pixels worked on (rows of any width). */
export const SLICE_PIXELS = 262_144

/** The largest picture this decodes (a mask is the image's size: 4K is ~8.3 MP). */
const MAX_DECODE_PIXELS = 40_000_000

/**
 * Every pixel's alpha (0–255), row by row. Non-interlaced PNGs only (what the
 * app's own editor writes); others throw with a plain reason. Async: zlib runs
 * off the main thread (never past the size it should be) and the rows go in slices.
 */
export async function pngAlpha(
  bytes: Uint8Array
): Promise<{ width: number; height: number; alpha: Uint8Array }> {
  const chunks = pngChunks(bytes)
  const h = pngHeader(chunks)
  if (h.interlaced)
    throw new Error('Interlaced PNGs can’t be checked: save it without interlacing.')
  const ch = CHANNELS[h.colorType]
  if (!ch || ![1, 2, 4, 8, 16].includes(h.bitDepth))
    throw new Error('This PNG type isn’t supported.')
  if (h.width * h.height > MAX_DECODE_PIXELS) throw new Error('The picture is too large to check.')
  const bitsPerPixel = ch * h.bitDepth
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8))
  const stride = Math.ceil((h.width * bitsPerPixel) / 8)
  const raw = await inflateExact(chunks, (stride + 1) * h.height)
  const trns = chunks.find((c) => c.type === 'tRNS')?.data
  const alpha = new Uint8Array(h.width * h.height)
  let prev = new Uint8Array(stride)
  let cur = new Uint8Array(stride)
  let done = 0
  for (let y = 0; y < h.height; y++) {
    unfilterLine(raw, y * (stride + 1), stride, bpp, prev, cur)
    for (let x = 0; x < h.width; x++) {
      let al = 255
      if (h.colorType === 6 || h.colorType === 4) {
        // The alpha sample is the last channel (its high byte at 16 bits).
        const at = h.bitDepth === 16 ? (x * ch + ch - 1) * 2 : x * ch + ch - 1
        al = cur[at]
      } else if (trns) {
        if (h.colorType === 3) {
          const per = 8 / h.bitDepth
          const idx =
            h.bitDepth === 8
              ? cur[x]
              : (cur[Math.floor(x / per)] >> (8 - h.bitDepth * ((x % per) + 1))) &
                ((1 << h.bitDepth) - 1)
          al = idx < trns.length ? trns[idx] : 255
        }
        // Gray / RGB with a single transparent colour: rare for masks; treated as opaque.
      }
      alpha[y * h.width + x] = al
    }
    const t = prev
    prev = cur
    cur = t
    if ((done += h.width) >= SLICE_PIXELS) {
      done = 0
      await breathe()
    }
  }
  return { width: h.width, height: h.height, alpha }
}

/** How much of a layer is transparent (0–1), and whether any of it is. */
export function transparentShare(alpha: Uint8Array): number {
  let n = 0
  for (const a of alpha) if (a === 0) n++
  return alpha.length ? n / alpha.length : 0
}

// ─── Every pixel, and writing (Phase 14c) ────────────────────────────────

export interface RgbaImage {
  width: number
  height: number
  /** 4 bytes a pixel (R, G, B, A), row by row. */
  data: Uint8Array
}

/**
 * The pixel rows of the IDAT chunks, off the main thread, never more than
 * `size` bytes (inflating stops there: anything bigger is refused), and never fewer.
 */
async function inflateExact(chunks: PngChunk[], size: number): Promise<Buffer> {
  let raw: Buffer
  try {
    raw = await inflateAsync(
      Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)),
      { maxOutputLength: size }
    )
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
      throw new Error('The PNG holds more pixel data than its size says.', { cause: err })
    throw err
  }
  if (raw.length < size) throw new Error('The PNG’s pixels are cut short.')
  return raw
}

/**
 * Every pixel as 8-bit RGBA, exactly as stored (no colour or gamma change).
 * 8-bit (or less) non-interlaced PNGs of any colour type, with tRNS; 16-bit
 * and interlaced ones throw with a plain reason (they can't be kept exactly).
 * Async: zlib runs off the main thread and the rows go in slices.
 */
export async function pngPixels(
  bytes: Uint8Array,
  maxPixels = MAX_DECODE_PIXELS
): Promise<RgbaImage> {
  const chunks = pngChunks(bytes)
  const h = pngHeader(chunks)
  if (h.interlaced) throw new Error('It’s an interlaced PNG.')
  if (h.bitDepth === 16) throw new Error('It’s a 16-bit PNG.')
  const ch = CHANNELS[h.colorType]
  if (!ch || ![1, 2, 4, 8].includes(h.bitDepth)) throw new Error('This PNG type isn’t supported.')
  if (!h.width || !h.height || h.width * h.height > maxPixels)
    throw new Error(`It’s too large (over ${maxPixels.toLocaleString('en-US')} pixels).`)
  const bitsPerPixel = ch * h.bitDepth
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8))
  const stride = Math.ceil((h.width * bitsPerPixel) / 8)
  const raw = await inflateExact(chunks, (stride + 1) * h.height)
  const plte = chunks.find((c) => c.type === 'PLTE')?.data
  const trns = chunks.find((c) => c.type === 'tRNS')?.data
  if (h.colorType === 3 && !plte) throw new Error('The PNG has no palette.')
  // A single transparent colour (gray or RGB), scaled to the bit depth.
  const key =
    trns && h.colorType === 0 && trns.length >= 2
      ? [trns.readUInt16BE(0)]
      : trns && h.colorType === 2 && trns.length >= 6
        ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)]
        : null
  const max = (1 << h.bitDepth) - 1
  const out = new Uint8Array(h.width * h.height * 4)
  let prev = new Uint8Array(stride)
  let cur = new Uint8Array(stride)
  const sample = (x: number): number => {
    if (h.bitDepth === 8) return cur[x]
    const per = 8 / h.bitDepth
    return (cur[Math.floor(x / per)] >> (8 - h.bitDepth * ((x % per) + 1))) & max
  }
  let done = 0
  for (let y = 0; y < h.height; y++) {
    unfilterLine(raw, y * (stride + 1), stride, bpp, prev, cur)
    let o = y * h.width * 4
    for (let x = 0; x < h.width; x++, o += 4) {
      if (h.colorType === 6) {
        const i = x * 4
        out[o] = cur[i]
        out[o + 1] = cur[i + 1]
        out[o + 2] = cur[i + 2]
        out[o + 3] = cur[i + 3]
      } else if (h.colorType === 2) {
        const i = x * 3
        out[o] = cur[i]
        out[o + 1] = cur[i + 1]
        out[o + 2] = cur[i + 2]
        out[o + 3] =
          key && cur[i] === key[0] && cur[i + 1] === key[1] && cur[i + 2] === key[2] ? 0 : 255
      } else if (h.colorType === 4) {
        const i = x * 2
        out[o] = out[o + 1] = out[o + 2] = cur[i]
        out[o + 3] = cur[i + 1]
      } else if (h.colorType === 0) {
        const v = sample(x)
        out[o] = out[o + 1] = out[o + 2] = Math.round((v * 255) / max)
        out[o + 3] = key && v === key[0] ? 0 : 255
      } else {
        const idx = sample(x)
        if (idx * 3 + 2 >= plte!.length) throw new Error('The PNG’s palette is too short.')
        out[o] = plte![idx * 3]
        out[o + 1] = plte![idx * 3 + 1]
        out[o + 2] = plte![idx * 3 + 2]
        out[o + 3] = trns && idx < trns.length ? trns[idx] : 255
      }
    }
    const t = prev
    prev = cur
    cur = t
    if ((done += h.width) >= SLICE_PIXELS) {
      done = 0
      await breathe()
    }
  }
  return { width: h.width, height: h.height, data: out }
}

/** The IHDR of an 8-bit RGBA PNG. */
function rgbaHeader(width: number, height: number, rgb = false): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = rgb ? 2 : 6 // RGB, or RGBA
  return ihdr
}

/** Every pixel fully opaque (alpha 255), looked at in slices. */
async function allOpaque(img: RgbaImage): Promise<boolean> {
  let done = 0
  for (let i = 3; i < img.data.length; i += 4) {
    if (img.data[i] !== 255) return false
    if (++done >= SLICE_PIXELS) {
      done = 0
      await breathe()
    }
  }
  return true
}

/** Rows with filter "none" in front of each (what IDAT compresses; small pictures, synchronously). */
function rawRows(width: number, height: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++)
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1)
  return raw
}

/**
 * An 8-bit RGBA PNG of these pixels. `before` are extra chunks put between
 * IHDR and IDAT (whole chunks, e.g. from `pngChunk`), in order.
 */
export async function writeRgbaPng(
  img: RgbaImage,
  before: Buffer[] = [],
  /** Written as RGB (no alpha channel) when every pixel is opaque: the same pixels, smaller (1.7.1). */
  o: { rgbIfOpaque?: boolean } = {}
): Promise<Buffer> {
  if (img.data.length !== img.width * img.height * 4)
    throw new Error('The pixels don’t fit the size.')
  const rgb = !!o.rgbIfOpaque && (await allOpaque(img))
  const bpp = rgb ? 3 : 4
  const row = img.width * bpp + 1
  // The rows packed in slices too (a 4096² picture is 64 MB of them).
  const raw = Buffer.allocUnsafe(row * img.height)
  let done = 0
  for (let y = 0; y < img.height; y++) {
    raw[y * row] = 0 // filter "none"
    const from = y * img.width * 4
    if (!rgb) raw.set(img.data.subarray(from, from + img.width * 4), y * row + 1)
    else
      for (let x = 0, s = from, t = y * row + 1; x < img.width; x++, s += 4, t += 3) {
        raw[t] = img.data[s]
        raw[t + 1] = img.data[s + 1]
        raw[t + 2] = img.data[s + 2]
      }
    if ((done += img.width) >= SLICE_PIXELS) {
      done = 0
      await breathe()
    }
  }
  return joinPaced([
    PNG_SIGNATURE,
    pngChunk('IHDR', rgbaHeader(img.width, img.height, rgb)),
    ...before,
    ...(await bigChunk('IDAT', await deflateParts(raw))),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

/** zlib's output kept as the pieces it comes in (zlib's own one-shot call joins them in one copy). */
function deflateParts(raw: Buffer): Promise<Buffer[]> {
  return new Promise((resolve, reject) => {
    const z = createDeflate()
    const out: Buffer[] = []
    z.on('data', (c: Buffer) => out.push(c))
    z.on('end', () => resolve(out))
    z.on('error', reject)
    z.end(raw)
  })
}

/** Copy slices of a big write (a 40 MP print's IDAT can be 150 MB): the main process breathes between. */
const COPY_SLICE = 4 * 1024 * 1024

/** The parts as one buffer, copied in slices (never one long copy). */
export async function joinPaced(parts: readonly Uint8Array[]): Promise<Buffer> {
  const out = Buffer.allocUnsafe(parts.reduce((n, p) => n + p.byteLength, 0))
  let at = 0
  let done = 0
  for (const p of parts) {
    for (let i = 0; i < p.byteLength; i += COPY_SLICE) {
      const slice = p.subarray(i, Math.min(p.byteLength, i + COPY_SLICE))
      out.set(slice, at + i)
      if ((done += slice.byteLength) >= COPY_SLICE) {
        done = 0
        await breathe()
      }
    }
    at += p.byteLength
  }
  return out
}

/** A chunk's parts (length, type, its data's pieces, CRC) for `joinPaced`: the CRC in slices. */
async function bigChunk(type: string, data: Buffer[]): Promise<Buffer[]> {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.reduce((n, d) => n + d.length, 0))
  const name = Buffer.from(type, 'ascii')
  let c = zlibCrc32(name)
  let done = 0
  for (const d of data) {
    for (let i = 0; i < d.length; i += COPY_SLICE) {
      const slice = d.subarray(i, Math.min(d.length, i + COPY_SLICE))
      c = zlibCrc32(slice, c)
      if ((done += slice.length) >= COPY_SLICE) {
        done = 0
        await breathe()
      }
    }
  }
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(c >>> 0)
  return [len, name, ...data, crc]
}

export type Pixel = (x: number, y: number) => [number, number, number, number]

/** A small RGBA PNG from a pixel function (fixtures and tests; synchronous). */
export function encodePng(width: number, height: number, pixel: Pixel): Buffer {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0, o = 0; y < height; y++)
    for (let x = 0; x < width; x++, o += 4) data.set(pixel(x, y), o)
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', rgbaHeader(width, height)),
    pngChunk('IDAT', deflateSync(rawRows(width, height, data))),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

/** Pixels per metre for a PPI (an integer, rounded: 600 → 23,622; 300 → 11,811). */
export function ppiToPerMetre(ppi: number): number {
  // ppi / 0.0254, in integers: (ppi × 10,000 + 127) div 254.
  return Math.floor((ppi * 10_000 + 127) / 254)
}

/** A pHYs chunk (whole, with length and CRC) saying this PPI, in pixels per metre. */
export function physChunk(ppi: number): Buffer {
  const d = Buffer.alloc(9)
  const ppm = ppiToPerMetre(ppi)
  d.writeUInt32BE(ppm, 0)
  d.writeUInt32BE(ppm, 4)
  d[8] = 1 // the unit is the metre
  return pngChunk('pHYs', d)
}

/** The PNG with its pHYs set to this PPI (any old one replaced; put before the first IDAT). */
export async function withPhys(bytes: Uint8Array, ppi: number): Promise<Buffer> {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts: Buffer[] = [PNG_SIGNATURE]
  let put = false
  for (const c of pngChunks(bytes)) {
    if (c.type === 'pHYs') continue
    if (c.type === 'IDAT' && !put) {
      parts.push(physChunk(ppi))
      put = true
    }
    parts.push(b.subarray(c.at, c.at + 12 + c.data.length))
  }
  if (!put) throw new Error('The PNG has no pixels.')
  return joinPaced(parts)
}

/** The PPI a PNG's pHYs says (rounded), or null without one in metres. */
export function pngPpi(bytes: Uint8Array): { x: number; y: number } | null {
  const c = pngChunks(bytes).find((x) => x.type === 'pHYs')
  if (!c || c.data.length < 9 || c.data[8] !== 1) return null
  return {
    x: Math.round(c.data.readUInt32BE(0) * 0.0254),
    y: Math.round(c.data.readUInt32BE(4) * 0.0254)
  }
}
