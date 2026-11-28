// Gemini Omni video through the Interactions API (Phase 9b, checked against
// https://aistudio.google.com/docs on 2026-11-28):
//   - omni.md: response_format {type: video, duration "3s"–"15s", aspect_ratio
//     16:9 | 9:16, resolution 360p | 720p (the app offers no more)}, up to 6
//     input images, the video in the `model_output` step (base64, "inline");
//     "GET /v1beta/interactions/{id} returns the video as inline base64";
//   - interactions-overview.md: `store: true` keeps the interaction (55 days
//     on the paid tier) and `DELETE /interactions/{id}` removes it;
//   - streaming.md: the first event, `interaction.created`, carries the id;
//   - background-execution.md: `background` is documented for standard Gemini
//     models and agents only, so it's never sent; `cancel` "only applies to
//     background interactions", so an Omni clip can't be cancelled.
//
// So a clip is sent with `store: true` and `stream: true` (approved
// 2026-11-28): its id is journaled from the first event, a clip whose stream
// drops (or that was running when the app closed) is checked again by its id
// (never sent again), and the app deletes the interaction at Google once the
// clip is saved (`forget`). Nothing is downloaded from anywhere else: no
// Files API, no URI (CLAUDE.md hard rule 3).

import type { UsageLine } from '@shared/providers/types'
import { usage } from '@shared/pricing'
import { parseSse, StreamTooLargeError } from '../../net/sse'
import {
  ProviderError,
  type JobHandle,
  type OpContext,
  type VideoOutcome,
  type VideoRequest
} from '../types'
import { GEMINI_ID, REQUEST_LIMIT_BYTES, videoRow, videoTokensPerSecond } from './capabilities'
import { interactionPath, type GeminiClient } from './client'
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

/** How often a clip is checked by its id, and for how long at most. */
export interface VideoTiming {
  pollMs: number
  /** After this long without an end it's left for the next start (it's paid: never dropped). */
  deadlineMs: number
  /** Nothing on the stream for this long: it's checked by its id instead. */
  idleMs: number
  /** The biggest answer read, streamed or checked by its id (default MAX_VIDEO_ANSWER). */
  maxAnswerBytes?: number
}

/** Too large for the app to take: it can't be fetched, however often it's checked. */
function tooLarge(): ProviderError {
  return new ProviderError(
    {
      kind: 'unknown',
      title: 'The video is too large',
      message:
        'Google’s answer for this video is larger than the app takes, so it wasn’t saved. Google keeps it. It may have been charged.',
      retryable: false,
      terminal: true
    },
    'maybe'
  )
}

export const VIDEO_TIMING: VideoTiming = {
  pollMs: 10_000,
  deadlineMs: 30 * 60_000,
  idleMs: 5 * 60_000
}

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

function stopped(): ProviderError {
  return new ProviderError(
    { kind: 'cancelled', title: 'Stopped', message: 'You stopped waiting for this video.' },
    'maybe'
  )
}

/** Over at Google (failed, cancelled there, or gone): checking it again can't help. */
function overAtGoogle(status: string): ProviderError {
  return new ProviderError(
    status === 'gone'
      ? {
          kind: 'not_found',
          title: 'Not at Google any more',
          message:
            'Google no longer has this video’s request, so it can’t be checked. It may have been charged.',
          retryable: false,
          terminal: true
        }
      : status === 'cancelled'
        ? {
            kind: 'cancelled',
            title: 'Ended at Google',
            message: 'Google ended this video without making it. It may have been charged.',
            terminal: true
          }
        : {
            kind: 'server',
            title: 'Google couldn’t make the video',
            message: 'The video failed at Google. It may have been charged.',
            retryable: false,
            terminal: true
          },
    'maybe',
    // Google made no clip: its stored request can go.
    true
  )
}

function result(model: string, mime: string, bytes: Uint8Array, u: GeminiUsage | undefined) {
  return {
    results: [{ kind: 'bytes' as const, image: { mime: mime || 'video/mp4', bytes } }],
    usage: videoUsage(model, u, true)
  }
}

/**
 * A streamed clip's base64, decoded as it comes (Phase 9b): each delta is
 * turned into bytes at once and its text let go, so the answer is never held
 * as text, joined, and decoded again (the stream is capped like a GET).
 */
export class ClipBytes {
  private carry = ''
  private parts: Buffer[] = []
  private size = 0
  mime = ''

  get empty(): boolean {
    return !this.size && !this.carry
  }

  push(b64: string, mime?: string): void {
    if (!this.mime && mime) this.mime = mime
    const t = this.carry + b64.replace(/\s+/g, '')
    const whole = t.length - (t.length % 4)
    if (whole) {
      const b = Buffer.from(t.slice(0, whole), 'base64')
      this.parts.push(b)
      this.size += b.byteLength
    }
    this.carry = t.slice(whole)
  }

  /** The clip's bytes, in one buffer of their own. */
  bytes(): Uint8Array {
    if (this.carry) this.push('====')
    const out = new Uint8Array(this.size)
    let at = 0
    for (const p of this.parts) {
      out.set(p, at)
      at += p.byteLength
    }
    this.parts = []
    return out
  }
}

/** A completed interaction: its clip, or why there's none. */
function finished(model: string, steps: unknown, u: GeminiUsage | undefined): VideoOutcome {
  const v = videoOf(steps)
  if (v && !v.uriOnly)
    return result(model, v.mime, new Uint8Array(Buffer.from(v.data, 'base64')), u)
  throw new ProviderError(
    v?.uriOnly
      ? {
          kind: 'bad_request',
          title: 'The video came back as a link',
          message:
            'Google sent the video as a link to its file service, which the app doesn’t download. It may have been charged.',
          retryable: false,
          terminal: true
        }
      : { ...geminiError('no_video', undefined), terminal: true },
    'maybe'
  )
}

/** Wait `ms`, or until `signal` aborts (then it rejects). */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(stopped())
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(t)
      reject(stopped())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Send one clip (streamed, stored), and wait for it; a dropped stream is checked by its id. */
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
    // Kept at Google so a paid clip can be checked again by its id after a
    // restart; deleted once it's saved (forget). Video only.
    store: true,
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
  const { res, done } = await client.stream('/interactions', {
    body,
    signal: ctx.signal,
    timeoutMs: 120_000
  })
  let handle: JobHandle | undefined
  let status = ''
  let u: GeminiUsage | undefined
  const steps: Json[] = []
  // The clip's deltas, decoded as they come (never kept as text).
  const clip = new ClipBytes()
  let linked = false
  let idle: ReturnType<typeof setTimeout> | undefined
  const poke = (): void => {
    if (idle) clearTimeout(idle)
    idle = setTimeout(done, timing.idleMs)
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
            try {
              interactionPath(id)
            } catch {
              continue
            }
            handle = { provider: GEMINI_ID, op: 'video', id, data: { kept: true } }
            // Journaled (synced) before anything else happens.
            await ctx.onJob(handle)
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
            handle ? { ...info, terminal: true } : info,
            info.kind === 'moderation' ? 'no' : 'maybe'
          )
        }
      }
  } catch (err) {
    if (err instanceof ProviderError) throw err
    if (err instanceof StreamTooLargeError) throw tooLarge()
    if (ctx.signal.aborted) throw stopped()
    // Cut off with an id: checked by it below (never sent again).
    if (!handle)
      throw new ProviderError(
        {
          kind: 'network',
          title: 'The video request was cut off',
          message: String((err as Error)?.message ?? err),
          retryable: true
        },
        'maybe'
      )
  } finally {
    if (idle) clearTimeout(idle)
  }
  if (ctx.signal.aborted) throw stopped()
  if (status === 'completed') {
    if (!clip.empty) return result(req.model, clip.mime, clip.bytes(), u)
    if (linked && !videoOf(steps))
      steps.push({ type: 'model_output', content: [{ type: 'video', uri: '' }] })
    return finished(req.model, steps, u)
  }
  if (status === 'failed' || status === 'cancelled' || status === 'incomplete')
    throw overAtGoogle(status === 'cancelled' ? 'cancelled' : 'failed')
  if (!handle)
    throw new ProviderError(
      {
        kind: 'network',
        title: 'The video request was cut off',
        message: 'Google’s stream ended before it gave the request an id.',
        retryable: true
      },
      'maybe'
    )
  // The stream ended (dropped, or quiet too long) before the clip: checked by its id.
  return resumeVideo(client, handle, ctx, req.model, timing)
}

/** Check a clip by its id until it's done (nothing is sent again), and take its video. */
export async function resumeVideo(
  client: GeminiClient,
  handle: JobHandle,
  ctx: OpContext,
  model?: string,
  timing: VideoTiming = VIDEO_TIMING,
  now: () => number = Date.now
): Promise<VideoOutcome> {
  const path = interactionPath(handle.id)
  const until = now() + timing.deadlineMs
  for (;;) {
    if (ctx.signal.aborted) throw stopped()
    let it: Json | null = null
    try {
      it = await client.request<Json>('GET', path, {
        signal: ctx.signal,
        timeoutMs: 120_000,
        maxBytes: timing.maxAnswerBytes ?? MAX_VIDEO_ANSWER
      })
    } catch (err) {
      if (ctx.signal.aborted) throw stopped()
      const info = err instanceof ProviderError ? err.info : undefined
      if (info?.kind === 'not_found') throw overAtGoogle('gone')
      if (info?.title === 'Answer too large') throw tooLarge()
      // A passing failure (the network, Google busy): checked again until the deadline.
      if (!info?.retryable || now() >= until) {
        if (err instanceof ProviderError) throw new ProviderError(err.info, 'maybe')
        throw err
      }
    }
    if (it) {
      const status = String(it.status ?? '')
      const m = model ?? (typeof it.model === 'string' ? it.model : '')
      if (status === 'completed') return finished(m, it.steps, it.usage as GeminiUsage | undefined)
      if (status === 'failed' || status === 'cancelled' || status === 'incomplete')
        throw overAtGoogle(status === 'cancelled' ? 'cancelled' : 'failed')
      ctx.onProgress?.(null)
    }
    if (now() >= until)
      throw new ProviderError(
        {
          kind: 'timeout',
          title: 'Still not finished at Google',
          message:
            'Google hasn’t finished this video yet. It’s checked again the next time the app starts (it’s never sent again).',
          retryable: true
        },
        'maybe'
      )
    await pause(timing.pollMs, ctx.signal)
  }
}

/** Delete the stored interaction at Google (one that's already gone counts as deleted). */
export async function forgetVideo(client: GeminiClient, handle: JobHandle): Promise<void> {
  try {
    await client.request('DELETE', interactionPath(handle.id), { timeoutMs: 30_000 })
  } catch (err) {
    if (err instanceof ProviderError && err.info.kind === 'not_found') return
    throw err
  }
}
