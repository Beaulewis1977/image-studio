// Facts about an animated image, read from its bytes (pure, no decoding):
// how many frames, each frame's delay, the total length and the loop. For
// GIF (Graphic Control Extensions + the NETSCAPE2.0 loop block), animated
// WebP (ANIM + ANMF chunks) and APNG (acTL + fcTL). The gallery, the viewer
// and conversions (trim on frame boundaries) use it.

export interface AnimInfo {
  frames: number
  /** Each frame's delay in ms, as players show it (see GIF below). */
  delaysMs: number[]
  durationMs: number
  /** 0: forever; n: plays n times in all; (GIF/WebP/APNG differ in the file, not here). */
  plays: number
}

const MAX_FRAMES = 100_000

/**
 * GIF: a delay of 0 or 1 hundredths is shown as 100 ms by browsers (and
 * Chromium, so the app's own player); the loop block's count is extra plays
 * (0: forever), and a GIF without one plays once.
 */
function gifInfo(u: Buffer): AnimInfo | null {
  if (u.length < 13 || u.toString('latin1', 0, 3) !== 'GIF') return null
  let o = 13
  const flags = u[10]
  if (flags & 0x80) o += 3 * (1 << ((flags & 7) + 1))
  const delays: number[] = []
  let pending: number | null = null
  let plays = 1
  const skipBlocks = (): void => {
    while (o < u.length && u[o] !== 0) o += u[o] + 1
    o += 1
  }
  while (o < u.length && delays.length < MAX_FRAMES) {
    const b = u[o]
    if (b === 0x3b) break
    if (b === 0x21) {
      const label = u[o + 1]
      if (label === 0xf9 && u[o + 2] === 4 && o + 7 < u.length) {
        pending = u.readUInt16LE(o + 4)
      } else if (
        label === 0xff &&
        u[o + 2] === 11 &&
        /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(u.toString('latin1', o + 3, o + 14)) &&
        u[o + 14] >= 3 &&
        u[o + 15] === 1 &&
        o + 17 < u.length
      ) {
        const n = u.readUInt16LE(o + 16)
        plays = n === 0 ? 0 : n + 1
      }
      o += 2
      skipBlocks()
    } else if (b === 0x2c) {
      if (o + 10 > u.length) break
      const f = u[o + 9]
      o += 10
      if (f & 0x80) o += 3 * (1 << ((f & 7) + 1))
      o += 1 // LZW minimum code size
      skipBlocks()
      const cs = pending ?? 0
      delays.push(cs <= 1 ? 100 : cs * 10)
      pending = null
    } else break
  }
  if (!delays.length) return null
  return done(delays, plays)
}

function webpInfo(u: Buffer): AnimInfo | null {
  if (
    u.length < 16 ||
    u.toString('latin1', 0, 4) !== 'RIFF' ||
    u.toString('latin1', 8, 12) !== 'WEBP'
  )
    return null
  const delays: number[] = []
  let plays = 0
  let animated = false
  let o = 12
  while (o + 8 <= u.length && delays.length < MAX_FRAMES) {
    const fourcc = u.toString('latin1', o, o + 4)
    const size = u.readUInt32LE(o + 4)
    if (o + 8 + size > u.length) break
    const d = o + 8
    if (fourcc === 'ANIM' && size >= 6) {
      animated = true
      plays = u.readUInt16LE(d + 4)
    } else if (fourcc === 'ANMF' && size >= 16) {
      delays.push(u.readUIntLE(d + 12, 3))
    }
    o += 8 + size + (size & 1)
  }
  if (!animated || !delays.length) return null
  return done(delays, plays)
}

function apngInfo(u: Buffer): AnimInfo | null {
  if (u.length < 8 || u.readUInt32BE(0) !== 0x89504e47) return null
  const delays: number[] = []
  let plays = 0
  let animated = false
  let o = 8
  while (o + 8 <= u.length && delays.length < MAX_FRAMES) {
    const len = u.readUInt32BE(o)
    const type = u.toString('latin1', o + 4, o + 8)
    const d = o + 8
    if (d + len > u.length) break
    if (type === 'acTL' && len >= 8) {
      animated = true
      plays = u.readUInt32BE(d + 4)
    } else if (type === 'fcTL' && len >= 26) {
      const num = u.readUInt16BE(d + 20)
      const den = u.readUInt16BE(d + 22) || 100
      delays.push(Math.round((num * 1000) / den))
    } else if (type === 'IEND') break
    o = d + len + 4
  }
  if (!animated || !delays.length) return null
  return done(delays, plays)
}

function done(delaysMs: number[], plays: number): AnimInfo {
  return {
    frames: delaysMs.length,
    delaysMs,
    durationMs: delaysMs.reduce((s, d) => s + d, 0),
    plays
  }
}

/** The animation in these bytes, or null when it's a still image (one frame) or not one of these. */
export function animInfo(bytes: Uint8Array): AnimInfo | null {
  const u = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    const info = gifInfo(u) ?? webpInfo(u) ?? apngInfo(u)
    return info && info.frames > 1 ? info : null
  } catch {
    return null
  }
}

/** The asset fields for an animation in these bytes ({} for a still image). */
export function animFields(bytes: Uint8Array): {
  animated?: true
  frames?: number
  durationMs?: number
  plays?: number
} {
  const a = animInfo(bytes)
  return a ? { animated: true, frames: a.frames, durationMs: a.durationMs, plays: a.plays } : {}
}
