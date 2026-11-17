// A tiny PNG encoder (RGBA, no filters) for fixtures mode's sample images, so
// no binary files need to be committed. Uses node:zlib only.

import { deflateSync } from 'node:zlib'

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

export type Pixel = (x: number, y: number) => [number, number, number, number]

export function encodePng(width: number, height: number, pixel: Pixel): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  let o = 0
  for (let y = 0; y < height; y++) {
    raw[o++] = 0 // filter: none
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y)
      raw[o++] = r
      raw[o++] = g
      raw[o++] = b
      raw[o++] = a
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v)))

/** A soft two-color gradient with a sun-like circle: looks like an image, says "sample". */
export function sampleImage(size: number, from: [number, number, number], to: [number, number, number], seed = 0): Buffer {
  const cx = size * (0.3 + ((seed * 37) % 40) / 100)
  const cy = size * (0.35 + ((seed * 17) % 30) / 100)
  const r = size * 0.18
  return encodePng(size, size, (x, y) => {
    const t = (x + y) / (2 * size)
    let rr = from[0] + (to[0] - from[0]) * t
    let gg = from[1] + (to[1] - from[1]) * t
    let bb = from[2] + (to[2] - from[2]) * t
    const d = Math.hypot(x - cx, y - cy)
    if (d < r) {
      const k = 1 - d / r
      rr += 90 * k
      gg += 80 * k
      bb += 40 * k
    }
    const horizon = size * 0.72 + Math.sin((x / size) * Math.PI * 2 + seed) * size * 0.04
    if (y > horizon) {
      rr *= 0.55
      gg *= 0.6
      bb *= 0.7
    }
    return [clamp(rr), clamp(gg), clamp(bb), 255]
  })
}
