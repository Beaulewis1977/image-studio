// Keep everything outside the mask exactly (Phase 14c). A masked edit asks
// the model to change only the painted area, but it redraws the whole image,
// so pixels outside the mask can drift. OpenAI's prompting guide: "If part of
// an image must remain pixel-identical, composite the approved edit into the
// original." This does that onto the exact file that was sent, and proves it:
//
//  - outside the mask (mask alpha 255): the sent image's pixels, untouched;
//  - inside: the model's result (resized to the sent image's size if it came
//    back another size), blended over a 4 px soft edge that stays inside the
//    painted area;
//  - the check: the new file is decoded again and every pixel outside the
//    mask is compared with the sent image in all four channels. Any
//    difference fails it, and nothing is saved.
//
// Pure JS (node:zlib only): PNG in, PNG out; zlib runs off the main thread and
// every pixel loop (the decoders' too) yields between slices, so a big image
// doesn't freeze the app.

import {
  breathe,
  SLICE_PIXELS,
  pngAlpha,
  pngChunk,
  pngChunks,
  pngPixels,
  writeRgbaPng,
  isPng,
  type RgbaImage
} from './png'
import { readExif } from './inspect'

/** The largest image kept (OpenAI's published edit-input limit for markup: 16,777,216 px). */
export const KEEP_MAX_PIXELS = 16_777_216
/** The soft edge, in pixels, inside the painted area (fixed; not a setting). */
export const KEEP_SOFT_EDGE = 4

export type KeepResult =
  | { ok: true; bytes: Buffer; width: number; height: number; checked: number; resized: boolean }
  | { ok: false; why: string }

/** A PNG's EXIF orientation, from its eXIf chunk only (no text chunk is ever inflated). */
function pngOrientation(bytes: Uint8Array): number | undefined {
  const exif = pngChunks(bytes).find((c) => c.type === 'eXIf')?.data
  return exif ? readExif(exif).orientation : undefined
}

/** Colour chunks of the sent image, carried over so the kept one shows the same. */
function colourChunks(bytes: Uint8Array): Buffer[] {
  return pngChunks(bytes)
    .filter((c) => ['iCCP', 'sRGB', 'gAMA', 'cHRM', 'cICP'].includes(c.type))
    .map((c) => pngChunk(c.type, Buffer.from(c.data)))
}

/** The picture at another size (bilinear, every channel; only its painted part is used). */
async function resize(src: RgbaImage, w: number, h: number): Promise<RgbaImage> {
  const out = new Uint8Array(w * h * 4)
  const sx = src.width / w
  const sy = src.height / h
  let done = 0
  for (let y = 0; y < h; y++) {
    const fy = Math.min(src.height - 1, Math.max(0, (y + 0.5) * sy - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(src.height - 1, y0 + 1)
    const ty = fy - y0
    for (let x = 0; x < w; x++) {
      const fx = Math.min(src.width - 1, Math.max(0, (x + 0.5) * sx - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(src.width - 1, x0 + 1)
      const tx = fx - x0
      for (let c = 0; c < 4; c++) {
        const a = src.data[(y0 * src.width + x0) * 4 + c]
        const b = src.data[(y0 * src.width + x1) * 4 + c]
        const d = src.data[(y1 * src.width + x0) * 4 + c]
        const e = src.data[(y1 * src.width + x1) * 4 + c]
        out[(y * w + x) * 4 + c] = Math.round(
          (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty
        )
      }
    }
    if ((done += w) >= SLICE_PIXELS) {
      done = 0
      await breathe()
    }
  }
  return { width: w, height: h, data: out }
}

/**
 * How far each painted pixel is from the nearest kept one (a two-pass 3-4
 * chamfer distance, in thirds of a pixel; kept pixels are 0). Only distances
 * up to the soft edge matter, so they're capped there.
 */
async function edgeDistance(painted: Uint8Array, w: number, h: number): Promise<Uint16Array> {
  const cap = KEEP_SOFT_EDGE * 3
  const d = new Uint16Array(w * h)
  for (let i = 0; i < d.length; i++) {
    d[i] = painted[i] ? cap : 0
    if (i % SLICE_PIXELS === SLICE_PIXELS - 1) await breathe()
  }
  let done = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!d[i]) continue
      let v = d[i]
      if (x > 0) v = Math.min(v, d[i - 1] + 3)
      if (y > 0) {
        v = Math.min(v, d[i - w] + 3)
        if (x > 0) v = Math.min(v, d[i - w - 1] + 4)
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4)
      }
      d[i] = v
    }
    if ((done += w) >= SLICE_PIXELS) {
      done = 0
      await breathe()
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x
      if (!d[i]) continue
      let v = d[i]
      if (x < w - 1) v = Math.min(v, d[i + 1] + 3)
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 3)
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4)
        if (x > 0) v = Math.min(v, d[i + w - 1] + 4)
      }
      d[i] = v
    }
    if ((done += w) >= SLICE_PIXELS) {
      done = 0
      await breathe()
    }
  }
  return d
}

/** Pixels outside the mask (painted 0) that differ in any of the four channels. */
export async function changedOutside(
  orig: Uint8Array,
  back: Uint8Array,
  painted: Uint8Array
): Promise<number> {
  let changed = 0
  for (let i = 0; i < painted.length; i++) {
    if (i % SLICE_PIXELS === SLICE_PIXELS - 1) await breathe()
    if (painted[i]) continue
    const o = i * 4
    if (
      back[o] !== orig[o] ||
      back[o + 1] !== orig[o + 1] ||
      back[o + 2] !== orig[o + 2] ||
      back[o + 3] !== orig[o + 3]
    )
      changed++
  }
  return changed
}

/**
 * Composite the model's result onto the exact image that was sent, inside the
 * mask only, and check every pixel outside it. Nothing is written here.
 */
export async function keepOutsideMask(
  sent: Uint8Array,
  mask: Uint8Array,
  result: Uint8Array
): Promise<KeepResult> {
  if (!isPng(sent)) return { ok: false, why: 'The image that was sent isn’t a PNG.' }
  if (!isPng(result)) return { ok: false, why: 'The result wasn’t PNG.' }
  // Orientation: a masked edit always goes upright (a rotated image goes as
  // its PNG copy, with no EXIF), so the mask, the file sent and the result
  // share one pixel order. Anything else is refused, never guessed.
  for (const [what, b] of [
    ['image that was sent', sent],
    ['result', result]
  ] as const) {
    const o = pngOrientation(b)
    if (o && o !== 1) return { ok: false, why: `The ${what} is rotated by its EXIF orientation.` }
  }
  let orig: RgbaImage
  let res: RgbaImage
  try {
    orig = await pngPixels(sent, KEEP_MAX_PIXELS)
    res = await pngPixels(result, KEEP_MAX_PIXELS)
  } catch (err) {
    return { ok: false, why: `It can’t be kept exactly: ${(err as Error).message}` }
  }
  const m = await pngAlpha(mask)
  const { width: w, height: h } = orig
  if (m.width !== w || m.height !== h)
    return { ok: false, why: 'The mask isn’t the size of the image that was sent.' }
  const resized = res.width !== w || res.height !== h
  if (resized) res = await resize(res, w, h)
  // Painted: the mask isn't fully opaque there ("change here").
  const painted = new Uint8Array(w * h)
  let kept = 0
  for (let i = 0; i < painted.length; i++) {
    painted[i] = m.alpha[i] < 255 ? 1 : 0
    if (!painted[i]) kept++
    if (i % SLICE_PIXELS === SLICE_PIXELS - 1) await breathe()
  }
  const dist = await edgeDistance(painted, w, h)
  const cap = KEEP_SOFT_EDGE * 3
  const out = new Uint8Array(orig.data)
  for (let i = 0; i < painted.length; i++) {
    // Every pixel counts toward the slice, kept or painted.
    if (i % SLICE_PIXELS === SLICE_PIXELS - 1) await breathe()
    if (!painted[i]) continue
    // Fully the result from the soft edge in; a partly painted mask pixel counts less.
    const t = (Math.min(dist[i], cap) / cap) * ((255 - m.alpha[i]) / 255)
    const o = i * 4
    for (let c = 0; c < 4; c++)
      out[o + c] = Math.round(orig.data[o + c] * (1 - t) + res.data[o + c] * t)
  }
  const bytes = await writeRgbaPng({ width: w, height: h, data: out }, colourChunks(sent))
  // The check: the file as written, every kept pixel, all four channels.
  const back = await pngPixels(bytes, KEEP_MAX_PIXELS)
  const changed = await changedOutside(orig.data, back.data, painted)
  if (changed)
    return { ok: false, why: `The check failed: ${changed} pixels outside the mask changed.` }
  return { ok: true, bytes, width: w, height: h, checked: kept, resized }
}
