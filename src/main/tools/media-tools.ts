// The chat's media tools (Phase 7b), in the Step 0 registry:
//
// - convert_media: the chat model asks for a conversion as a few named
//   settings; the app turns them into a recipe (data), checks it like any
//   other (checkRecipe), and runs it on this PC with ffmpeg. Free and local,
//   risk "change" (it only ever makes new images), never asks first; Stop
//   stops it. Its results show under the image they came from.
// - animate_svg: offered only for a message sent as "Animate SVG". The chat
//   model writes the whole animated SVG as the tool's argument (its text
//   tokens are the reply's own cost, counted at their worst case before it's
//   sent); the app cleans it (svg-safe.ts), checks it animates, and saves it
//   as a new image, lineage "animate".

import { ANIMATE_MAX_SVG_BYTES } from '@shared/chat'
import {
  audioNeedOf,
  checkRecipe,
  OUTPUTS,
  RecipeError,
  type OutputFormat,
  type Recipe,
  type RecipeStep
} from '@shared/recipe'
import { describeRecipe } from '@shared/recipe-plan'
import type { Cost } from '@shared/providers/types'
import { canEncode } from '@shared/ffmpeg'
import { appError } from '@shared/errors'
import { ProviderError } from '../providers/types'
import { imageHandles } from '../chat/context'
import type { ConvertService } from '../media/convert'
import type { FfmpegTool } from '../media/ffmpeg-tool'
import { sanitizeSvg, svgAnimation, type SafeSvg } from '../media/svg-safe'
import type { SvgVerdict } from '../media/svg-show'
import type { AnyTool } from './registry'
import type { Rejected, ToolCallCtx, ToolPlugin } from './types'

export const CONVERT_MEDIA = 'convert_media'
export const ANIMATE_SVG = 'animate_svg'
/** Tools whose arguments hold SVG code (their reply's own provider note isn't kept). */
export const SVG_TOOLS: readonly string[] = [ANIMATE_SVG, 'draw_svg', 'edit_svg']

const FREE: Cost = { lines: [], usd: 0, unknown: false }

/**
 * A field the model may leave out (null). A list of values gets null too:
 * without it, strict mode can't send null and the model must pick a value
 * (it picked the first: rotate 90°, crop 1:1, flip; real-data re-check of PR #20).
 */
const nullable = (t: Record<string, unknown>): Record<string, unknown> => ({
  ...t,
  type: [t.type as string, 'null'],
  ...(Array.isArray(t.enum) ? { enum: [...(t.enum as unknown[]), null] } : {})
})
const strict = (props: Record<string, Record<string, unknown>>): Record<string, unknown> => ({
  type: 'object',
  properties: props,
  required: Object.keys(props),
  additionalProperties: false
})

const FORMATS = Object.keys(OUTPUTS) as OutputFormat[]

export interface MediaToolDeps {
  convert: () => ConvertService
  ffmpeg: () => FfmpegTool
  /** May this cleaned SVG be drawn live (1.14.0)? Throws when it couldn't be tried. */
  checkSvg: (svg: string) => Promise<SvgVerdict>
}

const refused = (note: string): Rejected => ({ ok: false, status: 'refused', note, tell: note })
const failed = (note: string): Rejected => ({ ok: false, status: 'failed', note, tell: note })

/** The chat's images by handle (img_1…), from the messages this call can see. */
function byHandle(ctx: ToolCallCtx): Map<string, string> {
  const out = new Map<string, string>()
  for (const [id, h] of imageHandles(ctx.messages, ctx.user?.id)) out.set(h, id)
  return out
}

/**
 * An SVG the chat model wrote (1.14.0), cleaned and checked: not too large,
 * and not too heavy to show; or why not. One that couldn't be tried (the app
 * is closing) is kept: it was paid for, and it's tried again before it's ever
 * shown.
 */
export async function checkWritten(
  d: Pick<MediaToolDeps, 'checkSvg'>,
  svg: unknown,
  maxBytes: number
): Promise<SafeSvg | { problem: string }> {
  if (typeof svg !== 'string' || !svg.trim()) return { problem: 'The SVG was empty.' }
  if (Buffer.byteLength(svg) > maxBytes)
    return { problem: `The SVG is over ${maxBytes / 1024} KB: make it simpler.` }
  const safe = sanitizeSvg(svg)
  if (!safe) return { problem: 'That isn’t an SVG the app can read (it needs an <svg> root).' }
  // Cleaned it can be longer (escapes): it must still fit to be sent back later.
  if (Buffer.byteLength(safe.svg) > maxBytes)
    return { problem: `The SVG is over ${maxBytes / 1024} KB: make it simpler.` }
  const v = await d.checkSvg(safe.svg).catch(() => null)
  return v?.state === 'heavy'
    ? { problem: `The SVG is too complex to show: ${v.why}. Make it simpler.` }
    : safe
}

/** "Sun (3 KB) · removed: <script> · text-model cost only…", for a written SVG's card. */
export function writtenSummary(name: string, safe: SafeSvg): string {
  const kb = Math.max(1, Math.round(Buffer.byteLength(safe.svg) / 1024))
  const removed = safe.removed.length ? ` · removed: ${safe.removed.join(', ')}` : ''
  return `${name} (${kb} KB)${removed} · text-model cost only, counted on this reply`
}

/** The short name the chat model gave a written SVG. */
export const writtenName = (v: unknown, fallback: string): string =>
  (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 60) : '') || fallback

type ConvertArgs = Record<string, unknown>

/**
 * The tool's named settings → a recipe (checked by the service, like any).
 * `audioId`: the audio file `audio_track` names (found by the tool's check).
 */
export function recipeFromArgs(
  a: ConvertArgs,
  ids: string[],
  audioId?: string
): Record<string, unknown> {
  const steps: RecipeStep[] = []
  const n = (k: string): number | null => (typeof a[k] === 'number' ? (a[k] as number) : null)
  const s = (k: string): string | null => (typeof a[k] === 'string' ? (a[k] as string) : null)
  if (n('trim_start_s') !== null || n('trim_end_s') !== null)
    steps.push({
      op: 'trim',
      startMs: Math.round((n('trim_start_s') ?? 0) * 1000),
      endMs: Math.round((n('trim_end_s') ?? 0) * 1000)
    })
  if (n('fps') !== null) steps.push({ op: 'fps', fps: n('fps')! })
  if (n('width') !== null) steps.push({ op: 'scale', width: n('width')! })
  if (s('crop')) steps.push({ op: 'crop', aspect: s('crop') as never })
  if (n('rotate') !== null) steps.push({ op: 'rotate', deg: n('rotate') as never })
  if (s('flip')) steps.push({ op: 'flip', h: s('flip') !== 'v', v: s('flip') !== 'h' })
  if (n('speed') !== null) steps.push({ op: 'speed', factor: n('speed')! })
  if (s('direction') === 'reverse' || s('direction') === 'boomerang')
    steps.push({ op: s('direction') as 'reverse' })
  if (n('fade_in_ms') !== null || n('fade_out_ms') !== null)
    steps.push({ op: 'fade', inMs: n('fade_in_ms') ?? 0, outMs: n('fade_out_ms') ?? 0 })
  if (a.grayscale === true) steps.push({ op: 'look', grayscale: true } as never)
  // Colour to transparent (Phase 14c): checked by the recipe (#rrggbb, 1–100 %).
  if (s('transparent_color'))
    steps.push({
      op: 'colorkey',
      color: s('transparent_color')!.toLowerCase(),
      similarity: n('transparent_tolerance') ?? 10,
      blend: 0
    })
  if (s('caption'))
    steps.push({
      op: 'caption',
      text: s('caption'),
      position: s('caption_position') ?? 'bottom'
    } as never)
  // Sound (Phase 9b): an audio file's track (with its own volume), mute, or a volume change.
  const sec = (k: string): number => Math.round((n(k) ?? 0) * 1000)
  if (audioId)
    steps.push({
      op: 'audio',
      assetId: audioId,
      startMs: sec('audio_start_s'),
      fadeInMs: sec('audio_fade_in_s'),
      fadeOutMs: sec('audio_fade_out_s'),
      db: n('volume_db') ?? 0
    })
  else if (a.mute === true) steps.push({ op: 'mute' })
  else if (n('volume_db') !== null) steps.push({ op: 'volume', db: n('volume_db')! })
  const what = s('what') ?? 'convert'
  const pick =
    s('pick') === 'frames'
      ? { mode: 'frames', count: n('pick_count') ?? 10 }
      : s('pick') === 'sheet'
        ? { mode: 'sheet', cols: 4, rows: Math.max(1, Math.ceil((n('pick_count') ?? 12) / 4)) }
        : s('pick') === 'frame'
          ? { mode: 'at', atMs: Math.round((n('pick_at_s') ?? 0) * 1000) }
          : undefined
  return {
    ...(what === 'join' || what === 'stack' ? { kind: what } : {}),
    ...(what === 'stack' ? { layout: s('layout') ?? 'row' } : {}),
    inputs: ids,
    ...(n('frame_ms') !== null ? { frameMs: n('frame_ms') } : {}),
    ...(n('crossfade_ms') !== null ? { crossfadeMs: n('crossfade_ms') } : {}),
    steps,
    output: {
      format: s('format'),
      ...(n('loop') !== null ? { plays: n('loop') } : {}),
      ...(n('max_mb') !== null ? { maxMb: n('max_mb') } : {}),
      ...(pick ? { pick } : {})
    }
  }
}

function convertMedia(d: MediaToolDeps): ToolPlugin<Record<string, unknown>> {
  const int = { type: 'integer' }
  const num = { type: 'number' }
  const str = { type: 'string' }
  return {
    name: CONVERT_MEDIA,
    source: { kind: 'app' },
    risk: 'change',
    // It only ever makes new images, free, on this PC; Stop stops it.
    approval: 'never',
    card: { label: 'Convert on this PC', icon: 'wrench' },
    // Never in a turn from the phone: the phone can't convert.
    offered: (turn) => !turn.phone && d.ffmpeg().status().state === 'ready',
    description: () =>
      'Convert, edit or combine images and animations already in this chat, on the user’s PC with ffmpeg (free, nothing is sent anywhere). The result is a new image; the original never changes. Use it for: another format (GIF, animated WebP, APNG, MP4, WebM, PNG, JPEG, WebP, AVIF), size, crop to a shape, rotate, flip, trim, speed, reverse, boomerang, fades, black and white, one flat colour made transparent (PNG, APNG, WebP, GIF), a caption, sound in MP4 and WebM (mute, louder or quieter, or an audio file the user added as the sound), stills from an animation (one frame, several frames, a contact sheet), an animation from 2–60 stills (with optional cross-fades), joining clips, or images side by side. Only for images in this chat (their handles, like img_2); each image’s line says whether it’s animated or still, its format, frames, length and size. ' +
      'A clip’s own sound is kept through trim and fade only (MP4 and WebM); speed, reverse, boomerang, smoothing, repeats, join and side by side drop it. ' +
      'Apply only what the user asked for: set every other setting to null (no rotation, crop, flip, width, speed, caption or anything else they didn’t ask for). The user sees every step on the card. Call it once per result.',
    parameters: () =>
      strict({
        image_ids: {
          type: 'array',
          items: str,
          description: 'Handles of images in this chat (img_1…), in order.'
        },
        what: { type: 'string', enum: ['convert', 'extract', 'frames', 'join', 'stack'] },
        format: {
          type: 'string',
          enum: FORMATS,
          description: 'webp-still is a still WebP; webp is animated.'
        },
        width: nullable({ ...int, description: 'Output width in px (16–4096).' }),
        fps: nullable(int),
        trim_start_s: nullable(num),
        trim_end_s: nullable(num),
        crop: nullable({ type: 'string', enum: ['1:1', '9:16', '16:9', '4:5'] }),
        rotate: nullable({ type: 'integer', enum: [90, 180, 270] }),
        flip: nullable({ type: 'string', enum: ['h', 'v', 'both'] }),
        speed: nullable({ ...num, description: '0.25–4.' }),
        direction: nullable({ type: 'string', enum: ['forward', 'reverse', 'boomerang'] }),
        fade_in_ms: nullable(int),
        fade_out_ms: nullable(int),
        grayscale: nullable({ type: 'boolean' }),
        transparent_color: nullable({
          ...str,
          description:
            'Make this colour transparent everywhere in the picture, as #rrggbb (output PNG, APNG, WebP or GIF).'
        }),
        transparent_tolerance: nullable({
          ...int,
          description: 'How close a colour must be to go too, 1–100 % (default 10).'
        }),
        caption: nullable({ ...str, description: 'Text drawn on it (at most 200 characters).' }),
        caption_position: nullable({ type: 'string', enum: ['top', 'center', 'bottom'] }),
        loop: nullable({
          ...int,
          description: 'GIF/WebP/APNG: plays (0 forever). Videos: repeats (1–10).'
        }),
        frame_ms: nullable({ ...int, description: 'frames: each still’s length (ms).' }),
        crossfade_ms: nullable(int),
        layout: nullable({ type: 'string', enum: ['row', 'column', 'grid'] }),
        pick: nullable({
          type: 'string',
          enum: ['frame', 'frames', 'sheet'],
          description: 'extract: one frame, several, or a contact sheet.'
        }),
        pick_at_s: nullable(num),
        pick_count: nullable(int),
        max_mb: nullable({ ...num, description: 'Fit under this many MB.' }),
        mute: nullable({ type: 'boolean', description: 'MP4/WebM: no sound.' }),
        volume_db: nullable({
          ...num,
          description:
            'MP4/WebM: the sound louder or quieter, −30 to +20 dB (with audio_track: the track’s volume).'
        }),
        audio_track: nullable({
          ...str,
          description:
            'MP4/WebM: the name of an audio file the user added (or "latest" for the newest one), used as the sound in place of the clip’s own, cut or padded to the video’s length.'
        }),
        audio_start_s: nullable({ ...num, description: 'Where in the audio file to start (s).' }),
        audio_fade_in_s: nullable({ ...num, description: 'The track fades in (0–5 s).' }),
        audio_fade_out_s: nullable({ ...num, description: 'The track fades out (0–5 s).' })
      }),
    async check(raw, ctx) {
      const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      if (ctx.turn.phone || ctx.user?.origin === 'phone')
        return refused('Converting isn’t available from the phone: convert on the PC.')
      const status = d.ffmpeg().status()
      if (status.state !== 'ready')
        return refused('ffmpeg isn’t set up (Settings → Video & animation).')
      const handles = byHandle(ctx)
      const list = Array.isArray(a.image_ids) ? a.image_ids : []
      const ids: string[] = []
      for (const h of list) {
        const id = typeof h === 'string' ? handles.get(h) : undefined
        if (!id) return failed(`There’s no image ${String(h)} in this chat.`)
        ids.push(id)
      }
      if (!ids.length) return failed('Say which images (their handles, like img_1).')
      // An audio file the user added, by its name (or the newest).
      const trackName = typeof a.audio_track === 'string' ? a.audio_track : null
      const track = trackName !== null ? d.convert().findAudio(trackName) : undefined
      if (trackName !== null && !track)
        return failed(
          `There’s no audio file called “${trackName.slice(0, 80)}”: the user adds one in the Convert panel (Sound → Add audio file…).`
        )
      // Checked here too (the service checks it again), so the card can list
      // every step it will do and a recipe that can't be made says why at once.
      let recipe: Recipe
      let note: string | null
      try {
        recipe = checkRecipe(recipeFromArgs(a, ids, track?.id))
        // With what it's made from: a clip's sound dropped, an encoder missing…
        note = audioNeedOf(recipe.output.format)
          ? await d.convert().soundNote(recipe, ctx.signal)
          : null
      } catch (err) {
        if (err instanceof RecipeError) return failed(err.message)
        throw err
      }
      const fmt = OUTPUTS[recipe.output.format]
      if (!canEncode(status.encoders, fmt.needs))
        return refused(`This ffmpeg can’t make ${fmt.label}.`)
      return {
        ok: true,
        args: recipe as unknown as Record<string, unknown>,
        // Everything it will do, nothing left out ("MP4 (H.264) · rotate 90° · crop 9:16").
        card: {
          inputs: ids,
          summary: `${describeRecipe(recipe)}${track ? ` (“${track.name}”)` : ''} · free, on this PC${note ? ` · ${note}` : ''}`
        }
      }
    },
    estimate: () => ({ estimate: FREE }),
    journal: () => ({ op: 'tool', provider: 'app', model: 'ffmpeg' }),
    async run(recipe, ctx) {
      const convert = d.convert()
      const stopped = (): ProviderError =>
        new ProviderError(
          appError('cancelled', 'Stopped', 'the conversion was stopped, and nothing was kept.'),
          'no'
        )
      if (ctx.signal.aborted) throw stopped()
      // Checked again, fully, by the service (an unknown step, a still with timing…).
      // Stop while it reads an older video first: it never starts (review 6 of PR #20).
      let job
      try {
        job = await convert.start(recipe, { signal: ctx.signal })
      } catch (err) {
        if (ctx.signal.aborted) throw stopped()
        throw err
      }
      const id = job.id
      const stop = (): void => convert.cancel(id)
      ctx.signal.addEventListener('abort', stop, { once: true })
      // Stopped just as it started: stopped now (the listener came too late to hear it).
      if (ctx.signal.aborted) stop()
      const done = await new Promise<typeof job>((resolve) => {
        const off = convert.onChange((j) => {
          if (j.id !== job.id) return
          if (j.state === 'running') return ctx.onProgress(j.progress)
          off()
          resolve(j)
        })
      })
      ctx.signal.removeEventListener('abort', stop)
      // Stopped (its card's Stop, or the reply's): the card says "Stopped", not "Failed".
      if (done.state === 'cancelled') throw stopped()
      if (done.state !== 'done') throw new Error(done.error ?? 'The conversion failed.')
      const n = done.assetIds?.length ?? 1
      return {
        usage: [],
        finish: async () => ({
          output: `Done on the user’s PC: ${n > 1 ? `${n} new images` : `a new ${done.label}`}, shown under the original in this chat and in the gallery. Free.${done.note ? ` ${done.note}` : ''}`
        })
      }
    }
  }
}

function animateSvg(
  d: MediaToolDeps
): ToolPlugin<{ svg: string; name: string; sourceId: string | null }> {
  return {
    name: ANIMATE_SVG,
    source: { kind: 'app' },
    risk: 'change',
    approval: 'never',
    card: { label: 'Animated SVG', icon: 'sparkles' },
    longInput: true,
    // Only for a message sent as "Animate SVG" (its worst case was counted then).
    offered: (turn) => !!turn.animate,
    description: () =>
      'Save an animated SVG you wrote. Put the whole SVG in `svg`: an <svg> root with a viewBox, animated with CSS @keyframes in a <style> or with SMIL (<animate>, <animateTransform>, <animateMotion>); no scripts, event handlers, external links or images (they are removed). At most 256 KB. Call it once, with the finished SVG.',
    parameters: () =>
      strict({
        svg: { type: 'string', description: 'The complete animated SVG.' },
        name: { type: ['string', 'null'], description: 'A short name for it.' }
      }),
    async check(raw, ctx) {
      const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      const safe = await checkWritten(d, a.svg, ANIMATE_MAX_SVG_BYTES)
      if ('problem' in safe) return failed(safe.problem)
      if (!svgAnimation(safe.svg).animated)
        return failed('The SVG has no animation (CSS @keyframes or SMIL elements).')
      const name = writtenName(a.name, 'Animated SVG')
      return {
        ok: true,
        args: { svg: safe.svg, name, sourceId: ctx.user?.animate?.sourceId ?? null },
        card: { summary: writtenSummary(name, safe) }
      }
    },
    estimate: () => ({ estimate: FREE }),
    journal: (a) => ({ op: 'tool', provider: 'app', model: ANIMATE_SVG, prompt: a.name }),
    async run(a, ctx) {
      return {
        usage: [],
        finish: async () => {
          const r = await ctx.saveResults(
            [
              {
                kind: 'bytes',
                image: { bytes: new TextEncoder().encode(a.svg), mime: 'image/svg+xml' }
              }
            ],
            {
              // The chat model wrote it.
              ref: ctx.turn.send.chatModel,
              prompt: a.name,
              parentId: a.sourceId,
              lineage: {
                kind: 'animate',
                parentId: a.sourceId,
                inputIds: a.sourceId ? [a.sourceId] : []
              }
            }
          )
          return {
            output: r.ids.length
              ? `Saved “${a.name}” as a new animated SVG (shown in the chat).`
              : 'It couldn’t be saved.',
            unsaved: r.failed
          }
        }
      }
    }
  }
}

/** The chat's media tools (registered after the image tools). */
export function mediaTools(d: MediaToolDeps): AnyTool[] {
  return [convertMedia(d), animateSvg(d)]
}
