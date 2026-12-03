// Fixtures mode's sample images, so no binary files need to be committed.
// The PNG writer itself lives in edits/png.ts (Phase 14c; node:zlib only).

import { encodePng } from '../edits/png'
export { encodePng, type Pixel } from '../edits/png'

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
