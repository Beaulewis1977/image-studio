// Phase 14c: every pixel of a PNG as RGBA, the writer (moved from fixtures),
// and the pHYs chunk (PPI as pixels per metre).

import { describe, expect, it, vi } from 'vitest'
import { deflateSync } from 'node:zlib'
import { randomFillSync } from 'node:crypto'
import {
  PNG_SIGNATURE,
  encodePng,
  physChunk,
  pngAlpha,
  pngChunk,
  pngChunks,
  pngPixels,
  pngPpi,
  ppiToPerMetre,
  withPhys,
  writeRgbaPng
} from '../src/main/edits/png'
import { encodePng as fixturesEncode } from '../src/main/fixtures/png'
import { longestBlock } from './event-loop'

/** A PNG of any type from raw scanlines (each already with its filter byte). */
function rawPng(
  w: number,
  h: number,
  bitDepth: number,
  colorType: number,
  rows: number[][],
  extra: Buffer[] = [],
  interlace = 0
): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = bitDepth
  ihdr[9] = colorType
  ihdr[12] = interlace
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    ...extra,
    pngChunk('IDAT', deflateSync(Buffer.from(rows.flat()))),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

describe('pngPixels', () => {
  it('reads RGBA exactly, including the colour of transparent pixels', async () => {
    const png = encodePng(3, 2, (x, y) => [x * 50, y * 60, 7, x === 1 ? 0 : 128 + y])
    const img = await pngPixels(png)
    expect(img.width).toBe(3)
    expect(img.height).toBe(2)
    expect([...img.data.subarray(4, 8)]).toEqual([50, 0, 7, 0])
    expect([...img.data.subarray(20, 24)]).toEqual([100, 60, 7, 129])
  })

  it('undoes every filter type', async () => {
    // 2×1 RGB rows: Sub, then Up, Average and Paeth on later rows.
    const rows = [
      [1, 10, 20, 30, 5, 5, 5], // sub: second pixel = first + 5
      [2, 1, 1, 1, 1, 1, 1], // up: +1 on the row above
      [3, 0, 0, 0, 0, 0, 0], // average of left and up
      [4, 0, 0, 0, 0, 0, 0] // paeth
    ]
    const img = await pngPixels(rawPng(2, 4, 8, 2, rows))
    expect([...img.data.subarray(0, 8)]).toEqual([10, 20, 30, 255, 15, 25, 35, 255])
    expect([...img.data.subarray(8, 16)]).toEqual([11, 21, 31, 255, 16, 26, 36, 255])
    expect([...img.data.subarray(16, 24)]).toEqual([5, 10, 15, 255, 10, 18, 25, 255])
    expect(img.data[24]).toBe(5) // Paeth: left 0, up 5, corner 0 → up
  })

  it('reads palette with tRNS, low-bit gray, gray+alpha and RGB with a transparent colour', async () => {
    const plte = pngChunk('PLTE', Buffer.from([255, 0, 0, 0, 255, 0]))
    const trns = pngChunk('tRNS', Buffer.from([0]))
    const pal = await pngPixels(rawPng(2, 1, 8, 3, [[0, 0, 1]], [plte, trns]))
    expect([...pal.data]).toEqual([255, 0, 0, 0, 0, 255, 0, 255])
    // 1-bit gray: 0b10 → white, black.
    const gray = await pngPixels(rawPng(2, 1, 1, 0, [[0, 0b10000000]]))
    expect([...gray.data]).toEqual([255, 255, 255, 255, 0, 0, 0, 255])
    const ga = await pngPixels(rawPng(1, 1, 8, 4, [[0, 90, 33]]))
    expect([...ga.data]).toEqual([90, 90, 90, 33])
    const key = pngChunk('tRNS', Buffer.from([0, 1, 0, 2, 0, 3]))
    const rgb = await pngPixels(rawPng(2, 1, 8, 2, [[0, 1, 2, 3, 1, 2, 4]], [key]))
    expect([rgb.data[3], rgb.data[7]]).toEqual([0, 255])
  })

  it('refuses 16-bit, interlaced and too large pictures with a reason', async () => {
    await expect(pngPixels(rawPng(1, 1, 16, 2, [[0, 0, 0, 0, 0, 0, 0]]))).rejects.toThrow('16-bit')
    await expect(pngPixels(rawPng(1, 1, 8, 2, [[0, 0, 0, 0]], [], 1))).rejects.toThrow('interlaced')
    await expect(
      pngPixels(
        encodePng(4, 4, () => [0, 0, 0, 255]),
        15
      )
    ).rejects.toThrow('too large')
  })

  it('never inflates more than the size says (a stream with extra data is refused)', async () => {
    // 1 × 1 RGBA is 5 bytes a row; this holds a second row.
    const extra = rawPng(1, 1, 8, 6, [
      [0, 1, 2, 3, 4],
      [0, 9, 9, 9, 9]
    ])
    await expect(pngPixels(extra)).rejects.toThrow('more pixel data than its size says')
    // A small file that would inflate to 64 MB stops at the size it says (5 bytes).
    const bomb = Buffer.concat([
      PNG_SIGNATURE,
      pngChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
      pngChunk('IDAT', deflateSync(Buffer.alloc(64 * 1024 * 1024))),
      pngChunk('IEND', Buffer.alloc(0))
    ])
    await expect(pngPixels(bomb)).rejects.toThrow('more pixel data')
  })

  it('a 4096² picture never blocks the main process (alpha and RGBA decoders)', async () => {
    const w = 4096
    // Noise, so the stream doesn't inflate in no time (a synchronous decode took ~190 ms here).
    const data = new Uint8Array(w * w * 4)
    for (let i = 0; i < data.length; i++) data[i] = (i * 2654435761) >>> 24
    const png = await writeRgbaPng({ width: w, height: w, data })
    for (const decode of [async () => pngAlpha(png), () => pngPixels(png, w * w)]) {
      // The longest stretch nothing else could run while it decodes (up to the
      // next turn after it), in the main thread's own CPU time: other test
      // files running at the same time can't make it look longer.
      const worst = await longestBlock(async () => {
        await decode()
        // eslint-disable-next-line no-restricted-syntax -- measured, not a wait: one turn after the decode, so its longest block is timed
        await new Promise((r) => setTimeout(r, 5))
      })
      expect(worst).toBeLessThan(100)
    }
  })

  it('writing an 8.4 MP picture never blocks the main process over ~50 ms (the IDAT CRC too)', async () => {
    const w = 3840
    const hgt = 2192
    // Random, so the IDAT stays big (about the size of the pixels).
    const data = randomFillSync(new Uint8Array(w * hgt * 4))
    // In the main thread's own CPU time (see the decode test above).
    let png: Buffer = Buffer.alloc(0)
    const worst = await longestBlock(async () => {
      png = await writeRgbaPng({ width: w, height: hgt, data })
      // eslint-disable-next-line no-restricted-syntax -- measured, not a wait: one turn after the write, so its longest block is timed
      await new Promise((r) => setTimeout(r, 5))
    })
    expect(pngChunks(png).find((c) => c.type === 'IDAT')!.data.length).toBeGreaterThan(30_000_000)
    expect(worst).toBeLessThan(50)
  })

  it('a big write is never one long copy: no Buffer.concat over 4 MB (IDAT, pHYs, the file)', async () => {
    const w = 2048
    const data = randomFillSync(new Uint8Array(w * w * 4))
    const sizes: number[] = []
    const concat = Buffer.concat
    const spy = vi.spyOn(Buffer, 'concat').mockImplementation((list, n) => {
      const out = concat(list, n)
      sizes.push(out.length)
      return out
    })
    try {
      const png = await writeRgbaPng({ width: w, height: w, data })
      expect(png.length).toBeGreaterThan(16_000_000)
      await withPhys(png, 300)
    } finally {
      spy.mockRestore()
    }
    expect(Math.max(0, ...sizes)).toBeLessThanOrEqual(4 * 1024 * 1024)
  })

  it('agrees with pngAlpha on the alpha', async () => {
    const png = encodePng(5, 3, (x, y) => [0, 0, 0, (x * 40 + y) & 255])
    const img = await pngPixels(png)
    const { alpha } = await pngAlpha(png)
    expect([...alpha]).toEqual([...img.data].filter((_, i) => i % 4 === 3))
  })
})

describe('writing', () => {
  it('round-trips through writeRgbaPng, with extra chunks before IDAT', async () => {
    const data = new Uint8Array(4 * 3 * 4).map((_, i) => (i * 37) & 255)
    const png = await writeRgbaPng({ width: 4, height: 3, data }, [physChunk(300)])
    const back = await pngPixels(png)
    expect([...back.data]).toEqual([...data])
    expect(pngChunks(png).map((c) => c.type)).toEqual(['IHDR', 'pHYs', 'IDAT', 'IEND'])
  })

  it('fixtures still use the same writer (moved, same bytes)', () => {
    const f = (x: number, y: number): [number, number, number, number] => [x, y, 3, 255]
    expect(fixturesEncode(4, 4, f).equals(encodePng(4, 4, f))).toBe(true)
  })
})

describe('pHYs', () => {
  it('turns PPI into whole pixels per metre and back', () => {
    expect(ppiToPerMetre(600)).toBe(23622)
    expect(ppiToPerMetre(300)).toBe(11811)
    expect(ppiToPerMetre(72)).toBe(2835)
  })

  it('replaces any old pHYs, before the first IDAT, leaving every other chunk as it was', async () => {
    const base = encodePng(2, 2, () => [1, 2, 3, 4])
    const text = pngChunk('tEXt', Buffer.from('Title\0x', 'latin1'))
    const chunks = pngChunks(base)
    const withText = Buffer.concat([
      PNG_SIGNATURE,
      ...chunks.map((c) => base.subarray(c.at, c.at + 12 + c.data.length)).slice(0, 1),
      physChunk(72),
      text,
      ...chunks.map((c) => base.subarray(c.at, c.at + 12 + c.data.length)).slice(1)
    ])
    const out = await withPhys(withText, 600)
    expect(pngChunks(out).map((c) => c.type)).toEqual(['IHDR', 'tEXt', 'pHYs', 'IDAT', 'IEND'])
    expect(pngPpi(out)).toEqual({ x: 600, y: 600 })
    const before = pngChunks(withText).filter((c) => c.type !== 'pHYs')
    const after = pngChunks(out).filter((c) => c.type !== 'pHYs')
    expect(after.map((c) => c.data.toString('hex'))).toEqual(
      before.map((c) => c.data.toString('hex'))
    )
  })
})
