// Direct mode on OpenAI (and the app's own image tools when the image model
// is OpenAI's but the chat model isn't): POST /v1/images/generations and
// /v1/images/edits (JSON bodies), streamed when partial previews are asked
// for. Checked 2026-11-18 against
//   https://developers.openai.com/api/reference/resources/images/methods/generate
//   https://developers.openai.com/api/reference/resources/images/methods/edit
//   https://developers.openai.com/api/reference/resources/images/streaming-events
//
// These are plain requests: there's no job id to resume and no idempotency
// key, so the app never resends one by itself (a request that was cut off may
// still have been charged: the message says so, and Retry asks first).
// Every result is base64 (GPT Image models never return URLs).

import { complexityConfirmed, fidelityConfirmed, imageCapabilities } from './capabilities'
import { usage } from '@shared/pricing'
import type { UsageLine } from '@shared/providers/types'
import { parseSse, StreamTooLargeError } from '../../net/sse'
import {
  ProviderError,
  type ImageContext,
  type ImageOptions,
  type ImageOutcome,
  type ImageRequest,
  type ResultRef
} from '../types'
import { OpenAIError, tooLargeToKeep, type OpenAIClient } from './client'
import { classifyResponseError, transportError } from './errors'
import { OPENAI_ID } from './ids'

type Json = Record<string, unknown>

/** A 4K PNG is ~25 MB of base64; ten of them, plus room. */
const MAX_ANSWER_BYTES = 400 * 1024 * 1024

function mimeOf(format: string | undefined): string {
  const f = (format ?? 'png').toLowerCase()
  return f === 'jpeg' || f === 'jpg' ? 'image/jpeg' : f === 'svg' ? 'image/svg+xml' : `image/${f}`
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/**
 * SVG output's author tokens (`svg_usage`, the Images reference 2026-11-21):
 * billed at the author model's own token rates, separate from the image's.
 * Its output tokens include its reasoning.
 */
export function svgUsage(u: unknown): UsageLine[] {
  const x = (u ?? {}) as Json
  const model = typeof x.model === 'string' && x.model ? x.model : 'svg-author'
  return usage(
    'image',
    { provider: OPENAI_ID, model },
    { input_token: num(x.input_tokens), output_token: num(x.output_tokens) }
  )
}

/** The Images API's usage → usage lines. */
export function imagesUsage(model: string, u: unknown): UsageLine[] {
  const x = (u ?? {}) as Json
  const inD = (x.input_tokens_details ?? {}) as Json
  const outD = (x.output_tokens_details ?? {}) as Json
  const hasSplit = inD.image_tokens !== undefined || inD.text_tokens !== undefined
  return usage(
    'image',
    { provider: OPENAI_ID, model },
    {
      image_input_token: num(inD.image_tokens),
      image_text_input_token: hasSplit ? num(inD.text_tokens) : num(x.input_tokens),
      image_output_token:
        outD.image_tokens !== undefined ? num(outD.image_tokens) : num(x.output_tokens),
      // gpt-image-1.5 lists text output tokens too.
      output_token: num(outD.text_tokens)
    }
  )
}

/**
 * The chat model a request with these options names as its SVG author
 * (`svg.model`): only an SVG with one chosen ("Default" names none). The
 * availability check reads the saved choice itself, before it's coerced
 * (the option's `namesModel`), and refuses one that's no longer offered.
 */
function svgAuthor(o: ImageOptions): string | undefined {
  const m = o.extras.svgModel
  return o.format === 'svg' && typeof m === 'string' && m !== 'default' ? m : undefined
}

export async function requestBody(
  req: ImageRequest
): Promise<{ path: '/images/generations' | '/images/edits'; body: Json; streams: boolean }> {
  const o = req.options
  const edit = req.inputs.length > 0
  const body: Json = { model: req.model, prompt: req.prompt, n: Math.max(1, o.count) }
  if (o.size) body.size = o.size
  if (o.quality) body.quality = o.quality
  if (o.format) body.output_format = o.format
  if (o.background) body.background = o.background
  const ex = o.extras
  if (typeof ex.moderation === 'string') body.moderation = ex.moderation
  // Only where the docs confirm the model has it (2.6).
  if (typeof ex.complexity === 'string' && complexityConfirmed(req.model, ex.complexity))
    body.complexity = ex.complexity
  if (typeof ex.compression === 'number' && (o.format === 'jpeg' || o.format === 'webp'))
    body.output_compression = ex.compression
  // SVG: the author model, only when one is chosen (the account needs SVG
  // model selection; otherwise the object is left out).
  const author = svgAuthor(o)
  if (author) body.svg = { model: author }
  // GIF frames: only with GIF output, on a model the docs confirm (2.6).
  const gif = o.format === 'gif' ? imageCapabilities(req.model)?.gifFrames : undefined
  if (gif) {
    if (typeof ex.frameCount === 'number')
      body.frame_count = Math.round(Math.min(gif.count.max, Math.max(gif.count.min, ex.frameCount)))
    if (typeof ex.frameDuration === 'number') {
      const { min, max, step } = gif.durationMs
      body.frame_duration_ms = Math.min(
        max,
        Math.max(min, Math.round(ex.frameDuration / step) * step)
      )
    }
  }
  const streams = o.partialImages > 0 && o.format !== 'gif' && o.format !== 'svg'
  if (streams) {
    body.stream = true
    body.partial_images = Math.min(3, o.partialImages)
  }
  if (edit) {
    body.images = await Promise.all(
      req.inputs.map(async (img) => ({
        image_url: `data:${img.mime};base64,${Buffer.from(await img.load()).toString('base64')}`
      }))
    )
    // A mask or markup layer goes with the first image (never both: the edit reference).
    if (req.mask)
      body.mask = {
        image_url: `data:${req.mask.mime};base64,${Buffer.from(await req.mask.load()).toString('base64')}`
      }
    else if (req.markup)
      body.markup = {
        image_url: `data:${req.markup.mime};base64,${Buffer.from(await req.markup.load()).toString('base64')}`
      }
    if (typeof ex.inputFidelity === 'string' && fidelityConfirmed(req.model, ex.inputFidelity))
      body.input_fidelity = ex.inputFidelity
  }
  return { path: edit ? '/images/edits' : '/images/generations', body, streams }
}

function wrap(err: unknown, reached: boolean): ProviderError {
  if (err instanceof ProviderError) return err
  if (err instanceof OpenAIError)
    return new ProviderError(err.info, err.reached || reached ? 'maybe' : 'no')
  // A stream of images over the app's limit for one reply (1.9.2): OpenAI made
  // them, and none could be kept (it used to say "Can't reach OpenAI").
  if (err instanceof StreamTooLargeError)
    return new ProviderError(tooLargeToKeep('OpenAI', MAX_ANSWER_BYTES), 'maybe')
  return new ProviderError(
    transportError('network', (err as Error)?.message),
    reached ? 'maybe' : 'no'
  )
}

export async function runImages(
  client: OpenAIClient,
  req: ImageRequest,
  ctx: ImageContext
): Promise<ImageOutcome> {
  const { path, body, streams } = await requestBody(req)
  const fmt = req.options.format
  if (!streams) {
    let res: Json
    try {
      res = await client.request<Json>('POST', path, {
        body,
        signal: ctx.signal,
        timeoutMs: 10 * 60_000,
        maxBytes: MAX_ANSWER_BYTES,
        // The final limits check, the last step before the POST (1.9.1).
        ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend } : {})
      })
    } catch (err) {
      // An API error says itself whether it may have been charged (a 400 refusal
      // isn't); anything else after sending may have been.
      throw wrap(err, !(err instanceof OpenAIError))
    }
    const data = Array.isArray(res.data) ? (res.data as Json[]) : []
    const results: ResultRef[] = data
      .filter((d) => typeof d.b64_json === 'string')
      .map((d) => ({
        kind: 'bytes',
        image: {
          mime: mimeOf(typeof res.output_format === 'string' ? res.output_format : fmt),
          bytes: new Uint8Array(Buffer.from(d.b64_json as string, 'base64'))
        },
        ...(typeof d.revised_prompt === 'string' ? { revisedPrompt: d.revised_prompt } : {})
      }))
    if (!results.length)
      throw new ProviderError(
        {
          kind: 'unknown',
          title: 'No image came back',
          message: 'OpenAI answered without an image.',
          retryable: true
        },
        'maybe'
      )
    return {
      results,
      usage: [
        ...imagesUsage(req.model, res.usage),
        ...(res.svg_usage ? svgUsage(res.svg_usage) : [])
      ]
    }
  }
  // Streamed: partial previews, then one completed event per image.
  const results: ResultRef[] = []
  const lines: UsageLine[] = []
  let reached = false
  try {
    const { res, done } = await client.stream('POST', path, {
      body,
      signal: ctx.signal,
      timeoutMs: 120_000,
      ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend } : {})
    })
    reached = true
    let idle: NodeJS.Timeout | undefined
    const arm = (): void => {
      if (idle) clearTimeout(idle)
      idle = setTimeout(done, 180_000)
    }
    arm()
    try {
      if (res.body)
        for await (const e of parseSse(res.body, MAX_ANSWER_BYTES)) {
          arm()
          if (!e.data || e.data === '[DONE]') continue
          let ev: Json
          try {
            ev = JSON.parse(e.data) as Json
          } catch {
            continue
          }
          const type = String(ev.type ?? e.event ?? '')
          if (type.endsWith('.partial_image') && typeof ev.b64_json === 'string')
            ctx.onPartial?.(num(ev.partial_image_index), {
              mime: mimeOf(typeof ev.output_format === 'string' ? ev.output_format : fmt),
              bytes: new Uint8Array(Buffer.from(ev.b64_json, 'base64'))
            })
          else if (type.endsWith('.completed') && typeof ev.b64_json === 'string') {
            results.push({
              kind: 'bytes',
              image: {
                mime: mimeOf(typeof ev.output_format === 'string' ? ev.output_format : fmt),
                bytes: new Uint8Array(Buffer.from(ev.b64_json, 'base64'))
              }
            })
            lines.push(...imagesUsage(req.model, ev.usage))
          } else if (type === 'error' || type.endsWith('.failed'))
            throw new ProviderError(classifyResponseError(ev.error ?? ev), 'maybe')
        }
    } finally {
      if (idle) clearTimeout(idle)
    }
  } catch (err) {
    // Images that already arrived were paid for: they're kept (and saved), and the
    // reply says the rest didn't come.
    if (!results.length) throw wrap(err, reached)
    const info = wrap(err, reached).info
    return {
      results,
      usage: lines,
      notices: [
        `Only ${results.length} of ${Math.max(1, req.options.count)} image${req.options.count === 1 ? '' : 's'} arrived before the answer stopped (${info.title}).`
      ]
    }
  }
  if (!results.length)
    throw new ProviderError(
      {
        ...transportError('network', 'the answer stopped before the image arrived'),
        retryable: false
      },
      'maybe'
    )
  // The answer ended normally but with fewer images than asked for.
  const asked = Math.max(1, req.options.count)
  if (results.length < asked)
    return {
      results,
      usage: lines,
      notices: [`Only ${results.length} of ${asked} images came back.`]
    }
  return { results, usage: lines }
}
