// PNG reading for edits (pure JS with node:zlib: no native modules): the
// chunk list, and the alpha of every pixel, so a mask or markup layer can be
// checked before it's sent (an alpha channel, the same size as the image,
// some transparent pixels).

import { inflateSync } from 'node:zlib'

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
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

/** The largest picture this decodes (a mask is the image's size: 4K is ~8.3 MP). */
const MAX_DECODE_PIXELS = 40_000_000

/**
 * Every pixel's alpha (0–255), row by row. Non-interlaced PNGs only (what the
 * app's own editor writes); others throw with a plain reason.
 */
export function pngAlpha(bytes: Uint8Array): { width: number; height: number; alpha: Uint8Array } {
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
  const raw = inflateSync(Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data)))
  if (raw.length < (stride + 1) * h.height) throw new Error('The PNG’s pixels are cut short.')
  const trns = chunks.find((c) => c.type === 'tRNS')?.data
  const alpha = new Uint8Array(h.width * h.height)
  let prev = new Uint8Array(stride)
  let cur = new Uint8Array(stride)
  for (let y = 0; y < h.height; y++) {
    const f = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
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
  }
  return { width: h.width, height: h.height, alpha }
}

/** How much of a layer is transparent (0–1), and whether any of it is. */
export function transparentShare(alpha: Uint8Array): number {
  let n = 0
  for (const a of alpha) if (a === 0) n++
  return alpha.length ? n / alpha.length : 0
}
