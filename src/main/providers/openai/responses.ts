// Chat mode on OpenAI: POST /v1/responses, streamed, with the built-in
// image_generation tool (when the image model is OpenAI's too) or the app's
// own function tools (mix and match).
//
// Checked 2026-11-18 against:
//   https://developers.openai.com/api/reference/resources/responses/methods/create
//   https://developers.openai.com/api/reference/resources/responses/streaming-events
//   https://developers.openai.com/api/docs/guides/background
//   https://developers.openai.com/api/docs/guides/conversation-state
//   https://developers.openai.com/api/docs/guides/tools-image-generation
//   https://developers.openai.com/api/docs/guides/function-calling
//   https://developers.openai.com/api/docs/guides/latest-model
//
// - Resumable (Settings → Advanced, on by default): `background: true,
//   store: true, stream: true`. The response id arrives in the first event and
//   is journaled before anything else; after a dropped stream or a restart the
//   reply continues with GET /responses/{id}?stream=true&starting_after=<seq>,
//   or is read whole with GET /responses/{id} once it's done. Never sent twice.
// - Not resumable: `store: false`, and the whole conversation is sent at each
//   step (no previous_response_id).
// - The app's instructions go in a `developer` message at the start of the
//   input: on GPT-6.2 the top-level `instructions` are added after the input,
//   and aren't carried over by previous_response_id.
// - previous_response_id is used only between a reply's own tool steps
//   (1.12.1), while the chain is valid (same model, the same instructions,
//   stored, its usage reported). Every new message and every Retry sends the
//   whole conversation from the app's copy.
// - A chain is billed whole: "Even when using `previous_response_id`, all
//   previous input tokens for responses in the chain are billed as input
//   tokens" (conversation-state guide, checked 2026-12-22), earlier reasoning
//   included where the model keeps it (reasoning guide). So the note keeps the
//   input and output tokens OpenAI reported for the response, and a request
//   that continues it is bounded by them (chainCarried, 1.12.1); none
//   reported, and it isn't continued.
// - A chained step sends only the new items: the tool outputs, never the
//   continued response's own function calls or text again (1.7.1). Checked
//   2026-12-03: the function-calling guide's previous_response_id examples
//   send `PreviousResponseID: response.ID` with only the function_call_output
//   in the input (https://developers.openai.com/api/docs/guides/function-calling);
//   the "input_list += response.output" pattern is for requests without it.
//   The conversation-state guide's chained examples send only the new input
//   (https://developers.openai.com/api/docs/guides/conversation-state).

import { chatCapabilities, complexityConfirmed, fidelityConfirmed } from './capabilities'
import { createHash } from 'node:crypto'
import { familyOf, usage } from '@shared/pricing'
import type { UsageLine } from '@shared/providers/types'
import { parseSse } from '../../net/sse'
import { imageLine, pixelsToSend } from '../context-images'
import { fileText, loadFile, pdfDataUrl } from '../context-files'
import {
  ProviderError,
  type ChatContext,
  type ChatEvent,
  type ChatOutcome,
  type ChatRequest,
  type ChatState,
  type ContextImage,
  type ContextItem,
  type EndedChat,
  type ImageOptions,
  type JobHandle,
  type ToolCall
} from '../types'
import { OpenAIError, type OpenAIClient } from './client'
import { classifyResponseError, transportError } from './errors'
import { OPENAI_ID } from './ids'
import { estimateImage } from './prices'

/** Stored responses are kept "at least 30 days": the chain is trusted for 29. */
const CHAIN_MAX_AGE_MS = 29 * 86_400_000
/** Images sent as pixels when the context is rebuilt (older ones as a text line). */
const REBUILD_IMAGES = 3
/** Nothing at all (not even a keep-alive) for this long: the stream is treated as dropped. */
const IDLE_MS = 120_000
/** Reconnects to a dropped resumable stream before giving up (it stays resumable later). */
const RECONNECTS = 3

type Json = Record<string, unknown>

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

function hash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 16)
}

/**
 * "Each file must be under 50 MB. The combined limit across all files in the
 * request is 50 MB" (file-inputs guide, checked 2026-11-30). Text files go as
 * text, so only PDFs count.
 */
export const FILES_LIMIT_BYTES = 50 * 1000 * 1000

/** A PDF's name as sent (OpenAI's input_file needs a filename). */
function pdfName(name: string): string {
  return name.toLowerCase().endsWith('.pdf') ? name : `${name || 'document'}.pdf`
}

async function inputImage(img: ContextImage): Promise<Json> {
  return {
    type: 'input_image',
    image_url: `data:${img.mime};base64,${b64(await img.load())}`,
    detail: 'auto'
  }
}

/**
 * The app's copy of a conversation → Responses input items. `chained`: sent
 * with previous_response_id (OpenAI has the earlier steps' outputs itself).
 * `textOnly`: the model can't read images (a new chat model without "Sees
 * images", 1.9.0): every image goes as its text line.
 */
export async function toInput(
  items: ContextItem[],
  o: { chained?: boolean; textOnly?: boolean } = {}
): Promise<Json[]> {
  // Only the newest few images are sent as pixels, and always the ones you
  // attached to the message being answered (context-images.ts has the rules).
  // (A chained request's assistant items aren't sent at all: see below.)
  const pixels = o.textOnly
    ? new Set<ContextImage>()
    : pixelsToSend(items, REBUILD_IMAGES, (i) => !!o.chained && i.role === 'assistant')
  const out: Json[] = []
  let pdfBytes = 0
  for (const it of items) {
    if (it.role === 'user') {
      const content: Json[] = [{ type: 'input_text', text: it.text || ' ' }]
      // Files you attached (Phase 11): text as text, a PDF as input_file
      // (detail left at its default, auto).
      for (const f of it.files ?? []) {
        if (f.kind === 'text') {
          content.push({ type: 'input_text', text: await fileText(f) })
          continue
        }
        const bytes = await loadFile(f)
        pdfBytes += bytes.byteLength
        if (pdfBytes > FILES_LIMIT_BYTES)
          throw new ProviderError(
            {
              kind: 'bad_request',
              title: 'Too many files for one request',
              message:
                'The PDFs in this chat are over OpenAI’s 50 MB limit for one request (every file goes with every message). Start a new chat.',
              retryable: false
            },
            'no'
          )
        content.push({
          type: 'input_file',
          filename: pdfName(f.name),
          file_data: pdfDataUrl(bytes)
        })
      }
      for (const img of it.images) {
        // Its facts first (the picture alone can't say it's animated, or how long).
        if (pixels.has(img) && img.facts)
          content.push({ type: 'input_text', text: imageLine(img, 'the user') })
        content.push(
          pixels.has(img)
            ? await inputImage(img)
            : { type: 'input_text', text: imageLine(img, 'the user') }
        )
      }
      out.push({ role: 'user', content })
    } else if (it.role === 'assistant') {
      // A chained request starts after the response it continues: an
      // assistant item here is that response's own output (its text and
      // function calls), which OpenAI already has. Sent again, the model saw
      // each call twice with one result and sometimes made the call again
      // (1.7.1: two images for one request). Only the tool outputs go, as in
      // the function-calling guide's previous_response_id examples.
      if (o.chained) continue
      if (it.text) out.push({ role: 'assistant', content: it.text })
      // Images it made: shown to it again (as a user message: only users send
      // images). A step's own images (an item with tool calls: what the
      // built-in tool made in that step) go before its function calls, so each
      // call stays right before its output and the request still ends with the
      // tool results.
      const step = it.toolCalls.length > 0
      let shown: Json | undefined
      if (it.images.length) {
        const content: Json[] = []
        for (const img of it.images) {
          content.push({ type: 'input_text', text: imageLine(img, 'you') })
          if (pixels.has(img)) content.push(await inputImage(img))
        }
        shown = { role: 'user', content }
      }
      if (shown && step) out.push(shown)
      for (const c of it.toolCalls)
        out.push({
          type: 'function_call',
          call_id: c.id,
          name: c.name,
          arguments: JSON.stringify(c.args ?? {})
        })
      if (shown && !step) out.push(shown)
    } else {
      const parts: Json[] = [{ type: 'input_text', text: it.output || 'Done.' }]
      // A tool result's images always go as pixels, except over 40 MP (1.10.0,
      // round 1 of the review: its text line, as everywhere).
      for (const img of it.images)
        parts.push(
          o.textOnly || img.tooLarge
            ? { type: 'input_text', text: imageLine(img, 'you') }
            : await inputImage(img)
        )
      out.push({ type: 'function_call_output', call_id: it.callId, output: parts })
    }
  }
  return out
}

/** The image_generation tool's config from the image options (no `n`: one image per call). */
export function imageToolConfig(model: string, o: ImageOptions): Json {
  const t: Json = { type: 'image_generation', model }
  if (o.size) t.size = o.size
  if (o.quality) t.quality = o.quality
  if (o.format) t.output_format = o.format
  if (o.background) t.background = o.background
  const streams = o.format !== 'gif' && o.format !== 'svg'
  if (streams && o.partialImages > 0) t.partial_images = Math.min(3, o.partialImages)
  const ex = o.extras
  if (typeof ex.moderation === 'string') t.moderation = ex.moderation
  // `complexity` is documented on the image_generation tool in the Responses
  // reference (checked 2026-11-18: it overrides the outer reasoning.effort for
  // the image's planning). It's only sent for a tool model the docs confirm has
  // it (2.6, not 2.5).
  if (typeof ex.complexity === 'string' && complexityConfirmed(model, ex.complexity))
    t.complexity = ex.complexity
  if (typeof ex.compression === 'number' && (o.format === 'jpeg' || o.format === 'webp'))
    t.output_compression = ex.compression
  if (typeof ex.inputFidelity === 'string' && fidelityConfirmed(model, ex.inputFidelity))
    t.input_fidelity = ex.inputFidelity
  return t
}

/** Does this step go on from the reply's step before it (previous_response_id)? */
export function chainValid(req: ChatRequest, now: number): boolean {
  const s = req.state
  if (!req.resumable || !s || s.provider !== OPENAI_ID || s.model !== req.model) return false
  if (now - s.at > CHAIN_MAX_AGE_MS) return false
  if (typeof s.data.responseId !== 'string') return false
  // A response sent with store: false (resumable replies off) isn't kept at
  // OpenAI: it can't be continued, even after the setting is turned on.
  if (s.data.stored !== true) return false
  // What it holds isn't known (no usage reported, or a note from before
  // 1.12.1): it couldn't be bounded, so the chat goes whole.
  if (typeof s.data.tokens !== 'number' || s.data.tokens <= 0) return false
  if (s.data.instructions !== hash(req.instructions)) return false
  if (s.count < 1 || s.count > req.context.length) return false
  // A chat with a file you attached (Phase 11) is always sent whole from the
  // app's own copy, so each file is checked (size, SHA-256) before it goes.
  if (req.context.some((i) => i.role === 'user' && i.files?.length)) return false
  // Only between a reply's own steps (1.12.1): right after what the stored
  // response was sent comes its own step (the app's `<reply>#<step>` item),
  // then only that step's tool results. A new message or a Retry goes whole,
  // so its estimate and gate count all of what's sent (a chain holds earlier
  // reasoning they can't see), and a failed or stopped reply is never missing.
  const [step, ...rest] = req.context.slice(s.count)
  if (step?.role !== 'assistant' || !step.key.includes('#')) return false
  if (rest.some((i) => i.role === 'assistant')) return false
  return req.context[s.count - 1]?.key === s.lastKey
}

/**
 * What OpenAI has for a request that continues a stored response (ChatOps.carried).
 * That response's own item in the app's copy counts as new: images its
 * built-in tool made aren't in its reported tokens.
 */
export function chainCarried(
  req: ChatRequest,
  now = Date.now()
): { tokens: number; from: number } | undefined {
  if (!chainValid(req, now)) return undefined
  return { tokens: req.state!.data.tokens as number, from: req.state!.count }
}

export async function buildBody(
  req: ChatRequest,
  now = Date.now(),
  o: { stream?: boolean } = {}
): Promise<{ body: Json; chained: boolean }> {
  const stream = o.stream !== false
  const chained = chainValid(req, now)
  const items = chained ? req.context.slice(req.state!.count) : req.context
  const input: Json[] = []
  if (!chained && req.instructions.trim())
    input.push({ role: 'developer', content: req.instructions })
  input.push(...(await toInput(items, { chained, textOnly: req.textOnly })))
  // A new chat model (1.9.0) gets the app's tools without strict mode (not
  // confirmed for it), like a custom endpoint: each tool checks its own arguments.
  const strict = !!chatCapabilities(req.model)
  const tools: Json[] = req.tools.map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    ...(strict ? { strict: true } : {})
  }))
  if (req.nativeImage) {
    const tool = imageToolConfig(req.nativeImage.model, req.nativeImage.options)
    // Partial previews come only in a stream.
    if (!stream) delete tool.partial_images
    tools.push(tool)
  }
  const body: Json = {
    model: req.model,
    input,
    stream,
    store: req.resumable,
    ...(req.resumable ? { background: true } : {}),
    ...(tools.length
      ? {
          tools,
          tool_choice:
            req.toolChoice && req.tools.some((t) => t.name === req.toolChoice)
              ? { type: 'function', name: req.toolChoice }
              : 'auto'
        }
      : {}),
    // The estimate (and the spending gate) covers one image per request: the
    // built-in image tool may run once. max_tool_calls is "the maximum number
    // of total calls to built-in tools that can be processed in a response"
    // (Responses reference, checked 2026-11-19:
    // https://developers.openai.com/api/reference/resources/responses/methods/create),
    // so the app's own function tools sent alongside don't count against it;
    // they're gated one call at a time instead. A later request in the same
    // reply may make one more image: it goes through the gate again.
    ...(req.nativeImage ? { max_tool_calls: 1 } : {}),
    ...(req.reasoningEffort ? { reasoning: { effort: req.reasoningEffort } } : {}),
    // The daily cap's bound (output and reasoning tokens; the reference's minimum is 16).
    ...(req.maxOutputTokens
      ? { max_output_tokens: Math.max(16, Math.floor(req.maxOutputTokens)) }
      : {}),
    ...(chained ? { previous_response_id: req.state!.data.responseId } : {})
  }
  return { body, chained }
}

// ─── Usage ──────────────────────────────────────────────────────────────

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/** Both the input and the output tokens are reported: anything less isn't its cost. */
function usageReported(resp: Json): boolean {
  const u = (resp.usage ?? {}) as Json
  return num(u.input_tokens) > 0 && typeof u.output_tokens === 'number' && u.output_tokens >= 0
}

/** Response.usage (and tool_usage.image_gen) → usage lines. */
export function responseUsage(
  resp: Json,
  chatModel: string,
  imageModel: string | undefined
): UsageLine[] {
  const u = (resp.usage ?? {}) as Json
  const inDet = (u.input_tokens_details ?? {}) as Json
  const ttl = (inDet.cache_write_tokens_details ?? {}) as Json
  const input = num(u.input_tokens)
  const cached = num(inDet.cached_tokens)
  const w30 = num(ttl.ttl_30m_tokens)
  const w12 = num(ttl.ttl_12h_tokens)
  const writes = w30 + w12 || num(inDet.cache_write_tokens)
  const lines = usage(
    'chat',
    { provider: OPENAI_ID, model: chatModel },
    {
      // input_tokens counts cached and cache-written tokens too: each is priced at its own rate.
      input_token: Math.max(0, input - cached - writes),
      cached_input_token: cached,
      cache_write_token: w30 || (w12 ? 0 : writes),
      cache_write_long_token: w12,
      output_token: num(u.output_tokens)
    },
    input
  )
  const ig = ((resp.tool_usage ?? {}) as Json).image_gen as Json | undefined
  if (ig && imageModel) {
    const det = (ig.input_tokens_details ?? {}) as Json
    lines.push(
      ...usage(
        'image',
        { provider: OPENAI_ID, model: imageModel },
        {
          image_input_token: num(det.image_tokens),
          image_text_input_token:
            num(det.text_tokens) || (det.image_tokens === undefined ? num(ig.input_tokens) : 0),
          cached_image_input_token: num(ig.cached_tokens),
          image_output_token: num(ig.output_tokens)
        }
      )
    )
  }
  return lines
}

// ─── The stream ─────────────────────────────────────────────────────────

interface Turn {
  req: Pick<ChatRequest, 'model' | 'nativeImage' | 'resumable'>
  ctx: ChatContext
  responseId?: string
  cursor?: number
  text: string
  toolCalls: Map<string, ToolCall>
  images: Set<string>
  finished?: ChatOutcome & { response: Json }
  /** The image model the tool used (it may have fallen back). */
  imageModel?: string
}

function decodeImage(
  b64data: string,
  format: string | undefined
): { mime: string; bytes: Uint8Array } {
  const fmt = (format ?? 'png').toLowerCase()
  const mime =
    fmt === 'jpeg' || fmt === 'jpg'
      ? 'image/jpeg'
      : fmt === 'svg'
        ? 'image/svg+xml'
        : `image/${fmt}`
  return { mime, bytes: new Uint8Array(Buffer.from(b64data, 'base64')) }
}

function outputItems(resp: Json): Json[] {
  return Array.isArray(resp.output) ? (resp.output as Json[]) : []
}

/** One output item that's done (from response.output_item.done, or the final response). */
function itemDone(t: Turn, item: Json): void {
  const id = typeof item.id === 'string' ? item.id : undefined
  if (item.type === 'image_generation_call' && id) {
    if (t.images.has(id)) return
    if (item.status === 'failed' || (item.error && !item.result)) {
      t.images.add(id)
      t.ctx.emit({ type: 'image-failed', key: id, error: classifyResponseError(item.error) })
      return
    }
    if (typeof item.result !== 'string' || !item.result) return
    t.images.add(id)
    const fmt =
      typeof item.output_format === 'string'
        ? item.output_format
        : t.req.nativeImage?.options.format
    t.ctx.emit({
      type: 'image-done',
      key: id,
      image: decodeImage(item.result, fmt),
      model: { provider: OPENAI_ID, model: t.imageModel ?? t.req.nativeImage?.model ?? 'unknown' },
      ...(typeof item.revised_prompt === 'string' ? { revisedPrompt: item.revised_prompt } : {}),
      ...(typeof item.size === 'string' ? { size: item.size } : {}),
      ...(typeof item.quality === 'string' ? { quality: item.quality } : {}),
      ...(typeof item.background === 'string' ? { background: item.background } : {}),
      // "generate" or "edit": the Responses reference lists `action` on the call.
      ...(item.action === 'edit' || item.action === 'generate' ? { action: item.action } : {}),
      nativeId: id
    })
  } else if (item.type === 'function_call') {
    const callId = typeof item.call_id === 'string' ? item.call_id : id
    if (!callId || t.toolCalls.has(callId)) return
    let args: unknown
    try {
      args = JSON.parse(typeof item.arguments === 'string' ? item.arguments : 'null')
    } catch {
      args = null
    }
    t.toolCalls.set(callId, { id: callId, name: String(item.name ?? ''), args })
  }
}

function finish(t: Turn, resp: Json, status: ChatOutcome['status'], reason?: string): void {
  for (const item of outputItems(resp)) itemDone(t, item)
  const imageModel = t.imageModel ?? t.req.nativeImage?.model
  let lines = responseUsage(resp, t.req.model, imageModel)
  // Images made, but the tool's usage wasn't reported ("can be omitted"): estimated.
  if (
    t.images.size &&
    imageModel &&
    !lines.some((l) => l.category === 'image') &&
    t.req.nativeImage
  ) {
    const est = estimateImage(
      imageModel,
      { ...t.req.nativeImage.options, count: t.images.size },
      0,
      0
    )
    if (est) lines = [...lines, ...est.map((l) => ({ ...l, estimated: true }))]
  }
  // Usage counts only when it's whole; anything less (none, or part of it)
  // settles at exactly what was held for it, as for a custom endpoint (1.12.1).
  const whole = usageReported(resp)
  if (!whole)
    t.ctx.emit({
      type: 'notice',
      text: 'OpenAI didn’t report what this reply used, so what was held for it is counted.'
    })
  t.finished = {
    status,
    ...(reason ? { reason } : {}),
    toolCalls: [...t.toolCalls.values()],
    usage: whole ? lines : [],
    ...(whole
      ? {}
      : { usageMissing: true, imageUsage: lines.filter((l) => l.category === 'image') }),
    response: resp
  }
}

/** Handle one event. Returns true at the end of the reply. */
async function onEvent(t: Turn, type: string, ev: Json): Promise<boolean> {
  if (typeof ev.sequence_number === 'number') {
    t.cursor = ev.sequence_number
    t.ctx.onCursor?.(String(ev.sequence_number))
  }
  const resp = (ev.response ?? {}) as Json
  switch (type) {
    case 'response.created':
    case 'response.queued':
    case 'response.in_progress':
      if (!t.responseId && typeof resp.id === 'string') {
        t.responseId = resp.id
        // Only a stored response (resumable replies on) has a handle: one sent
        // with store: false can't be read back, so recovery and Retry never
        // try (1.9.0, round 1 of review, P2 #8; the non-streamed path already).
        if (t.req.resumable)
          await t.ctx.onJob({
            provider: OPENAI_ID,
            op: 'chat',
            id: resp.id,
            cursor: String(t.cursor ?? 0),
            // Whether OpenAI keeps it (store), so it can be read back by its id.
            data: {
              ...(t.imageModel ? { imageModel: t.imageModel } : {}),
              stored: !!t.req.resumable
            }
          })
      }
      return false
    case 'response.output_text.delta':
      if (typeof ev.delta === 'string' && ev.delta) {
        t.text += ev.delta
        t.ctx.emit({ type: 'text', delta: ev.delta })
      }
      return false
    case 'response.refusal.delta':
      if (typeof ev.delta === 'string' && ev.delta) {
        t.text += ev.delta
        t.ctx.emit({ type: 'text', delta: ev.delta })
      }
      return false
    case 'response.output_item.added': {
      const item = (ev.item ?? {}) as Json
      if (item.type === 'image_generation_call' && typeof item.id === 'string')
        t.ctx.emit({ type: 'image-start', key: item.id })
      return false
    }
    case 'response.image_generation_call.partial_image': {
      const key = typeof ev.item_id === 'string' ? ev.item_id : undefined
      if (key && typeof ev.partial_image_b64 === 'string')
        t.ctx.emit({
          type: 'image-partial',
          key,
          index: num(ev.partial_image_index),
          image: decodeImage(
            ev.partial_image_b64,
            typeof ev.output_format === 'string'
              ? ev.output_format
              : t.req.nativeImage?.options.format
          )
        })
      return false
    }
    case 'response.output_item.done':
      itemDone(t, (ev.item ?? {}) as Json)
      return false
    case 'response.completed':
      finish(t, resp, 'completed')
      return true
    case 'response.incomplete': {
      const reason = String(((resp.incomplete_details ?? {}) as Json).reason ?? 'unknown')
      finish(t, resp, 'incomplete', reason)
      return true
    }
    case 'response.failed':
      throw new ProviderError({ ...classifyResponseError(resp.error), terminal: true }, 'maybe')
    case 'response.cancelled':
      throw new ProviderError({ ...transportError('cancelled'), terminal: true }, 'maybe')
    case 'error':
      throw new ProviderError(classifyResponseError(ev), 'maybe')
    default:
      return false
  }
}

/** Read one SSE stream into the turn. Returns true when the reply ended. */
async function readStream(
  t: Turn,
  body: ReadableStream<Uint8Array>,
  stop: () => void
): Promise<boolean> {
  let idle: NodeJS.Timeout | undefined
  const arm = (): void => {
    if (idle) clearTimeout(idle)
    idle = setTimeout(stop, IDLE_MS)
  }
  arm()
  try {
    for await (const e of parseSse(body)) {
      arm()
      if (!e.data || e.data === '[DONE]') continue
      let ev: Json
      try {
        ev = JSON.parse(e.data) as Json
      } catch {
        continue
      }
      const type = typeof ev.type === 'string' ? ev.type : (e.event ?? '')
      if (type === 'keepalive') continue
      if (await onEvent(t, type, ev)) return true
    }
    return false
  } finally {
    if (idle) clearTimeout(idle)
  }
}

function outcome(
  t: Turn,
  req: { context: ContextItem[]; instructions: string; model: string; resumable?: boolean }
): ChatOutcome {
  const f = t.finished!
  const last = req.context[req.context.length - 1]
  const used = (f.response.usage ?? {}) as Json
  const state: ChatState | undefined =
    // Never continued when its usage wasn't reported: what it holds isn't known.
    t.responseId && last && !f.usageMissing
      ? {
          provider: OPENAI_ID,
          model: req.model,
          lastKey: last.key,
          count: req.context.length,
          at: Date.now(),
          // Only a stored response (resumable replies on) can be continued by id.
          data: {
            responseId: t.responseId,
            instructions: hash(req.instructions),
            stored: !!req.resumable,
            // What the next request that continues it is billed for again.
            tokens: num(used.input_tokens) + num(used.output_tokens)
          }
        }
      : undefined
  return {
    status: f.status,
    ...(f.reason ? { reason: f.reason } : {}),
    toolCalls: f.toolCalls,
    usage: f.usage,
    ...(f.usageMissing ? { usageMissing: true, imageUsage: f.imageUsage } : {}),
    ...(state ? { state } : {})
  }
}

function asProviderError(err: unknown, reached: boolean): ProviderError {
  if (err instanceof ProviderError) return err
  if (err instanceof OpenAIError)
    return new ProviderError(err.info, err.reached || reached ? 'maybe' : 'no')
  return new ProviderError(
    transportError('network', (err as Error)?.message),
    reached ? 'maybe' : 'no'
  )
}

/** Continue a resumable response from the turn's cursor (stream), or read it whole once it's done. */
async function continueResponse(client: OpenAIClient, t: Turn): Promise<boolean> {
  const id = t.responseId!
  try {
    const { res, done } = await client.stream('GET', `/responses/${id}`, {
      query: [
        ['stream', 'true'],
        ['starting_after', String(t.cursor ?? 0)]
      ],
      signal: t.ctx.signal
    })
    if (res.body && (await readStream(t, res.body, done))) return true
  } catch (err) {
    if (t.ctx.signal.aborted) throw err
    // Fall through to reading it whole.
  }
  const resp = await client.request<Json>('GET', `/responses/${id}`, {
    signal: t.ctx.signal,
    maxBytes: 256 * 1024 * 1024
  })
  const status = String(resp.status ?? '')
  if (status === 'completed' || status === 'incomplete') {
    // The whole reply: the text may differ from what was saved while streaming.
    const text = outputItems(resp)
      .filter((i) => i.type === 'message')
      .flatMap((i) => (Array.isArray(i.content) ? (i.content as Json[]) : []))
      .filter((c) => c.type === 'output_text' && typeof c.text === 'string')
      .map((c) => c.text as string)
      .join('')
    if (text && text !== t.text) {
      t.ctx.emit({ type: 'text-replace', text })
      t.text = text
    }
    finish(
      t,
      resp,
      status as 'completed' | 'incomplete',
      status === 'incomplete'
        ? String(((resp.incomplete_details ?? {}) as Json).reason ?? '')
        : undefined
    )
    return true
  }
  if (status === 'failed')
    throw new ProviderError({ ...classifyResponseError(resp.error), terminal: true }, 'maybe')
  if (status === 'cancelled') throw new ProviderError(transportError('cancelled'), 'maybe')
  return false
}

/** Run a chat turn. */
export async function runChat(
  client: OpenAIClient,
  req: ChatRequest,
  ctx: ChatContext
): Promise<ChatOutcome> {
  const { body } = await buildBody(req)
  const t: Turn = {
    req,
    ctx,
    text: '',
    toolCalls: new Map(),
    images: new Set(),
    imageModel: req.nativeImage?.model
  }
  let reached = false
  try {
    const { res, done } = await client.stream('POST', '/responses', {
      body,
      signal: ctx.signal,
      timeoutMs: 120_000,
      // The final limits check, the last step before the POST (1.9.1).
      ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend } : {})
    })
    reached = true
    if (res.body && (await readStream(t, res.body, done))) return outcome(t, req)
  } catch (err) {
    if (!t.responseId || !req.resumable || ctx.signal.aborted) throw asProviderError(err, reached)
  }
  // The stream dropped before the end: a resumable reply picks up where it was.
  if (t.responseId && req.resumable) {
    for (let i = 0; i < RECONNECTS; i++) {
      if (ctx.signal.aborted) throw new ProviderError(transportError('cancelled'), 'maybe')
      try {
        if (await continueResponse(client, t)) return outcome(t, req)
      } catch (err) {
        if (err instanceof ProviderError) throw err
        if (ctx.signal.aborted) throw asProviderError(err, true)
      }
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)))
    }
  }
  throw new ProviderError(
    {
      ...transportError('network', 'the reply stopped before it ended'),
      ...(t.responseId && req.resumable
        ? {
            message:
              'The connection dropped. The reply is kept at OpenAI and continues when the connection is back (Retry).'
          }
        : {})
    },
    'maybe'
  )
}

/** How long a reply may wait "queued" at OpenAI before the card says so (1.7.2). */
export const QUEUED_NOTE_MS = 2 * 60_000

/**
 * Said on the card while OpenAI has kept a reply queued that long. Plain facts
 * only: OpenAI gives no time limit for a queued response, the app checks only
 * every few seconds, and it doesn't say whether a cancelled one is billed.
 */
export const QUEUED_NOTE =
  'Still queued at OpenAI after 2 minutes: it hasn’t started yet. You can keep waiting, or press Stop to cancel it there.'

/**
 * Pick up a turn after a restart. The response is read whole once it's done
 * (GET /responses/{id}, checked every few seconds while it's queued or in
 * progress), and its full text replaces what was saved while it streamed:
 * the saved text and the stream position can't be guaranteed to match after a
 * crash, so nothing is appended twice. Images already saved are recognised by
 * their item id (the app skips them).
 *
 * OpenAI documents no time limit for a queued response, so it's checked for
 * as long as it takes (the app never cancels it by itself). Queued for
 * QUEUED_NOTE_MS, the reply gets QUEUED_NOTE; it's taken off as soon as
 * OpenAI starts on it, or the reply ends (Stop too).
 */
export async function resumeChat(
  client: OpenAIClient,
  handle: JobHandle,
  req: ChatRequest,
  ctx: ChatContext,
  opts: { queuedNoteMs?: number } = {}
): Promise<ChatOutcome> {
  const t: Turn = {
    req,
    ctx,
    responseId: handle.id,
    text: '',
    toolCalls: new Map(),
    images: new Set(),
    imageModel:
      typeof handle.data?.imageModel === 'string' ? handle.data.imageModel : req.nativeImage?.model
  }
  const noteAfter = opts.queuedNoteMs ?? QUEUED_NOTE_MS
  let queuedSince: number | undefined
  // Taken off only if this run showed it (one from before a restart goes
  // when the reply is picked up, and every note like it when the reply ends).
  let shown = false
  const unnote = (): void => {
    if (shown) ctx.emit({ type: 'notice', text: QUEUED_NOTE, gone: true })
    shown = false
  }
  let wait = 2_000
  try {
    for (;;) {
      if (ctx.signal.aborted) throw new ProviderError(transportError('cancelled'), 'maybe')
      let resp: Json
      try {
        resp = await client.request<Json>('GET', `/responses/${handle.id}`, {
          signal: ctx.signal,
          maxBytes: 256 * 1024 * 1024
        })
      } catch (err) {
        throw asProviderError(err, true)
      }
      const status = String(resp.status ?? '')
      if (status === 'completed' || status === 'incomplete') return wholeResponse(t, req, ctx, resp)
      if (status === 'failed')
        throw new ProviderError({ ...classifyResponseError(resp.error), terminal: true }, 'maybe')
      if (status === 'cancelled') throw new ProviderError(transportError('cancelled'), 'maybe')
      if (status === 'queued') {
        queuedSince ??= Date.now()
        if (!shown && Date.now() - queuedSince >= noteAfter) {
          ctx.emit({ type: 'notice', text: QUEUED_NOTE, whileWorking: true })
          shown = true
        }
      } else {
        // OpenAI started on it: a result may be on its way, so the note goes.
        queuedSince = undefined
        unnote()
      }
      ctx.onProgress?.(null, status === 'queued' ? 'Queued at OpenAI' : 'Still working at OpenAI')
      await new Promise<void>((r) => {
        const timer = setTimeout(r, wait)
        ctx.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          r()
        })
      })
      wait = Math.min(15_000, Math.round(wait * 1.5))
    }
  } finally {
    unnote()
  }
}

/** A finished response, read whole: its text replaces what was saved, its images and tool calls are taken. */
function wholeResponse(t: Turn, req: ChatRequest, ctx: ChatContext, resp: Json): ChatOutcome {
  const status = resp.status === 'incomplete' ? 'incomplete' : 'completed'
  const text = outputItems(resp)
    .filter((i) => i.type === 'message')
    .flatMap((i) => (Array.isArray(i.content) ? (i.content as Json[]) : []))
    .filter((c) => c.type === 'output_text' && typeof c.text === 'string')
    .map((c) => c.text as string)
    .join('')
  ctx.emit({ type: 'text-replace', text })
  t.text = text
  finish(
    t,
    resp,
    status,
    status === 'incomplete'
      ? String(((resp.incomplete_details ?? {}) as Json).reason ?? '')
      : undefined
  )
  return outcome(t, req)
}

/**
 * A chat turn for a model that doesn't stream (GPT-5.5 Pro: its page doesn't
 * list streaming). With resumable replies it's sent in the background and
 * checked every few seconds until it's done (it can take minutes), exactly as
 * a reply is picked up after a restart; otherwise the answer comes whole.
 */
export async function runChatNoStream(
  client: OpenAIClient,
  req: ChatRequest,
  ctx: ChatContext
): Promise<ChatOutcome> {
  const { body } = await buildBody(req, Date.now(), { stream: false })
  const imageModel = req.nativeImage?.model
  let resp: Json
  try {
    resp = await client.request<Json>('POST', '/responses', {
      body,
      signal: ctx.signal,
      // Without background mode the answer arrives whole, which can take minutes.
      timeoutMs: req.resumable ? 120_000 : 30 * 60_000,
      maxBytes: 256 * 1024 * 1024,
      // The final limits check, the last step before the POST (1.9.1).
      ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend } : {})
    })
  } catch (err) {
    throw asProviderError(err, false)
  }
  const id = typeof resp.id === 'string' ? resp.id : undefined
  const handle: JobHandle | undefined = id
    ? {
        provider: OPENAI_ID,
        op: 'chat',
        id,
        cursor: '0',
        data: { ...(imageModel ? { imageModel } : {}), stored: !!req.resumable }
      }
    : undefined
  if (handle && req.resumable) {
    await ctx.onJob(handle)
    return resumeChat(client, handle, req, ctx)
  }
  const t: Turn = {
    req,
    ctx,
    ...(id ? { responseId: id } : {}),
    text: '',
    toolCalls: new Map(),
    images: new Set(),
    imageModel
  }
  const status = String(resp.status ?? '')
  if (status === 'completed' || status === 'incomplete') return wholeResponse(t, req, ctx, resp)
  throw new ProviderError({ ...classifyResponseError(resp.error), terminal: true }, 'maybe')
}

/**
 * A response that ended early, read back by its id (GET /responses/{id}): the
 * cancel reference's example returns "usage": null, so its cost is taken only
 * when OpenAI reports it, and only when it reports what any image it started cost
 * (the image tool's usage "can be omitted"): otherwise null, and what's held
 * for it is counted (ChatOps.settlesHeld). A response OpenAI doesn't keep (store: false) can't be read.
 */
export async function endedChat(
  client: OpenAIClient,
  handle: JobHandle,
  model: string
): Promise<EndedChat | null> {
  if (handle.data?.stored === false) return null
  let resp: Json
  try {
    resp = await client.request<Json>('GET', `/responses/${handle.id}`, {
      timeoutMs: 15_000,
      maxBytes: 256 * 1024 * 1024
    })
  } catch (err) {
    // Not kept there (an entry from before `stored` was written down): it can't say.
    if (err instanceof OpenAIError && err.info.kind === 'not_found') return null
    throw err
  }
  const status = String(resp.status ?? '')
  if (status === 'queued' || status === 'in_progress') return { running: true }
  const calls = outputItems(resp).filter((i) => i.type === 'image_generation_call')
  const imageModel =
    typeof handle.data?.imageModel === 'string' ? handle.data.imageModel : undefined
  const lines = responseUsage(resp, model, imageModel)
  const imageUsage = lines.filter((l) => l.category === 'image')
  let usage: UsageLine[] | null = usageReported(resp) ? lines : null
  // Any image call (one cancelled part-way, or with only a partial image, too)
  // may have cost something: usage without the image tool's isn't the whole cost.
  if (calls.length && !imageUsage.length) usage = null
  // The images it finished (a completed call has its result), as the stream sends them.
  const images: Extract<ChatEvent, { type: 'image-done' }>[] = []
  for (const c of calls) {
    if (typeof c.id !== 'string' || typeof c.result !== 'string' || !c.result) continue
    if (c.status === 'failed') continue
    images.push({
      type: 'image-done',
      key: c.id,
      image: decodeImage(c.result, typeof c.output_format === 'string' ? c.output_format : 'png'),
      model: { provider: OPENAI_ID, model: imageModel ?? 'unknown' },
      ...(typeof c.revised_prompt === 'string' ? { revisedPrompt: c.revised_prompt } : {}),
      ...(typeof c.size === 'string' ? { size: c.size } : {}),
      ...(typeof c.quality === 'string' ? { quality: c.quality } : {}),
      ...(typeof c.background === 'string' ? { background: c.background } : {}),
      ...(c.action === 'edit' || c.action === 'generate' ? { action: c.action } : {}),
      nativeId: c.id
    })
  }
  return {
    running: false,
    usage,
    image: calls.length > 0,
    ...(images.length ? { images, imageUsage } : {})
  }
}

/** POST /responses/{id}/cancel (background responses only; cancelling twice is fine). */
export async function cancelChat(client: OpenAIClient, handle: JobHandle): Promise<void> {
  await client.request('POST', `/responses/${handle.id}/cancel`, { timeoutMs: 15_000 })
}

/** The image model family, for the 2.6-in-the-tool check. */
export function isTwoSix(model: string): boolean {
  return familyOf(model).startsWith('gpt-image-2.6')
}
