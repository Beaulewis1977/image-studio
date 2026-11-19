// The fake OpenAI server's checks of /v1/images/edits, from the edit
// reference and image guide (checked 2026-11-19), so tests catch a request
// the real API would refuse:
//  - at most 16 images; each `image_url` a data URL of at most 20,971,520 characters;
//  - a mask: a PNG with an alpha channel, the same size and format as the first image;
//  - markup: a transparent PNG the first image's size, never with a mask, 2.5 / 2.6 only;
//  - input_fidelity only on gpt-image-1.5 (high, low) and gpt-image-1-mini (low);
//  - a transparent background only with PNG or WebP output; no mask with GIF output.
// What it found goes into the recorded body (`edit`), for tests.

import { createHash } from 'node:crypto'
import { imageSize } from '../../src/main/chat/image-store'
import { inspectImage, sniffType } from '../../src/main/edits/inspect'
import { isPng, pngChunks, pngHasAlpha } from '../../src/main/edits/png'

type Json = Record<string, unknown>

export interface EditSeen {
  images: { mime: string; width: number; height: number; sha: string; location: boolean }[]
  mask?: { width: number; height: number }
  markup?: { width: number; height: number }
  imageTokens: number
}

export interface EditProblem {
  message: string
  param: string
  code: string
}

function decode(url: unknown): Buffer | null {
  if (typeof url !== 'string') return null
  const m = /^data:([a-z/+.-]+);base64,(.*)$/s.exec(url)
  return m ? Buffer.from(m[2], 'base64') : null
}

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex').slice(0, 12)

/** Patches of 32 px (a stand-in for the real, undocumented input-token rule). */
const tokensFor = (w: number, h: number): number => Math.ceil(w / 32) * Math.ceil(h / 32)

export function checkEdit(b: Json): { seen: EditSeen } | { problem: EditProblem } {
  const model = String(b.model ?? 'gpt-image-2.6-sunburst')
  const list = Array.isArray(b.images) ? (b.images as Json[]) : []
  const bad = (message: string, param: string, code = 'invalid_value') => ({
    problem: { message, param, code }
  })
  if (list.length > 16)
    return bad('At most 16 images can be provided.', 'images', 'array_above_max_length')
  const images: EditSeen['images'] = []
  let imageTokens = 0
  for (const [i, it] of list.entries()) {
    const url = it.image_url
    if (typeof url === 'string' && url.length > 20_971_520)
      return bad(
        `images[${i}].image_url is too long.`,
        `images[${i}].image_url`,
        'string_above_max_length'
      )
    const bytes = decode(url)
    if (!bytes) return bad(`images[${i}] must be a data URL in this fake server.`, `images[${i}]`)
    const mime = sniffType(bytes)
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime))
      return bad(`images[${i}] is not a supported image.`, `images[${i}]`, 'invalid_image_format')
    const size = imageSize(bytes)
    if (!size) return bad(`images[${i}] could not be read.`, `images[${i}]`, 'invalid_image')
    images.push({ mime, ...size, sha: sha(bytes), location: inspectImage(bytes).location })
    imageTokens += tokensFor(size.width, size.height)
  }
  const first = images[0]
  if (b.mask && b.markup) return bad('Markup cannot be combined with mask.', 'markup')
  const layer = (key: 'mask' | 'markup') => {
    const bytes = decode((b[key] as Json | undefined)?.image_url)
    if (!bytes || !isPng(bytes))
      return bad(`The ${key} must be a PNG image.`, key, 'invalid_image_format')
    if (!pngHasAlpha(pngChunks(bytes)))
      return bad(`The ${key} must have an alpha channel.`, key, 'invalid_image_format')
    const s = imageSize(bytes)!
    if (!first || s.width !== first.width || s.height !== first.height)
      return bad(
        `The ${key} must be the same size as the first image.`,
        key,
        'invalid_image_dimensions'
      )
    if (key === 'mask' && first.mime !== 'image/png')
      return bad('The image and mask must be the same format.', key, 'invalid_image_format')
    return { size: s }
  }
  let mask: EditSeen['mask']
  let markup: EditSeen['markup']
  if (b.mask) {
    if (b.output_format === 'gif') return bad('GIF output does not support masks.', 'mask')
    const r = layer('mask')
    if ('problem' in r) return r
    mask = r.size
    imageTokens += tokensFor(r.size.width, r.size.height)
  }
  if (b.markup) {
    if (!/^gpt-image-2\.(5|6)/.test(model))
      return bad('Markup is not supported for this model.', 'markup')
    const r = layer('markup')
    if ('problem' in r) return r
    if (first && first.width * first.height > 16_777_216)
      return bad('The first image has too many pixels for markup.', 'markup')
    markup = r.size
  }
  if (b.input_fidelity !== undefined) {
    const ok =
      (model.startsWith('gpt-image-1.5') && ['low', 'high'].includes(String(b.input_fidelity))) ||
      (model.startsWith('gpt-image-1-mini') && b.input_fidelity === 'low')
    if (!ok)
      return bad(
        `input_fidelity '${String(b.input_fidelity)}' is not supported for ${model}.`,
        'input_fidelity'
      )
  }
  if (
    b.background === 'transparent' &&
    !['png', 'webp', undefined].includes(b.output_format as string)
  )
    return bad('Transparent backgrounds need PNG or WebP output.', 'background')
  return { seen: { images, ...(mask ? { mask } : {}), ...(markup ? { markup } : {}), imageTokens } }
}
