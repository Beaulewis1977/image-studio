// A copy of an image without its location data (Settings → Edits &
// references → "Remove location before sending", on by default). The input
// is your file's bytes as read; this returns NEW bytes (the app saves them as
// a separate copy): your original is never changed.
//
// What's removed, and nothing else:
//  - EXIF GPS: the GPS section's entries and values are zeroed and its link
//    from the main EXIF section is taken out (everything else stays: camera,
//    date, orientation…). The block keeps its size, so nothing moves.
//  - XMP that holds GPS or place names: the whole XMP block (it can't be
//    edited safely without an XML library). Said so in `removed`.
//  - IPTC (JPEG APP13) with place names: the whole block, said so.
//  - JPEG Extended XMP (XMP continued over several segments) that holds GPS
//    or place names, or can't be checked (parts missing): all its segments.
// The pixels are untouched (no re-encoding).

import {
  GPS_IFD_TAG,
  iptcHasPlace,
  extendedXmp,
  XMP_EXT_HEADER,
  isExifSegment,
  isExtendedXmpSegment,
  isXmpSegment,
  jpegSegments,
  sniffType,
  Tiff,
  webpChunks,
  xmpHasLocation
} from './inspect'
import { rebuildPng } from './png'
import { inflateSync } from 'node:zlib'

/** Zero the GPS section of an EXIF block (a TIFF structure), in place. Returns whether it had one. */
export function zeroGps(tiff: Buffer): boolean {
  let t: Tiff
  try {
    t = new Tiff(tiff)
  } catch {
    return false
  }
  const ifd0 = t.firstIfd()
  const entries = t.entries(ifd0)
  const idx = entries.findIndex((e) => e.tag === GPS_IFD_TAG)
  if (idx < 0) return false
  const gpsAt = t.u32(entries[idx].valueAt)
  // The GPS section: its values (out of line ones too), its entries, its count and next link.
  try {
    const gps = t.entries(gpsAt)
    for (const e of gps)
      if (e.size > 4 && e.valueAt + e.size <= tiff.length)
        tiff.fill(0, e.valueAt, e.valueAt + e.size)
    const end = Math.min(tiff.length, gpsAt + 2 + gps.length * 12 + 4)
    tiff.fill(0, gpsAt, end)
  } catch {
    // An unreadable GPS section: its link is still taken out below.
  }
  // Take the GPS entry out of the main section: later entries move up one,
  // then the next-section link, and the freed 12 bytes are zeroed.
  const n = entries.length
  const after = ifd0 + 2 + n * 12
  const nextLink = t.u32(after)
  for (let i = idx; i < n - 1; i++)
    tiff.copy(tiff, ifd0 + 2 + i * 12, ifd0 + 2 + (i + 1) * 12, ifd0 + 2 + (i + 2) * 12)
  t.writeU16(ifd0, n - 1)
  t.writeU32(ifd0 + 2 + (n - 1) * 12, nextLink)
  tiff.fill(0, ifd0 + 2 + (n - 1) * 12 + 4, after + 4)
  return true
}

export interface LocationRemoved {
  bytes: Buffer
  /** What was taken out, in words (empty: there was nothing to remove). */
  removed: string[]
}

function jpeg(src: Buffer): LocationRemoved {
  const out = Buffer.from(src)
  const removed: string[] = []
  const drop: [number, number][] = []
  const segments = jpegSegments(out)
  // Extended XMP is checked as a whole (its parts together), then dropped part by part.
  const badExt = new Set(
    extendedXmp(segments)
      .filter((x) => x.text === null || xmpHasLocation(x.text))
      .map((x) => x.guid)
  )
  const xl = XMP_EXT_HEADER.length
  let extDropped = false
  for (const s of segments) {
    if (isExtendedXmpSegment(s)) {
      const guid = s.data.length >= xl + 32 ? s.data.toString('latin1', xl, xl + 32) : `bad-${s.at}`
      if (badExt.has(guid)) {
        drop.push([s.at, s.total])
        extDropped = true
      }
    } else if (isExifSegment(s)) {
      // The segment's TIFF block, in the copy.
      const tiff = out.subarray(s.at + 4 + 6, s.at + s.total)
      if (zeroGps(tiff)) removed.push('GPS location (EXIF)')
    } else if (isXmpSegment(s) && xmpHasLocation(s.data.toString('utf8'))) {
      drop.push([s.at, s.total])
      removed.push('XMP data (it held location)')
    } else if (s.marker === 0xed && iptcHasPlace(s.data)) {
      drop.push([s.at, s.total])
      removed.push('IPTC data (it held place names)')
    }
  }
  if (extDropped) removed.push('Extended XMP data (it held location, or couldn’t be checked)')
  if (!drop.length) return { bytes: out, removed }
  const parts: Buffer[] = []
  let o = 0
  for (const [at, total] of drop) {
    parts.push(out.subarray(o, at))
    o = at + total
  }
  parts.push(out.subarray(o))
  return { bytes: Buffer.concat(parts), removed }
}

function pngXmp(data: Buffer, type: string): string | null {
  const z = data.indexOf(0)
  if (data.toString('latin1', 0, z) !== 'XML:com.adobe.xmp') return null
  try {
    if (type === 'iTXt') {
      const compressed = data[z + 1] === 1
      let o = data.indexOf(0, z + 3) + 1
      o = data.indexOf(0, o) + 1
      return (compressed ? inflateSync(data.subarray(o)) : data.subarray(o)).toString('utf8')
    }
    if (type === 'tEXt') return data.toString('latin1', z + 1)
    if (type === 'zTXt') return inflateSync(data.subarray(z + 2)).toString('latin1')
  } catch {
    return ''
  }
  return null
}

function png(src: Buffer): LocationRemoved {
  const removed: string[] = []
  const bytes = rebuildPng(src, (c) => {
    if (c.type === 'eXIf') {
      const copy = Buffer.from(c.data)
      if (zeroGps(copy)) {
        removed.push('GPS location (EXIF)')
        return copy
      }
      return undefined
    }
    if (c.type === 'iTXt' || c.type === 'tEXt' || c.type === 'zTXt') {
      const xmp = pngXmp(c.data, c.type)
      if (xmp !== null && xmpHasLocation(xmp)) {
        removed.push('XMP data (it held location)')
        return null
      }
    }
    return undefined
  })
  return { bytes, removed }
}

function webp(src: Buffer): LocationRemoved {
  const removed: string[] = []
  const parts: Buffer[] = [src.subarray(0, 12)]
  let droppedXmp = false
  for (const c of webpChunks(src)) {
    const whole = Buffer.from(src.subarray(c.at, c.at + c.total))
    if (c.fourcc === 'EXIF') {
      const hasHeader = c.data.toString('latin1', 0, 6) === 'Exif\0\0'
      const tiff = whole.subarray(8 + (hasHeader ? 6 : 0), 8 + c.data.length)
      if (zeroGps(tiff)) removed.push('GPS location (EXIF)')
      parts.push(whole)
    } else if (c.fourcc === 'XMP ' && xmpHasLocation(c.data.toString('utf8'))) {
      removed.push('XMP data (it held location)')
      droppedXmp = true
    } else parts.push(whole)
  }
  const out = Buffer.concat(parts)
  out.writeUInt32LE(out.length - 8, 4)
  if (droppedXmp) {
    // Clear the "has XMP" flag in the extended header.
    const x = webpChunks(out).find((c) => c.fourcc === 'VP8X')
    if (x) out[x.at + 8] &= ~0x04
  }
  return { bytes: out, removed }
}

/** A copy of the image without location data (the same bytes when there was none). */
export function removeLocation(bytes: Uint8Array): LocationRemoved {
  const src = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const type = sniffType(src)
  if (type === 'image/jpeg') return jpeg(src)
  if (type === 'image/png') return png(src)
  if (type === 'image/webp') return webp(src)
  return { bytes: Buffer.from(src), removed: [] }
}
