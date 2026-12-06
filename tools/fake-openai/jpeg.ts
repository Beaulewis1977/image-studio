// A real (baseline, greyscale) JPEG of one flat shade, at any size that's a
// multiple of 8: what the fake Batch API returns as each "photo" (Phase 15),
// so the app's size check reads a true 1600 × 1200 header and the thumbnails
// show something. Every 8 × 8 block is the same: the first block's DC is the
// shade, every later one a zero difference with an end-of-block. ~12 KB at
// 1600 × 1200. Test and fixtures use only.

/** The standard DC luminance table (JPEG spec, Annex K): code lengths and values. */
const DC_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]
const DC_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]

function dcCodes(): Map<number, { code: number; len: number }> {
  const out = new Map<number, { code: number; len: number }>()
  let code = 0
  let k = 0
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < DC_BITS[len - 1]; i++) out.set(DC_VALS[k++], { code: code++, len })
    code <<= 1
  }
  return out
}

function segment(marker: number, body: number[]): number[] {
  const len = body.length + 2
  return [0xff, marker, len >> 8, len & 0xff, ...body]
}

export function solidJpeg(width: number, height: number, shade: number): Buffer {
  const codes = dcCodes()
  const bytes: number[] = []
  let acc = 0
  let n = 0
  const put = (code: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) {
      acc = (acc << 1) | ((code >> i) & 1)
      n++
      if (n === 8) {
        bytes.push(acc)
        if (acc === 0xff) bytes.push(0) // byte stuffing
        acc = 0
        n = 0
      }
    }
  }
  // A flat block's DC (quantised by 1) is 8 × (shade − 128).
  const dc = 8 * (Math.max(0, Math.min(255, Math.round(shade))) - 128)
  const blocks = (width / 8) * (height / 8)
  for (let b = 0; b < blocks; b++) {
    const diff = b === 0 ? dc : 0
    const size = diff === 0 ? 0 : Math.floor(Math.log2(Math.abs(diff))) + 1
    const c = codes.get(size)!
    put(c.code, c.len)
    if (size) put(diff > 0 ? diff : diff + (1 << size) - 1, size)
    put(0, 1) // AC: end of block ('0', the only code)
  }
  if (n > 0) put((1 << (8 - n)) - 1, 8 - n) // pad with ones
  const head = [
    0xff,
    0xd8,
    ...segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xdb, [0, ...new Array<number>(64).fill(1)]),
    ...segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    ...segment(0xc4, [0x00, ...DC_BITS, ...DC_VALS]),
    ...segment(0xc4, [0x10, 1, ...new Array<number>(15).fill(0), 0x00]),
    ...segment(0xda, [1, 1, 0x00, 0, 63, 0])
  ]
  return Buffer.from([...head, ...bytes, 0xff, 0xd9])
}
