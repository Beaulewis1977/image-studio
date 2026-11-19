// What an image file is and what it carries (pure JS: no native modules).
// The type comes from the file's own bytes (never its name), then the size,
// EXIF orientation, frames (animated GIF/WebP), alpha, and its metadata:
// EXIF (camera, date, GPS), XMP, IPTC, ICC profile, PNG text and comments.
// "Location" means GPS data, or place names (IPTC / XMP city, country…).

import type { ImageFacts, MetadataFact } from '@shared/edits'
import { imageSize } from '../chat/image-store'
import { isPng, pngChunks, pngHasAlpha, pngHeader } from './png'
import { inflateSync } from 'node:zlib'

/** The file's real type, from its first bytes ('' when unknown). */
export function sniffType(b: Uint8Array): string {
  const u = Buffer.from(b.buffer, b.byteOffset, b.byteLength)
  if (isPng(u)) return 'image/png'
  if (u.length > 3 && u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) return 'image/jpeg'
  if (
    u.length > 12 &&
    u.toString('latin1', 0, 4) === 'RIFF' &&
    u.toString('latin1', 8, 12) === 'WEBP'
  )
    return 'image/webp'
  if (u.length > 6 && /^GIF8[79]a$/.test(u.toString('latin1', 0, 6))) return 'image/gif'
  if (u.length > 12 && u.toString('latin1', 4, 8) === 'ftyp') {
    const brands = u.toString('latin1', 8, Math.min(u.length, 64))
    if (/avif|avis/.test(brands)) return 'image/avif'
    if (/heic|heix|hevc|hevx|heim|heis|hevm|hevs/.test(brands)) return 'image/heic'
    if (/mif1|msf1/.test(brands)) return 'image/heif'
  }
  if (u.length > 2 && u.toString('latin1', 0, 2) === 'BM') return 'image/bmp'
  if (
    u.length > 4 &&
    (u.toString('latin1', 0, 4) === 'II*\0' || u.toString('latin1', 0, 4) === 'MM\0*')
  )
    return 'image/tiff'
  return ''
}

// ─── EXIF (TIFF structure) ──────────────────────────────────────────────

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }

export interface TiffEntry {
  tag: number
  type: number
  count: number
  /** Where the entry is (from the TIFF start). */
  at: number
  /** Where its value is (inline in the entry, or out of line). */
  valueAt: number
  size: number
}

export class Tiff {
  readonly le: boolean
  constructor(readonly b: Buffer) {
    const order = b.toString('latin1', 0, 2)
    if (order !== 'II' && order !== 'MM') throw new Error('not TIFF')
    this.le = order === 'II'
  }
  u16(o: number): number {
    if (o + 2 > this.b.length) throw new Error('short')
    return this.le ? this.b.readUInt16LE(o) : this.b.readUInt16BE(o)
  }
  u32(o: number): number {
    if (o + 4 > this.b.length) throw new Error('short')
    return this.le ? this.b.readUInt32LE(o) : this.b.readUInt32BE(o)
  }
  writeU16(o: number, v: number): void {
    if (this.le) this.b.writeUInt16LE(v, o)
    else this.b.writeUInt16BE(v, o)
  }
  writeU32(o: number, v: number): void {
    if (this.le) this.b.writeUInt32LE(v, o)
    else this.b.writeUInt32BE(v, o)
  }
  firstIfd(): number {
    return this.u32(4)
  }
  entries(ifd: number): TiffEntry[] {
    const n = this.u16(ifd)
    if (n > 1000) throw new Error('bad IFD')
    const out: TiffEntry[] = []
    for (let i = 0; i < n; i++) {
      const at = ifd + 2 + i * 12
      const type = this.u16(at + 2)
      const count = this.u32(at + 4)
      const size = (TYPE_SIZE[type] ?? 1) * count
      const valueAt = size <= 4 ? at + 8 : this.u32(at + 8)
      out.push({ tag: this.u16(at), type, count, at, valueAt, size })
    }
    return out
  }
  ascii(e: TiffEntry): string {
    if (e.type !== 2 || e.valueAt + e.size > this.b.length) return ''
    return this.b
      .toString('latin1', e.valueAt, e.valueAt + e.size)
      .replace(/\0+$/, '')
      .trim()
  }
  short(e: TiffEntry): number | undefined {
    return e.type === 3 ? this.u16(e.valueAt) : e.type === 4 ? this.u32(e.valueAt) : undefined
  }
}

export const GPS_IFD_TAG = 0x8825
const EXIF_IFD_TAG = 0x8769

export interface ExifInfo {
  facts: MetadataFact[]
  orientation?: number
  gps: boolean
}

/** What an EXIF block (a TIFF structure) says. */
export function readExif(tiff: Buffer): ExifInfo {
  const facts: MetadataFact[] = []
  let orientation: number | undefined
  let gps = false
  try {
    const t = new Tiff(tiff)
    const ifd0 = t.entries(t.firstIfd())
    const get = (tag: number): TiffEntry | undefined => ifd0.find((e) => e.tag === tag)
    const make = get(0x010f)
    const model = get(0x0110)
    const camera = [make && t.ascii(make), model && t.ascii(model)].filter(Boolean).join(' ')
    if (camera) facts.push({ kind: 'EXIF', label: `Camera: ${camera}` })
    const sw = get(0x0131)
    if (sw && t.ascii(sw)) facts.push({ kind: 'EXIF', label: `Software: ${t.ascii(sw)}` })
    const o = get(0x0112)
    if (o) orientation = t.short(o)
    let date = get(0x0132) && t.ascii(get(0x0132)!)
    const exifIfd = get(EXIF_IFD_TAG)
    if (exifIfd) {
      try {
        const sub = t.entries(t.u32(exifIfd.valueAt))
        const orig = sub.find((e) => e.tag === 0x9003)
        if (orig && t.ascii(orig)) date = t.ascii(orig)
      } catch {
        // a broken sub-IFD: skip it
      }
    }
    if (date) facts.push({ kind: 'EXIF', label: `Taken: ${date}` })
    const g = get(GPS_IFD_TAG)
    if (g) {
      try {
        gps = t.entries(t.u32(g.valueAt)).length > 0
      } catch {
        gps = true
      }
      if (gps) facts.push({ kind: 'EXIF', label: 'Location (GPS)', location: true })
    }
    if (!facts.length) facts.push({ kind: 'EXIF', label: 'EXIF data' })
  } catch {
    facts.push({ kind: 'EXIF', label: 'EXIF data (unreadable)' })
  }
  return { facts, ...(orientation ? { orientation } : {}), gps }
}

// ─── XMP and IPTC ───────────────────────────────────────────────────────

// Location properties by namespace URI: the prefix is whatever the packet
// binds to that URI (https://www.w3.org/TR/xml-names/), so it's looked up,
// never assumed. GPS names are matched under any prefix too, to err on the
// side of finding them.
const LOCATION_NS: Record<string, string[]> = {
  'http://ns.adobe.com/exif/1.0/': ['GPSLatitude', 'GPSLongitude', 'GPSAltitude'],
  'http://cipa.jp/exif/1.0/': ['GPSLatitude', 'GPSLongitude', 'GPSAltitude'],
  'http://ns.adobe.com/photoshop/1.0/': ['City', 'State', 'Country'],
  'http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/': ['Location', 'CountryCode', 'CountryName', 'City'],
  'http://iptc.org/std/Iptc4xmpExt/2008-02-29/': [
    'LocationShown',
    'LocationCreated',
    'City',
    'CountryName',
    'Sublocation',
    'ProvinceState'
  ]
}
const CONVENTIONAL =
  /(photoshop:(City|State|Country)|Iptc4xmpCore:(Location|CountryCode)|Iptc4xmpExt:Location(Shown|Created))/
const GPS_ANY = /GPS(Latitude|Longitude|Altitude|DestLatitude|DestLongitude)/

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

/** Where an XMP packet says the picture was taken: 'gps', 'place', or null. */
export function xmpLocation(text: string): 'gps' | 'place' | null {
  if (GPS_ANY.test(text)) return 'gps'
  // The usual prefixes count too, declared or not (a false alarm only costs a copy).
  if (CONVENTIONAL.test(text)) return 'place'
  for (const [uri, props] of Object.entries(LOCATION_NS)) {
    if (!text.includes(uri)) continue
    const names = props.join('|')
    const u = escapeRe(uri)
    // Prefixes bound to this namespace: xmlns:p="uri".
    const bound = new RegExp(`xmlns:([A-Za-z_][\\w.-]*)\\s*=\\s*["']${u}["']`, 'g')
    for (const m of text.matchAll(bound))
      if (new RegExp(`[<\\s]${escapeRe(m[1])}:(${names})[\\s=>/]`).test(text)) return 'place'
    // The default namespace: xmlns="uri" with an unprefixed element.
    if (
      new RegExp(`xmlns\\s*=\\s*["']${u}["']`).test(text) &&
      new RegExp(`<(${names})[\\s>/]`).test(text)
    )
      return 'place'
  }
  return null
}

export function readXmp(text: string): MetadataFact[] {
  const out: MetadataFact[] = [{ kind: 'XMP', label: 'XMP data' }]
  const loc = xmpLocation(text)
  if (loc === 'gps') out.push({ kind: 'XMP', label: 'Location (GPS)', location: true })
  else if (loc === 'place') out.push({ kind: 'XMP', label: 'Place names', location: true })
  return out
}

export function xmpHasLocation(text: string): boolean {
  return xmpLocation(text) !== null
}

/** IPTC datasets 2:90 city, 2:92 sublocation, 2:95 province/state, 2:100/101 country. */
const IPTC_PLACE = new Set([90, 92, 95, 100, 101])

/** Does a Photoshop (APP13) block hold IPTC place names? */
export function iptcHasPlace(b: Buffer): boolean {
  for (let i = 0; i + 5 < b.length; i++)
    if (b[i] === 0x1c && b[i + 1] === 2 && IPTC_PLACE.has(b[i + 2])) return true
  return false
}

// ─── Format walkers ─────────────────────────────────────────────────────

export interface JpegSegment {
  marker: number
  /** Offset of the 0xFF marker byte. */
  at: number
  /** The whole segment's length (marker + length field + data). */
  total: number
  data: Buffer
}

const EXIF_HEADER = 'Exif\0\0'
const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0'

/** The JPEG's segments before the image data (where metadata lives). */
export function jpegSegments(u: Buffer): JpegSegment[] {
  const out: JpegSegment[] = []
  let i = 2
  while (i + 4 <= u.length) {
    if (u[i] !== 0xff) break
    const marker = u[i + 1]
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2
      continue
    }
    if (marker === 0xda || marker === 0xd9) break
    const len = u.readUInt16BE(i + 2)
    if (len < 2 || i + 2 + len > u.length) break
    out.push({ marker, at: i, total: 2 + len, data: u.subarray(i + 4, i + 2 + len) })
    i += 2 + len
  }
  return out
}

export const isExifSegment = (s: JpegSegment): boolean =>
  s.marker === 0xe1 && s.data.toString('latin1', 0, 6) === EXIF_HEADER
export const isXmpSegment = (s: JpegSegment): boolean =>
  s.marker === 0xe1 && s.data.toString('latin1', 0, XMP_HEADER.length) === XMP_HEADER

// Extended XMP (Adobe XMP Specification Part 3, "Extended XMP in JPEG"): XMP
// too big for one segment continues in APP1 segments with this signature,
// then a 32-character GUID, the full length (4 bytes), this part's offset
// (4 bytes) and the part. The parts with the same GUID make one XMP text.
export const XMP_EXT_HEADER = 'http://ns.adobe.com/xmp/extension/\0'
const XMP_EXT_PART = XMP_EXT_HEADER.length + 32 + 8

export const isExtendedXmpSegment = (s: JpegSegment): boolean =>
  s.marker === 0xe1 && s.data.toString('latin1', 0, XMP_EXT_HEADER.length) === XMP_EXT_HEADER

export interface ExtendedXmp {
  guid: string
  /** The whole text, when every part is there and fits; null: it can't be checked. */
  text: string | null
}

/** The Extended XMP texts in these segments, put back together from their parts. */
export function extendedXmp(segments: JpegSegment[]): ExtendedXmp[] {
  const by = new Map<
    string,
    { full: number; parts: { off: number; data: Buffer }[]; bad: boolean }
  >()
  for (const s of segments) {
    if (!isExtendedXmpSegment(s)) continue
    const at = XMP_EXT_HEADER.length
    if (s.data.length < XMP_EXT_PART) {
      by.set(`bad-${s.at}`, { full: 0, parts: [], bad: true })
      continue
    }
    const guid = s.data.toString('latin1', at, at + 32)
    const full = s.data.readUInt32BE(at + 32)
    const off = s.data.readUInt32BE(at + 36)
    const g = by.get(guid) ?? { full, parts: [], bad: false }
    if (g.full !== full) g.bad = true
    g.parts.push({ off, data: s.data.subarray(XMP_EXT_PART) })
    by.set(guid, g)
  }
  const out: ExtendedXmp[] = []
  for (const [guid, g] of by) {
    // At most 64 MB (a JPEG holds far less): bigger is treated as unreadable.
    if (g.bad || g.full <= 0 || g.full > 64 * 1024 * 1024) {
      out.push({ guid, text: null })
      continue
    }
    const buf = Buffer.alloc(g.full)
    const seen = new Uint8Array(g.full)
    let ok = true
    for (const p of g.parts) {
      if (p.off + p.data.length > g.full) {
        ok = false
        break
      }
      p.data.copy(buf, p.off)
      seen.fill(1, p.off, p.off + p.data.length)
    }
    out.push({ guid, text: ok && seen.every((x) => x === 1) ? buf.toString('utf8') : null })
  }
  return out
}

/** Facts about Extended XMP (one that can't be checked counts as holding location). */
export function readExtendedXmp(segments: JpegSegment[]): MetadataFact[] {
  const out: MetadataFact[] = []
  for (const x of extendedXmp(segments)) {
    if (x.text === null) {
      out.push({ kind: 'XMP', label: 'Extended XMP that couldn’t be checked', location: true })
      continue
    }
    const loc = xmpLocation(x.text)
    out.push({ kind: 'XMP', label: 'Extended XMP data' })
    if (loc === 'gps')
      out.push({ kind: 'XMP', label: 'Location (GPS, extended XMP)', location: true })
    else if (loc === 'place')
      out.push({ kind: 'XMP', label: 'Place names (extended XMP)', location: true })
  }
  return out
}

export interface WebpChunk {
  fourcc: string
  /** Offset of the chunk header. */
  at: number
  /** Header + data + padding. */
  total: number
  data: Buffer
}

export function webpChunks(u: Buffer): WebpChunk[] {
  const out: WebpChunk[] = []
  let o = 12
  while (o + 8 <= u.length) {
    const fourcc = u.toString('latin1', o, o + 4)
    const size = u.readUInt32LE(o + 4)
    if (o + 8 + size > u.length) break
    const total = 8 + size + (size & 1)
    out.push({ fourcc, at: o, total, data: u.subarray(o + 8, o + 8 + size) })
    o += total
  }
  return out
}

/** How many frames a GIF has (stops counting at 2). */
export function gifFrames(u: Buffer): number {
  try {
    let o = 13
    const flags = u[10]
    if (flags & 0x80) o += 3 * (1 << ((flags & 7) + 1))
    let frames = 0
    while (o < u.length) {
      const b = u[o]
      if (b === 0x3b) break
      if (b === 0x21) {
        o += 2
        while (o < u.length && u[o] !== 0) o += u[o] + 1
        o += 1
      } else if (b === 0x2c) {
        frames++
        if (frames > 1) return frames
        const f = u[o + 9]
        o += 10
        if (f & 0x80) o += 3 * (1 << ((f & 7) + 1))
        o += 1
        while (o < u.length && u[o] !== 0) o += u[o] + 1
        o += 1
      } else break
    }
    return frames
  } catch {
    return 1
  }
}

function pngText(data: Buffer, type: string): { keyword: string; text: string } {
  const z = data.indexOf(0)
  const keyword = data.toString('latin1', 0, z < 0 ? data.length : z)
  try {
    if (type === 'tEXt') return { keyword, text: data.toString('latin1', z + 1) }
    if (type === 'zTXt')
      return { keyword, text: inflateSync(data.subarray(z + 2)).toString('latin1') }
    // iTXt: keyword\0 flag method lang\0 translated\0 text
    const compressed = data[z + 1] === 1
    let o = z + 3
    o = data.indexOf(0, o) + 1
    o = data.indexOf(0, o) + 1
    const body = data.subarray(o)
    return { keyword, text: (compressed ? inflateSync(body) : body).toString('utf8') }
  } catch {
    return { keyword, text: '' }
  }
}

const SWAPS = new Set([5, 6, 7, 8])

/** Everything the app checks about an image file before it's attached. */
export function inspectImage(bytes: Uint8Array): ImageFacts {
  const u = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const mime = sniffType(u)
  const size = imageSize(u)
  const metadata: MetadataFact[] = []
  let orientation: number | undefined
  let animated = false
  let hasAlpha: boolean | undefined
  if (mime === 'image/jpeg') {
    hasAlpha = false
    const segments = jpegSegments(u)
    metadata.push(...readExtendedXmp(segments))
    for (const s of segments) {
      if (isExifSegment(s)) {
        const e = readExif(s.data.subarray(6))
        metadata.push(...e.facts)
        orientation = e.orientation ?? orientation
      } else if (isXmpSegment(s)) metadata.push(...readXmp(s.data.toString('utf8')))
      else if (s.marker === 0xe2 && s.data.toString('latin1', 0, 11) === 'ICC_PROFILE') {
        if (!metadata.some((m) => m.kind === 'ICC profile'))
          metadata.push({ kind: 'ICC profile', label: 'Colour profile' })
      } else if (s.marker === 0xed) {
        metadata.push({ kind: 'IPTC', label: 'IPTC data' })
        if (iptcHasPlace(s.data))
          metadata.push({ kind: 'IPTC', label: 'Place names', location: true })
      } else if (s.marker === 0xfe) metadata.push({ kind: 'Comment', label: 'A comment' })
    }
  } else if (mime === 'image/png') {
    const chunks = pngChunks(u)
    pngHeader(chunks)
    hasAlpha = pngHasAlpha(chunks)
    animated = chunks.some((c) => c.type === 'acTL')
    for (const c of chunks) {
      if (c.type === 'eXIf') {
        const e = readExif(c.data)
        metadata.push(...e.facts)
        orientation = e.orientation ?? orientation
      } else if (c.type === 'iCCP') metadata.push({ kind: 'ICC profile', label: 'Colour profile' })
      else if (c.type === 'tEXt' || c.type === 'zTXt' || c.type === 'iTXt') {
        const t = pngText(c.data, c.type)
        if (t.keyword === 'XML:com.adobe.xmp') metadata.push(...readXmp(t.text))
        else metadata.push({ kind: 'PNG text', label: t.keyword || 'Text' })
      } else if (c.type === 'tIME') metadata.push({ kind: 'PNG text', label: 'Last changed time' })
    }
  } else if (mime === 'image/webp') {
    for (const c of webpChunks(u)) {
      if (c.fourcc === 'VP8X') {
        hasAlpha = !!(c.data[0] & 0x10)
        animated = !!(c.data[0] & 0x02)
      } else if (c.fourcc === 'VP8L') hasAlpha = hasAlpha ?? !!(c.data[4] & 0x10)
      else if (c.fourcc === 'EXIF') {
        const raw = c.data.toString('latin1', 0, 6) === EXIF_HEADER ? c.data.subarray(6) : c.data
        const e = readExif(raw)
        metadata.push(...e.facts)
        orientation = e.orientation ?? orientation
      } else if (c.fourcc === 'XMP ') metadata.push(...readXmp(c.data.toString('utf8')))
      else if (c.fourcc === 'ICCP') metadata.push({ kind: 'ICC profile', label: 'Colour profile' })
      else if (c.fourcc === 'ANIM') animated = true
    }
  } else if (mime === 'image/gif') {
    animated = gifFrames(u) > 1
    hasAlpha = true
  }
  const width = size?.width ?? 0
  const height = size?.height ?? 0
  const o = orientation && orientation >= 1 && orientation <= 8 ? orientation : undefined
  return {
    mime,
    width,
    height,
    bytes: u.byteLength,
    ...(o && o !== 1 ? { orientation: o } : {}),
    shownWidth: o && SWAPS.has(o) ? height : width,
    shownHeight: o && SWAPS.has(o) ? width : height,
    ...(animated ? { animated: true } : {}),
    ...(hasAlpha !== undefined ? { hasAlpha } : {}),
    metadata,
    location: metadata.some((m) => m.location)
  }
}
