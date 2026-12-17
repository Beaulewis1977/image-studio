// Gemini Omni video through the Interactions API (Phase 9b, checked against
// https://aistudio.google.com/docs on 2026-11-28):
//   - omni.md: response_format {type: video, duration "3s"–"15s", aspect_ratio
//     16:9 | 9:16, resolution 360p | 720p, and from 1.10.1 1080p | 4k (both
//     upscaled by Google; checked 2026-12-16)}, up to 6 input images, the
//     video in the `model_output` step (base64, "inline");
//   - streaming.md: the first event, `interaction.created`, says Google has it;
//   - background-execution.md: `background` is documented for standard Gemini
//     models and agents only, so it's never sent; `cancel` "only applies to
//     background interactions", so an Omni clip can't be cancelled.
//
// A clip is one streamed request with `store: false`, like chat and images
// (approved 2026-11-28, round 3): Google keeps nothing, and nothing is ever
// checked again or sent again. If the stream ends without a clip once Google
// has the request (the app closed, the network, too big, any error), the clip
// is over and may have been charged. An error answered before the stream
// starts isn't charged. Nothing is downloaded from anywhere else: no Files
// API, no URI (CLAUDE.md hard rule 3).

import type { UsageLine } from '@shared/providers/types'
import { usage } from '@shared/pricing'
import { log } from '../../core/logger'
import { parseSse, StreamTooLargeError } from '../../net/sse'
import {
  ProviderError,
  type JobHandle,
  type OpContext,
  type VideoOutcome,
  type VideoRequest
} from '../types'
import { videoResolutionLabel } from '@shared/options'
import {
  GEMINI_ID,
  REQUEST_LIMIT_BYTES,
  videoLongest,
  videoRow,
  videoTokensPerSecond
} from './capabilities'
import type { GeminiClient } from './client'
import { geminiError } from './errors'
import {
  b64,
  bodyBytes,
  byModality,
  imagePart,
  num,
  textPart,
  tooBig,
  type GeminiUsage,
  type Json
} from './interactions'
import { videoSeconds } from './prices'
import { ClipBytes } from './reply-stream'

// Moved to reply-stream.ts in 1.10.0 (image answers use it too).
export { ClipBytes }

/** How long a clip may take to start and to go quiet, and the biggest answer read. */
export interface VideoTiming {
  /** Nothing on the stream for this long: it's over (may have been charged). */
  idleMs: number
  /** No answer (its headers) for this long after the POST: it's over (default VIDEO_START_MS). */
  startMs?: number
  /** The biggest streamed answer (default MAX_VIDEO_ANSWER). */
  maxAnswerBytes?: number
}

/**
 * 290 s for both waits (1.10.1). Electron's fetch (Undici) ends a request
 * whose headers haven't come in 300 s, or whose body is quiet for 300 s
 * (its headersTimeout and bodyTimeout, checked 2026-12-16 for Undici
 * 7.30.2). Google answers in about 15 s, then sends nothing until the clip
 * is done (1.10.1's real-data check: a 3 s clip came at 36 s at 1080p and
 * 100 s at 4K). Ending it a little sooner means the app's own message is
 * always the one you see.
 */
export const VIDEO_START_MS = 290_000
export const VIDEO_TIMING: VideoTiming = { idleMs: 290_000, startMs: VIDEO_START_MS }

/** The biggest answer read for a clip (a 15 s 720p clip is a few MB; base64 adds a third). */
const MAX_VIDEO_ANSWER = 128 * 1024 * 1024

/** A video's usage: video tokens apart from input and text or thinking (each at its own price). */
export function videoUsage(
  model: string,
  u: GeminiUsage | undefined,
  gotVideo: boolean
): UsageLine[] {
  const input = num(u?.total_input_tokens) + num(u?.total_tool_use_tokens)
  const out = num(u?.total_output_tokens)
  const listed = byModality(u?.output_tokens_by_modality, 'video')
  // No breakdown: all output is counted at the video price (the higher one), never low.
  const videoOut = u?.output_tokens_by_modality?.length ? Math.min(out, listed) : gotVideo ? out : 0
  return usage(
    'video',
    { provider: GEMINI_ID, model },
    {
      input_token: input,
      video_output_token: videoOut,
      output_token: out - videoOut + num(u?.total_thought_tokens)
    }
  )
}

/** The clip in an interaction's steps (base64 parts of one video, joined), or null. */
export function videoOf(steps: unknown): { mime: string; data: string; uriOnly: boolean } | null {
  if (!Array.isArray(steps)) return null
  let data = ''
  let mime = ''
  let uriOnly = false
  for (const s of steps as Json[]) {
    if (s?.type !== 'model_output' || !Array.isArray(s.content)) continue
    for (const c of s.content as Json[]) {
      if (c?.type !== 'video') continue
      if (typeof c.data === 'string' && c.data) {
        data += c.data
        if (!mime) mime = typeof c.mime_type === 'string' ? c.mime_type : 'video/mp4'
      } else if (typeof c.uri === 'string') uriOnly = true
    }
  }
  if (data) return { mime, data, uriOnly: false }
  return uriOnly ? { mime: '', data: '', uriOnly } : null
}

/** Once Google has it, a clip that ends without its video may have been charged. */
function lost(
  title: string,
  message: string,
  kind: 'network' | 'cancelled' | 'unknown' | 'server' | 'timeout' = 'network'
): ProviderError {
  return new ProviderError(
    {
      kind,
      title,
      message: `${message} It may have been charged.`,
      retryable: false,
      terminal: true
    },
    'maybe'
  )
}

function result(model: string, mime: string, bytes: Uint8Array, u: GeminiUsage | undefined) {
  return {
    results: [{ kind: 'bytes' as const, image: { mime: mime || 'video/mp4', bytes } }],
    usage: videoUsage(model, u, true)
  }
}

/** A completed interaction: its clip, or why there's none. */
function finished(model: string, steps: unknown, u: GeminiUsage | undefined): VideoOutcome {
  const v = videoOf(steps)
  if (v && !v.uriOnly)
    return result(model, v.mime, new Uint8Array(Buffer.from(v.data, 'base64')), u)
  if (v?.uriOnly)
    throw lost(
      'The video came back as a link',
      'Google sent the video as a link to its file service, which the app doesn’t download.',
      'unknown'
    )
  throw new ProviderError({ ...geminiError('no_video', undefined), terminal: true }, 'maybe')
}

/** Send one clip (one streamed request, `store: false`) and take its video from the stream. */
export async function runVideo(
  client: GeminiClient,
  req: VideoRequest,
  ctx: OpContext,
  timing: VideoTiming = VIDEO_TIMING
): Promise<VideoOutcome> {
  const row = videoRow(req.model)
  const resolution = req.options.resolution
  if (!row || videoTokensPerSecond(req.model, resolution) === null)
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: 'Not available',
        message: `${req.model} can’t make a ${resolution ?? ''} video.`,
        retryable: false
      },
      'no'
    )
  const seconds = videoSeconds(req.model, req.options)
  // A length over this resolution's longest is never sent (1.10.1; the
  // options are fitted before the estimate, so this is only a backstop).
  const longest = videoLongest(req.model, resolution) ?? row.maxSeconds
  if (seconds > longest)
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: 'Too long at this resolution',
        message: `${row.label} makes at most ${longest} s at ${videoResolutionLabel(resolution ?? '')}. Nothing was sent.`,
        retryable: false
      },
      'no'
    )
  if (req.inputs.length > row.maxInputs)
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: 'Too many images',
        message: `${row.label} takes at most ${row.maxInputs} images. Nothing was sent.`,
        retryable: false
      },
      'no'
    )
  // Two images may be taken as a first and last frame: Google refuses those over 10 s.
  if (req.inputs.length === 2 && seconds > row.twoImageMax)
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: 'Too long for two images',
        message: `With two images, ${row.label} makes at most ${row.twoImageMax} s (they may be taken as the first and last frame). Pick ${row.twoImageMax} s or less. Nothing was sent.`,
        retryable: false
      },
      'no'
    )
  const ratio =
    req.options.aspectRatio && row.ratios.includes(req.options.aspectRatio)
      ? req.options.aspectRatio
      : undefined
  const images: Json[] = []
  for (const img of req.inputs) images.push(imagePart(img.mime, b64(await img.load())))
  const body: Json = {
    model: req.model,
    // Google keeps nothing (as for chat and images).
    store: false,
    stream: true,
    input: [{ type: 'user_input', content: [textPart(req.prompt), ...images] }],
    response_format: {
      type: 'video',
      // Always sent (it overrides any length in the prompt), so the estimate is the price.
      duration: `${seconds}s`,
      resolution,
      ...(ratio ? { aspect_ratio: ratio } : {})
    }
  }
  if (bodyBytes(body) > REQUEST_LIMIT_BYTES) throw tooBig()
  if (ctx.signal.aborted)
    throw new ProviderError(
      { kind: 'cancelled', title: 'Stopped', message: 'The video was stopped.' },
      'no'
    )
  // An error answered here (before the stream starts) isn't charged.
  const startMs = timing.startMs ?? VIDEO_START_MS
  const { res, done } = await client
    .stream('/interactions', {
      body,
      signal: ctx.signal,
      timeoutMs: startMs,
      // The app's final spending check, the last step before the POST (after its key is read).
      ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend } : {})
    })
    .catch((err: unknown) => {
      // No answer in time once it was sent: Google may hold its answer until a
      // clip is done, so the clip is lost and may have been charged (it's
      // never sent again; its bound stays held until the month ends).
      if (err instanceof ProviderError && err.info.kind === 'timeout' && err.charged === 'maybe')
        throw lost(
          'Google took too long',
          `Google didn’t answer in time (the app waits ${Math.round(VIDEO_START_MS / 1000)} s for a clip to start coming back), so the video is lost.`,
          'timeout'
        )
      throw err
    })
  let handle: JobHandle | undefined
  let status = ''
  let u: GeminiUsage | undefined
  const steps: Json[] = []
  // The clip's deltas, decoded as they come (never kept as text).
  const clip = new ClipBytes()
  let linked = false
  let quiet = false
  let idle: ReturnType<typeof setTimeout> | undefined
  const poke = (): void => {
    if (idle) clearTimeout(idle)
    idle = setTimeout(() => {
      quiet = true
      done()
    }, timing.idleMs)
  }
  poke()
  try {
    if (res.body)
      for await (const e of parseSse(res.body, timing.maxAnswerBytes ?? MAX_VIDEO_ANSWER)) {
        poke()
        let d: Json
        try {
          d = JSON.parse(e.data || '{}') as Json
        } catch {
          continue
        }
        const type = String(d.event_type ?? e.event ?? '')
        const index = typeof d.index === 'number' ? d.index : -1
        if (type === 'interaction.created') {
          const id = (d.interaction as Json | undefined)?.id
          if (typeof id === 'string' && id && !handle) {
            // Google has it: journaled (synced), and from here it may be charged.
            handle = { provider: GEMINI_ID, op: 'video', id }
            // A journal write that fails doesn't end the clip: it's read and saved as usual.
            try {
              await ctx.onJob(handle)
            } catch (err) {
              log.warn(`Clip journal: Google's id couldn't be written (${(err as Error).message})`)
            }
            ctx.onProgress?.(null)
          }
        } else if (type === 'step.start' && index >= 0 && d.step && typeof d.step === 'object') {
          const step = { ...(d.step as Json) }
          if (!Array.isArray(step.content)) step.content = []
          steps[index] = step
        } else if (type === 'step.delta' && index >= 0 && d.delta && typeof d.delta === 'object') {
          const delta = d.delta as Json
          if (delta.type === 'video') {
            if (typeof delta.data === 'string' && delta.data)
              clip.push(
                delta.data,
                typeof delta.mime_type === 'string' ? delta.mime_type : 'video/mp4'
              )
            else if (typeof delta.uri === 'string') linked = true
          }
        } else if (type === 'interaction.completed') {
          const it = (d.interaction ?? {}) as Json
          status = String(it.status ?? 'completed')
          u = it.usage as GeminiUsage | undefined
          // A completed interaction may carry its steps whole (used when no delta brought the clip).
          if (Array.isArray(it.steps) && clip.empty)
            steps.splice(0, steps.length, ...(it.steps as Json[]))
        } else if (type === 'error') {
          const err = (d.error ?? {}) as Json
          const info = geminiError(
            typeof err.code === 'string' ? err.code : undefined,
            typeof err.message === 'string' ? err.message : undefined
          )
          // A blocked prompt isn't billed (billing.md); anything else may have been.
          throw new ProviderError(
            { ...info, terminal: true },
            info.kind === 'moderation' ? 'no' : 'maybe'
          )
        }
      }
  } catch (err) {
    if (err instanceof ProviderError) throw err
    // `interaction.completed` came: the clip is whole, whatever happens to
    // the connection after it (a reset, Stop, the size limit). It's kept.
    if (status !== 'completed') {
      if (err instanceof StreamTooLargeError)
        throw lost(
          'The video is too large',
          'Google’s answer for this video is larger than the app takes, so it wasn’t saved.',
          'unknown'
        )
      if (ctx.signal.aborted)
        throw lost(
          'Stopped',
          'The video was stopped before it came back, so it’s lost.',
          'cancelled'
        )
      throw lost(
        'The video was cut off',
        `The stream ended before the video came (${String((err as Error)?.message ?? err)}).`
      )
    }
  } finally {
    if (idle) clearTimeout(idle)
  }
  if (ctx.signal.aborted && status !== 'completed')
    throw lost('Stopped', 'The video was stopped before it came back, so it’s lost.', 'cancelled')
  if (status === 'completed') {
    if (!clip.empty) return result(req.model, clip.mime, clip.bytes(), u)
    if (linked && !videoOf(steps))
      steps.push({ type: 'model_output', content: [{ type: 'video', uri: '' }] })
    return finished(req.model, steps, u)
  }
  if (status === 'failed' || status === 'cancelled' || status === 'incomplete')
    throw lost('Google couldn’t make the video', 'The video failed at Google.', 'server')
  throw lost(
    'The video was cut off',
    quiet
      ? 'Nothing came on Google’s stream for too long, so the video is lost.'
      : 'Google’s stream ended before the video came.'
  )
}
