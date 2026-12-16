// Upscale with Nano Banana 3 (1.10.0): Google's "Direct upsampling"
// (generation_config.image_config.task: "upscale"), checked 2026-12-15 in
// https://aistudio.google.com/docs/image-generation.md#direct-upsampling-rules
// (the API reference doesn't list `task` for images yet):
//  - images only: any text in the request is refused (400), and so is an
//    aspect ratio; one image out per image in, in order;
//  - targets 2K (Google's default), 4K and 8K; 8K needs at least a 2K-tier
//    input: more than 2,048 patches of 32×32 px, or a long side of 4,096 px;
//  - each side 16 to 16,384 px, at most 8192×8192 in all, 1:8 to 8:1;
//  - billed as 1,120 input tokens per image, and the output at the size
//    actually made (never more than the one asked for);
//  - thinking has no effect; 300 s or more for 4K and 8K.
// The app sends one image per Upscale, as PNG (the format Google's example
// asks for; JPEG and keeping transparency aren't documented for upscaling).
// The image is never made smaller or changed to fit: one that can't go as it
// is, is refused before anything is held or sent.

import type { ModelRef } from './providers/types'

export const UPSCALE_MODEL: ModelRef = { provider: 'google', model: 'gemini-nano-banana-3' }
export const UPSCALE_TARGETS = ['2K', '4K', '8K'] as const
export type UpscaleTarget = (typeof UPSCALE_TARGETS)[number]

/**
 * The biggest file one Upscale sends: Google takes at most 20 MB in a
 * request with inline data (image-understanding.md; another page says
 * 100 MB, so the smaller reading is used), and the image goes as base64,
 * with a little room for the rest of the request.
 */
export const UPSCALE_MAX_INPUT_BYTES = Math.floor((20_000_000 - 4 * 1024) / 4) * 3

export interface UpscaleInput {
  width: number
  height: number
  bytes: number
}

/** Google's "2K-tier" input: more than 2,048 patches of 32×32 px, or a long side of 4,096 px or more. */
export function twoKTier(i: { width: number; height: number }): boolean {
  return (
    Math.ceil(i.width / 32) * Math.ceil(i.height / 32) > 2048 || Math.max(i.width, i.height) >= 4096
  )
}

/** Why this image can't be upscaled to `target` as it is (null: it can). */
export function upscaleProblem(i: UpscaleInput, target: UpscaleTarget): string | null {
  const { width: w, height: h } = i
  if (!w || !h) return 'Its size couldn’t be read, so it can’t be upscaled.'
  const long = Math.max(w, h)
  const short = Math.min(w, h)
  if (short < 16 || long > 16_384)
    return `Google upscales images from 16 to 16,384 px a side (this one is ${w}×${h}).`
  if (w * h > 8192 * 8192)
    return `Google upscales images up to 8192×8192 (about 67 MP) in all (this one is ${w}×${h}).`
  if (long / short > 8) return `Google upscales images up to 8:1 (this one is ${w}×${h}).`
  if (i.bytes > UPSCALE_MAX_INPUT_BYTES)
    return `This image is ${(i.bytes / 1e6).toFixed(1)} MB, and Google takes at most 20 MB in one request, so it can’t be sent as it is (the app never shrinks it). Make a JPEG copy with Convert first, and upscale that.`
  if (target === '8K' && !twoKTier(i))
    return `8K needs an image of at least 2K (this one is ${w}×${h}): upscale it to 2K first, then that one to 8K.`
  return null
}
