// Small image files for the edit tests, built in code (no binaries in the
// repo): PNGs with or without an EXIF GPS section, a JPEG header, and masks.

import { createHash } from 'node:crypto'
import { encodePng } from '../src/main/fixtures/png'
import { pngChunk } from '../src/main/edits/png'

/** A little-endian TIFF block: IFD0 with Make and (optionally) a GPS section with a latitude. */
export function tiff(o: { gps?: boolean } = {}): Buffer {
  const make = Buffer.from('PhoneCo\0', 'latin1')
  const n = o.gps ? 2 : 1
  const ifd0 = 8
  const ifdSize = 2 + n * 12 + 4
  const makeAt = ifd0 + ifdSize
  const gpsAt = makeAt + make.length
  const head = Buffer.alloc(8)
  head.write('II', 0, 'latin1')
  head.writeUInt16LE(42, 2)
  head.writeUInt32LE(ifd0, 4)
  const ifd = Buffer.alloc(ifdSize)
  ifd.writeUInt16LE(n, 0)
  ifd.writeUInt16LE(0x010f, 2)
  ifd.writeUInt16LE(2, 4)
  ifd.writeUInt32LE(make.length, 6)
  ifd.writeUInt32LE(makeAt, 10)
  if (o.gps) {
    ifd.writeUInt16LE(0x8825, 14)
    ifd.writeUInt16LE(4, 16)
    ifd.writeUInt32LE(1, 18)
    ifd.writeUInt32LE(gpsAt, 22)
  }
  let gps = Buffer.alloc(0)
  if (o.gps) {
    gps = Buffer.alloc(2 + 12 + 4 + 24)
    gps.writeUInt16LE(1, 0)
    gps.writeUInt16LE(2, 2) // GPSLatitude
    gps.writeUInt16LE(5, 4)
    gps.writeUInt32LE(3, 6)
    gps.writeUInt32LE(gpsAt + 2 + 12 + 4, 10)
    ;[51, 1, 30, 1, 1234, 100].forEach((v, i) => gps.writeUInt32LE(v, 18 + i * 4))
  }
  return Buffer.concat([head, ifd, make, gps])
}

/** A solid PNG, with an EXIF block (and GPS) when asked. */
export function photo(w: number, h: number, o: { gps?: boolean; seed?: number } = {}): Buffer {
  const s = o.seed ?? 1
  const base = encodePng(w, h, (x, y) => [(x * 7 + s * 31) & 255, (y * 5 + s) & 255, 90, 255])
  if (!o.gps) return base
  return Buffer.concat([
    base.subarray(0, 33),
    pngChunk('eXIf', tiff({ gps: true })),
    base.subarray(33)
  ])
}

/** A mask: transparent (change here) on the left part, opaque elsewhere. */
export function maskPng(w: number, h: number, share = 0.5): Buffer {
  return encodePng(w, h, (x) => [0, 0, 0, x < w * share ? 0 : 255])
}

/** A markup layer: a red line across a transparent layer. */
export function markupPng(w: number, h: number): Buffer {
  return encodePng(w, h, (_x, y) => (y === Math.floor(h / 2) ? [255, 0, 0, 255] : [0, 0, 0, 0]))
}

/** A JPEG header the app can read (40×30); not a decodable picture. */
export function jpegHeader(): Buffer {
  const seg = (marker: number, data: Buffer): Buffer => {
    const h = Buffer.alloc(4)
    h[0] = 0xff
    h[1] = marker
    h.writeUInt16BE(data.length + 2, 2)
    return Buffer.concat([h, data])
  }
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xc0, Buffer.from([8, 0, 30, 0, 40, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0])),
    seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0xd9])
  ])
}

export const sha12 = (b: Uint8Array): string =>
  createHash('sha256').update(b).digest('hex').slice(0, 12)
