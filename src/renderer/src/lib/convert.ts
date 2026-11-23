// Conversions in the window (Phase 7): which formats this ffmpeg can make,
// and a recipe from the options (checked again in the main process).

import { canEncode, type FfmpegEncoders } from '@shared/ffmpeg'
import { OUTPUTS, type OutputFormat } from '@shared/recipe'

export { recipeOf } from '@shared/recipe'

export const FORMAT_ORDER: OutputFormat[] = ['gif', 'webp', 'mp4', 'webm-vp9', 'webm-av1']

/** Why a format can't be made (null: it can). */
export function formatProblem(f: OutputFormat, enc: FfmpegEncoders | undefined): string | null {
  if (!enc) return null
  const need = OUTPUTS[f].needs
  if (canEncode(enc, need)) return null
  return need === 'h264'
    ? 'Needs Windows’ H.264 encoder (on Windows “N” editions, install the Media Feature Pack)'
    : `This ffmpeg can’t make ${OUTPUTS[f].label}`
}
