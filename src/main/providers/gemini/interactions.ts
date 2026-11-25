// Chat and images through the Interactions API (POST /v1beta/interactions),
// always with `store: false`: Google keeps nothing for later turns, and the
// app sends the whole conversation from its own copy each time (approved
// 2026-11-24). Checked against https://aistudio.google.com/docs on 2026-11-24:
//   - interactions-overview.md (store, data retention)
//   - streaming.md (SSE events: interaction.created, step.start/delta/stop,
//     interaction.completed, error)
//   - function-calling.md (stateless function calling: the model's steps go
//     back "exactly as received", then a function_result step)
//   - thinking.md (stateless mode: "You MUST always resend all thought blocks
//     exactly as they were received"; when switching models, still resend
//     them)
//   - image-generation.md and the reference's ResponseFormat (images)
//
// The model's own steps (thoughts with their signatures, its text, its
// function calls) are kept in the chat's provider note (ChatState.data), keyed
// by the app's context item they belong to, and sent back with that item.
// Turns without them (another provider's, or older than the note) go as plain
// text: their tool calls and results as text too, so no step is sent that
// would need a signature Google never gave.

import type { UsageLine } from '@shared/providers/types'
import { usage } from '@shared/pricing'
import { parseSse } from '../../net/sse'
import { imageLine, pixelsToSend } from '../context-images'
import {
  ProviderError,
  type ChatContext,
  type ChatOutcome,
  type ChatRequest,
  type ChatState,
  type ContextImage,
  type ContextItem,
  type ImageContext,
  type ImageOutcome,
  type ImageRequest,
  type ResultRef,
  type ToolDef
} from '../types'
import {
  chatRow,
  GEMINI_ID,
  imageSizeToSend,
  imageThinkingToSend,
  ratioToSend,
  REQUEST_LIMIT_BYTES
} from './capabilities'
import type { GeminiClient } from './client'
import { geminiError } from './errors'

type Json = Record<string, unknown>

/** Images sent as pixels when the context is rebuilt (older ones as a text line), as for OpenAI. */
const NEWEST_IMAGES = 3
/** The provider note's steps kept at most (older items' steps are dropped; they go as text). */
const NOTE_MAX_BYTES = 4 * 1024 * 1024
/** Room left in a request for its text and steps when images are counted against the 20 MB. */
const TEXT_ROOM_BYTES = 1024 * 1024
/** Nothing at all on the stream for this long: it's treated as dropped. */
const IDLE_MS = 120_000

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

// ─── The provider note (the model's own steps) ──────────────────────────

interface NoteData {
  /** The model's steps, by the context item (assistant) they belong to. */
  steps: Record<string, Json[]>
  /** The last turn's steps: they belong to the assistant item right after `after`. */
  pending?: { after: string; steps: Json[] }
}

function noteOf(state: ChatState | undefined): NoteData {
  if (!state || state.provider !== GEMINI_ID) return { steps: {} }
  const d = state.data as Partial<NoteData>
  const steps =
    d.steps && typeof d.steps === 'object' ? { ...(d.steps as Record<string, Json[]>) } : {}
  return {
    steps,
    ...(d.pending && typeof d.pending.after === 'string' && Array.isArray(d.pending.steps)
      ? { pending: d.pending }
      : {})
  }
}

/** The steps known for each item of this context (the last turn's put under its item). */
export function knownSteps(
  state: ChatState | undefined,
  items: ContextItem[]
): Record<string, Json[]> {
  const note = noteOf(state)
  const keys = new Set(items.map((i) => i.key))
  const out: Record<string, Json[]> = {}
  for (const [k, v] of Object.entries(note.steps)) if (keys.has(k) && Array.isArray(v)) out[k] = v
  if (note.pending) {
    const at = items.findIndex((i) => i.key === note.pending!.after)
    const next = at >= 0 ? items[at + 1] : undefined
    if (next?.role === 'assistant' && !out[next.key]) out[next.key] = note.pending.steps
  }
  return out
}

/** The note after this turn: what's known, plus this turn's steps (pending their item's key). */
function nextNote(
  model: string,
  items: ContextItem[],
  known: Record<string, Json[]>,
  turn: Json[]
): ChatState {
  const steps: Record<string, Json[]> = {}
  // Newest first, until the size cap: older items' steps are dropped (they go as text).
  let size = JSON.stringify(turn).length
  for (const it of [...items].reverse()) {
    const s = known[it.key]
    if (!s) continue
    const n = JSON.stringify(s).length
    if (size + n > NOTE_MAX_BYTES) break
    size += n
    steps[it.key] = s
  }
  const last = items[items.length - 1]
  return {
    provider: GEMINI_ID,
    model,
    lastKey: last?.key ?? '',
    count: items.length,
    at: Date.now(),
    data: { steps, ...(last ? { pending: { after: last.key, steps: turn } } : {}) }
  }
}

// ─── The app's copy of the conversation → Interactions input steps ──────

const textPart = (text: string): Json => ({ type: 'text', text })

/** An image as an Interactions content part (base64, inline). */
function imagePart(mime: string, data: string): Json {
  return { type: 'image', mime_type: mime, data }
}

/**
 * The conversation as `input` steps. `budget`: bytes the images may take in
 * all (the 20 MB request limit, less room for text); older images that don't
 * fit go as a text line. The message being answered and tool results always
 * go as pixels (or the request is refused when they alone don't fit).
 */
export async function toInput(
  items: ContextItem[],
  known: Record<string, Json[]>,
  budget = REQUEST_LIMIT_BYTES - TEXT_ROOM_BYTES
): Promise<Json[]> {
  const pixels = pixelsToSend(items, NEWEST_IMAGES, (i) => !!known[i.key])
  // Tool results' images always go (the model asked for them), like OpenAI's.
  const must = new Set<ContextImage>()
  const lastUser = [...items].reverse().find((i) => i.role === 'user')
  for (const img of lastUser?.images ?? []) if (pixels.has(img)) must.add(img)
  for (const it of items)
    if (it.role === 'tool') for (const img of it.images) if (!img.withheld) must.add(img)
  // Load what goes, newest first, until the budget is used.
  const data = new Map<ContextImage, string>()
  let used = 0
  const order = items.flatMap((i) => i.images).reverse()
  for (const img of order) {
    if (!must.has(img)) continue
    const d = b64(await img.load())
    used += d.length
    data.set(img, d)
  }
  if (used > budget)
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: 'Too much for one request',
        message:
          'The images in this message are over Google’s 20 MB request limit. Send fewer or smaller images.',
        retryable: false
      },
      'no'
    )
  for (const img of order) {
    if (data.has(img) || !pixels.has(img)) continue
    const d = b64(await img.load())
    if (used + d.length > budget) continue
    used += d.length
    data.set(img, d)
  }
  const shown = (img: ContextImage, who: 'you' | 'the user'): Json[] => {
    const d = data.get(img)
    if (!d) return [textPart(imageLine(img, who))]
    return [
      ...(img.facts || who === 'you' ? [textPart(imageLine(img, who))] : []),
      imagePart(img.mime, d)
    ]
  }
  const out: Json[] = []
  /** Calls whose steps go as Google's own function_call steps (their results go as function_result). */
  const native = new Set<string>()
  const names = new Map<string, string>()
  for (const it of items) {
    if (it.role === 'user') {
      const content: Json[] = [textPart(it.text || ' ')]
      for (const img of it.images) content.push(...shown(img, 'the user'))
      out.push({ type: 'user_input', content })
    } else if (it.role === 'assistant') {
      const steps = known[it.key]
      for (const c of it.toolCalls) names.set(c.id, c.name)
      if (steps) {
        out.push(...steps)
        for (const s of steps)
          if (s.type === 'function_call' && typeof s.id === 'string') native.add(s.id)
      } else {
        const lines = [
          it.text,
          ...it.toolCalls.map((c) => `[You called ${c.name} with ${JSON.stringify(c.args ?? {})}]`)
        ].filter(Boolean)
        if (lines.length) out.push({ type: 'model_output', content: [textPart(lines.join('\n'))] })
      }
      // Images it made (another provider's own image tool): shown again as the user's.
      if (it.images.length) {
        const content: Json[] = []
        for (const img of it.images) content.push(...shown(img, 'you'))
        out.push({ type: 'user_input', content })
      }
    } else {
      const parts: Json[] = [textPart(it.output || 'Done.')]
      for (const img of it.images) parts.push(...shown(img, 'you'))
      if (native.has(it.callId))
        out.push({ type: 'function_result', name: it.name, call_id: it.callId, result: parts })
      else
        out.push({
          type: 'user_input',
          content: [textPart(`[Result of ${names.get(it.callId) ?? it.name}]`), ...parts]
        })
    }
  }
  return out
}

// ─── Tools: the app's JSON Schemas in the subset Gemini takes ───────────

/**
 * The app's tool schemas are written for strict mode (every field required,
 * optional ones nullable through `type: [T, "null"]`). Gemini takes "a subset
 * of JSON Schema", so a nullable field becomes an optional one of its type
 * (and `null` leaves its enum), and `additionalProperties` is left out. What
 * the model leaves out comes back as null (fillNulls), as strict mode would.
 */
export function geminiSchema(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(geminiSchema)
  if (!s || typeof s !== 'object') return s
  const o = s as Json
  const out: Json = {}
  const nullable = new Set<string>()
  for (const [k, v] of Object.entries(o)) {
    if (k === 'additionalProperties' || k === 'strict' || k === '$schema') continue
    if (k === 'type' && Array.isArray(v)) {
      const t = v.filter((x) => x !== 'null')
      out.type = t.length === 1 ? t[0] : t
      continue
    }
    if (k === 'enum' && Array.isArray(v)) {
      out.enum = v.filter((x) => x !== null)
      continue
    }
    if (k === 'properties' && v && typeof v === 'object') {
      const props: Json = {}
      for (const [pk, pv] of Object.entries(v as Json)) {
        props[pk] = geminiSchema(pv)
        const t = (pv as Json | null)?.type
        if (Array.isArray(t) && t.includes('null')) nullable.add(pk)
      }
      out.properties = props
      continue
    }
    out[k] = geminiSchema(v)
  }
  if (Array.isArray(o.required)) out.required = o.required.filter((r) => !nullable.has(String(r)))
  return out
}

/** Arguments with every nullable field the model left out filled in as null (as strict mode sends them). */
export function fillNulls(args: unknown, schema: unknown): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  const s = schema as Json | null
  const props = s?.properties as Record<string, Json> | undefined
  if (!props) return args
  const out: Json = { ...(args as Json) }
  for (const [k, p] of Object.entries(props)) {
    const t = p?.type
    if (!(k in out) && Array.isArray(t) && t.includes('null')) out[k] = null
    else if (k in out && p && typeof p === 'object') out[k] = fillNulls(out[k], p)
  }
  return out
}

function toolsOf(tools: ToolDef[]): Json[] {
  return tools.map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: geminiSchema(t.parameters)
  }))
}

// ─── Usage ──────────────────────────────────────────────────────────────

interface GeminiUsage {
  total_input_tokens?: number
  total_cached_tokens?: number
  total_output_tokens?: number
  total_thought_tokens?: number
  total_tool_use_tokens?: number
  input_tokens_by_modality?: { modality?: string; tokens?: number }[]
  output_tokens_by_modality?: { modality?: string; tokens?: number }[]
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

function byModality(list: GeminiUsage['input_tokens_by_modality'], modality: string): number {
  return (list ?? [])
    .filter((m) => String(m?.modality ?? '').toLowerCase() === modality)
    .reduce((s, m) => s + num(m?.tokens), 0)
}

/**
 * A chat turn's usage. Every input token is priced as input (whether cached
 * input is part of total_input_tokens isn't documented, so the cached price
 * is never assumed: it never counts low); thinking is billed as output.
 */
export function chatUsage(model: string, u: GeminiUsage | undefined): UsageLine[] {
  const input = num(u?.total_input_tokens) + num(u?.total_tool_use_tokens)
  return usage(
    'chat',
    { provider: GEMINI_ID, model },
    {
      input_token: input,
      output_token: num(u?.total_output_tokens) + num(u?.total_thought_tokens)
    },
    input
  )
}

/** An image request's usage: image tokens apart from text and thinking (each at its own price). */
export function imageUsage(
  model: string,
  u: GeminiUsage | undefined,
  gotImage: boolean
): UsageLine[] {
  const input = num(u?.total_input_tokens) + num(u?.total_tool_use_tokens)
  const imageIn = Math.min(input, byModality(u?.input_tokens_by_modality, 'image'))
  const out = num(u?.total_output_tokens)
  const listed = byModality(u?.output_tokens_by_modality, 'image')
  // No breakdown: all output is counted at the image price (the higher one), never low.
  const imageOut = u?.output_tokens_by_modality?.length ? Math.min(out, listed) : gotImage ? out : 0
  return usage(
    'image',
    { provider: GEMINI_ID, model },
    {
      image_text_input_token: input - imageIn,
      image_input_token: imageIn,
      image_output_token: imageOut,
      output_token: out - imageOut + num(u?.total_thought_tokens)
    }
  )
}

// ─── Chat ───────────────────────────────────────────────────────────────

/** The thinking level to send: one the model's row lists (else nothing). */
function levelToSend(model: string, effort: string | undefined): string | undefined {
  const r = chatRow(model)
  return r && effort && r.levels.includes(effort) ? effort : undefined
}

export async function runChat(
  client: GeminiClient,
  req: ChatRequest,
  ctx: ChatContext
): Promise<ChatOutcome> {
  const known = knownSteps(req.state, req.context)
  const input = await toInput(req.context, known)
  const level = levelToSend(req.model, req.reasoningEffort)
  const generation: Json = {
    ...(level ? { thinking_level: level } : {}),
    ...(req.maxOutputTokens ? { max_output_tokens: req.maxOutputTokens } : {})
  }
  const body: Json = {
    model: req.model,
    store: false,
    stream: true,
    input,
    ...(req.instructions ? { system_instruction: req.instructions } : {}),
    ...(req.tools.length ? { tools: toolsOf(req.tools) } : {}),
    ...(req.toolChoice
      ? { tool_choice: { allowed_tools: { mode: 'any', tools: [req.toolChoice] } } }
      : {}),
    ...(Object.keys(generation).length ? { generation_config: generation } : {})
  }
  const { res, done } = await client.stream('/interactions', {
    body,
    signal: ctx.signal,
    timeoutMs: 120_000
  })
  const steps: Json[] = []
  const args = new Map<number, string>()
  let status = ''
  let u: GeminiUsage | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  const poke = (): void => {
    if (idle) clearTimeout(idle)
    idle = setTimeout(done, IDLE_MS)
  }
  poke()
  try {
    if (res.body)
      for await (const e of parseSse(res.body)) {
        poke()
        let d: Json
        try {
          d = JSON.parse(e.data || '{}') as Json
        } catch {
          continue
        }
        const type = String(d.event_type ?? e.event ?? '')
        const index = typeof d.index === 'number' ? d.index : -1
        if (type === 'step.start' && index >= 0 && d.step && typeof d.step === 'object') {
          const step = { ...(d.step as Json) }
          if (step.type === 'model_output' && !Array.isArray(step.content)) step.content = []
          steps[index] = step
        } else if (type === 'step.delta' && index >= 0 && d.delta && typeof d.delta === 'object') {
          const delta = d.delta as Json
          const step = (steps[index] ??= { type: 'model_output', content: [] })
          if (delta.type === 'text' && typeof delta.text === 'string') {
            const content = (step.content as Json[]) ?? (step.content = [])
            const lastPart = content[content.length - 1]
            if (lastPart?.type === 'text') lastPart.text = String(lastPart.text ?? '') + delta.text
            else content.push(textPart(delta.text))
            ctx.emit({ type: 'text', delta: delta.text })
          } else if (delta.type === 'thought_signature' && typeof delta.signature === 'string') {
            step.signature = delta.signature
          } else if (delta.type === 'thought_summary' && delta.content) {
            ;((step.summary as Json[] | undefined) ?? (step.summary = [])).push(
              delta.content as Json
            )
          } else if (delta.type === 'arguments_delta' && typeof delta.arguments === 'string') {
            args.set(index, (args.get(index) ?? '') + delta.arguments)
          }
        } else if (type === 'step.stop' && index >= 0) {
          const step = steps[index]
          if (step?.type === 'function_call' && args.has(index)) {
            try {
              step.arguments = JSON.parse(args.get(index) || '{}') as unknown
            } catch {
              step.arguments = null
            }
          }
        } else if (type === 'interaction.completed') {
          const it = (d.interaction ?? {}) as Json
          status = String(it.status ?? 'completed')
          u = it.usage as GeminiUsage | undefined
        } else if (type === 'error') {
          const err = (d.error ?? {}) as Json
          throw new ProviderError(
            geminiError(
              typeof err.code === 'string' ? err.code : undefined,
              typeof err.message === 'string' ? err.message : undefined
            ),
            'maybe'
          )
        }
      }
  } catch (err) {
    if (err instanceof ProviderError) throw err
    throw new ProviderError(
      ctx.signal.aborted
        ? { kind: 'cancelled', title: 'Stopped', message: 'The reply was stopped.' }
        : {
            kind: 'network',
            title: 'The reply was cut off',
            message: String((err as Error)?.message ?? err),
            retryable: true
          },
      'maybe'
    )
  } finally {
    if (idle) clearTimeout(idle)
  }
  if (ctx.signal.aborted)
    throw new ProviderError(
      { kind: 'cancelled', title: 'Stopped', message: 'The reply was stopped.' },
      'maybe'
    )
  if (!status)
    throw new ProviderError(
      {
        kind: 'network',
        title: 'The reply was cut off',
        message: 'Google’s stream ended early.',
        retryable: true
      },
      'maybe'
    )
  if (status === 'failed' || status === 'cancelled')
    throw new ProviderError(
      status === 'cancelled'
        ? { kind: 'cancelled', title: 'Cancelled', message: 'Google cancelled the reply.' }
        : {
            kind: 'server',
            title: 'Google had a problem',
            message: 'The reply failed at Google.',
            retryable: true
          },
      'maybe'
    )
  const turn = steps.filter(Boolean)
  const defs = new Map(req.tools.map((t) => [t.name, t.parameters]))
  const toolCalls = turn
    .filter((s) => s.type === 'function_call')
    .map((s) => ({
      id: String(s.id ?? ''),
      name: String(s.name ?? ''),
      args: s.arguments === null ? null : fillNulls(s.arguments ?? {}, defs.get(String(s.name)))
    }))
  return {
    status: status === 'incomplete' ? 'incomplete' : 'completed',
    ...(status === 'incomplete' ? { reason: 'max_output_tokens' } : {}),
    toolCalls,
    usage: chatUsage(req.model, u),
    state: nextNote(req.model, req.context, known, turn)
  }
}

// ─── Images ─────────────────────────────────────────────────────────────

/** One picture: a request of its own (Google doesn't promise a number of images per request). */
async function oneImage(
  client: GeminiClient,
  req: ImageRequest,
  inputs: Json[],
  ctx: ImageContext
): Promise<{ result: ResultRef | null; usage: UsageLine[]; text: string }> {
  const ratio = ratioToSend(req.model, req.options.size)
  const size = imageSizeToSend(req.model, req.options.extras.image_size)
  const level = imageThinkingToSend(req.model, req.options.extras.thinking_level)
  const format: Json = {
    type: 'image',
    ...(ratio ? { aspect_ratio: ratio } : {}),
    ...(size ? { image_size: size } : {}),
    ...(req.options.format === 'jpeg' ? { mime_type: 'image/jpeg' } : {})
  }
  const body: Json = {
    model: req.model,
    store: false,
    input: [{ type: 'user_input', content: [textPart(req.prompt), ...inputs] }],
    response_format: format,
    ...(level ? { generation_config: { thinking_level: level } } : {})
  }
  const it = await client.request<Json>('POST', '/interactions', {
    body,
    signal: ctx.signal,
    timeoutMs: 300_000,
    maxBytes: 96 * 1024 * 1024
  })
  const status = String(it?.status ?? '')
  const steps = Array.isArray(it?.steps) ? (it.steps as Json[]) : []
  let image: { mime: string; data: string } | null = null
  const text: string[] = []
  for (const s of steps) {
    if (s.type !== 'model_output' || !Array.isArray(s.content)) continue
    for (const c of s.content as Json[]) {
      if (c.type === 'image' && typeof c.data === 'string')
        image = { mime: typeof c.mime_type === 'string' ? c.mime_type : 'image/png', data: c.data }
      // A result URI is never downloaded in 9a (the allow-list has no Google storage host).
      else if (c.type === 'text' && typeof c.text === 'string') text.push(c.text)
    }
  }
  const lines = imageUsage(req.model, it?.usage as GeminiUsage | undefined, !!image)
  if (status === 'failed')
    throw new ProviderError(
      {
        kind: 'server',
        title: 'Google had a problem',
        message: 'The image failed at Google.',
        retryable: true
      },
      'maybe'
    )
  return {
    result: image
      ? {
          kind: 'bytes',
          image: { mime: image.mime, bytes: new Uint8Array(Buffer.from(image.data, 'base64')) }
        }
      : null,
    usage: lines,
    text: text.join('\n').trim()
  }
}

export async function runImages(
  client: GeminiClient,
  req: ImageRequest,
  ctx: ImageContext
): Promise<ImageOutcome> {
  // The input images, inline; together they must fit in one 20 MB request.
  const inputs: Json[] = []
  let bytes = 0
  for (const img of req.inputs) {
    const d = b64(await img.load())
    bytes += d.length
    inputs.push(imagePart(img.mime, d))
  }
  if (bytes > REQUEST_LIMIT_BYTES - TEXT_ROOM_BYTES)
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: 'Too much for one request',
        message: 'These images are over Google’s 20 MB request limit. Use fewer or smaller images.',
        retryable: false
      },
      'no'
    )
  const results: ResultRef[] = []
  const lines: UsageLine[] = []
  const notices: string[] = []
  const missing: string[] = []
  const count = Math.max(1, Math.min(4, req.options.count))
  for (let i = 0; i < count; i++) {
    if (ctx.signal.aborted && results.length) break
    let one: Awaited<ReturnType<typeof oneImage>>
    try {
      one = await oneImage(client, req, inputs, ctx)
    } catch (err) {
      // The pictures already made are kept (and paid for); the error says why the rest weren't.
      if (results.length && err instanceof ProviderError) {
        notices.push(
          `${count - results.length} of ${count} images weren’t made: ${err.info.message}`
        )
        break
      }
      throw err
    }
    lines.push(...one.usage)
    if (one.result) {
      results.push(one.result)
      if (one.text) notices.push(one.text.slice(0, 500))
    } else
      missing.push(
        one.text
          ? `Google’s model said: “${one.text.slice(0, 300)}”`
          : 'Google returned no picture for it.'
      )
  }
  // None at all: the hold stays (maybe charged), and the error says what Google said.
  if (!results.length)
    throw new ProviderError(
      {
        ...geminiError('no_image', undefined),
        ...(missing.length ? { message: `No image came back. ${missing[missing.length - 1]}` } : {})
      },
      'maybe'
    )
  if (missing.length)
    notices.push(
      `${missing.length} of ${count} images didn’t come back (${missing[missing.length - 1]})`
    )
  return { results, usage: lines, ...(notices.length ? { notices } : {}) }
}
