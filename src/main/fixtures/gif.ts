// A tiny animated-GIF encoder for fixtures and the fake servers: real GIF89a
// files (a looping NETSCAPE2.0 block, a delay per frame), small and simple.
// Each frame uses a 4-colour palette; the LZW stream sends a clear code
// before every two pixels, so the code size never grows past 3 bits (big,
// but every decoder reads it). Not for anything but tests and samples.

export type GifPixel = (x: number, y: number, frame: number) => 0 | 1 | 2 | 3

export interface GifSpec {
  width: number
  height: number
  frames: number
  /** Per frame, in ms (stored in hundredths of a second). */
  delayMs: number
  /** 0: loop forever; n: play n + 1 times; null: no loop block (play once). */
  loop?: number | null
  /** Four RGB colours. */
  palette: [number, number, number][]
  pixel: GifPixel
}

function u16(n: number): number[] {
  return [n & 0xff, (n >> 8) & 0xff]
}

/** LZW with min code size 2, written as 3-bit codes (clear, then two pixels, …). */
function lzw(indices: number[]): number[] {
  const CLEAR = 4
  const END = 5
  const codes: number[] = []
  for (let i = 0; i < indices.length; i += 2) {
    codes.push(CLEAR, indices[i])
    if (i + 1 < indices.length) codes.push(indices[i + 1])
  }
  codes.push(END)
  const bytes: number[] = []
  let acc = 0
  let bits = 0
  for (const c of codes) {
    acc |= c << bits
    bits += 3
    while (bits >= 8) {
      bytes.push(acc & 0xff)
      acc >>= 8
      bits -= 8
    }
  }
  if (bits > 0) bytes.push(acc & 0xff)
  // Sub-blocks of at most 255 bytes.
  const out: number[] = [2]
  for (let i = 0; i < bytes.length; i += 255) {
    const chunk = bytes.slice(i, i + 255)
    out.push(chunk.length, ...chunk)
  }
  out.push(0)
  return out
}

export function encodeGif(spec: GifSpec): Buffer {
  const { width: w, height: h } = spec
  const out: number[] = []
  out.push(...Buffer.from('GIF89a', 'ascii'))
  // Screen: global colour table of 4 entries (size field 1 → 2^(1+1)).
  out.push(...u16(w), ...u16(h), 0b1000_0001, 0, 0)
  for (let i = 0; i < 4; i++) out.push(...(spec.palette[i] ?? [0, 0, 0]))
  if (spec.loop !== null) {
    out.push(0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0', 'ascii'), 3, 1)
    out.push(...u16(spec.loop ?? 0), 0)
  }
  const delay = Math.max(0, Math.round(spec.delayMs / 10))
  for (let f = 0; f < spec.frames; f++) {
    out.push(0x21, 0xf9, 4, 0b0000_0100, ...u16(delay), 0, 0)
    out.push(0x2c, ...u16(0), ...u16(0), ...u16(w), ...u16(h), 0)
    const idx: number[] = []
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) idx.push(spec.pixel(x, y, f))
    out.push(...lzw(idx))
  }
  out.push(0x3b)
  return Buffer.from(out)
}

/** A sample animation: a bar sweeping across, coloured from a seed. */
export function sampleGif(seed: string, frames = 9, delayMs = 200, size = 32): Buffer {
  let hsh = 0
  for (const c of seed) hsh = (hsh * 31 + c.charCodeAt(0)) >>> 0
  const a: [number, number, number] = [(hsh >> 16) & 0xff, (hsh >> 8) & 0xff, hsh & 0xff]
  const b: [number, number, number] = [255 - a[0], 255 - a[1], 255 - a[2]]
  return encodeGif({
    width: size,
    height: size,
    frames,
    delayMs,
    palette: [a, b, [255, 255, 255], [20, 20, 20]],
    pixel: (x, y, f) => {
      const bar = Math.floor(((f % frames) / frames) * size)
      if (Math.abs(x - bar) <= 1) return 2
      return (x + y) % 8 < 4 ? 0 : 1
    }
  })
}
