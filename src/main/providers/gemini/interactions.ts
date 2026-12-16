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
import { imageLine, noteImagesNotSent, pixelsToSend } from '../context-images'
import { fileText, loadFile } from '../context-files'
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
  imageBackgroundToSend,
  imageMimeToSend,
  imageSizeToSend,
  imageThinkingToSend,
  ratioToSend,
  REQUEST_LIMIT_BYTES
} from './capabilities'
import type { GeminiClient } from './client'
import { geminiError } from './errors'
import { decodeBase64Strict, PART_PREFIX, unreadableAnswer } from './reply-stream'
import { imageRequestBytes } from '@shared/upscale'

export type Json = Record<string, unknown>

/** Images sent as pixels when the context is rebuilt (older ones as a text line), as for OpenAI. */
const NEWEST_IMAGES = 3
/** The provider note's steps kept at most (older items' steps are dropped; they go as text). */
const NOTE_MAX_BYTES = 4 * 1024 * 1024
/** Room left in a request for its text and steps when images are counted against the 20 MB. */
const TEXT_ROOM_BYTES = 1024 * 1024
/** Nothing at all on the stream for this long: it's treated as dropped. */
const IDLE_MS = 120_000

export function b64(bytes: Uint8Array): string {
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

/**
 * The rounds of the reply under way in this request: the items after the
 * message being answered (`${replyId}#${round}` and their tool results), and
 * that reply's message id (null in its first round).
 */
function replyRounds(items: ContextItem[]): { id: string | null; from: number } {
  let lastUser = -1
  for (let i = items.length - 1; i >= 0; i--)
    if (items[i].role === 'user') {
      lastUser = i
      break
    }
  const next = items[lastUser + 1]
  const id = next?.role === 'assistant' && next.key.includes('#') ? next.key.split('#')[0] : null
  return { id, from: lastUser + 1 }
}

/**
 * A reply's whole transcript: each round's own steps (signed thoughts, text,
 * function calls) and the function_result the app sent for each call, as
 * text (the reply's images go with it as images, like any reply's). When the
 * app rebuilds the conversation next turn, the reply is one item under its
 * message id: this goes back in its place, so Google gets the history it
 * requires in stateless mode.
 */
function transcriptOf(items: ContextItem[], from: number, known: Record<string, Json[]>): Json[] {
  const out: Json[] = []
  for (const it of items.slice(from)) {
    if (it.role === 'assistant')
      out.push(
        ...(known[it.key] ??
          (it.text ? [{ type: 'model_output', content: [textPart(it.text)] }] : []))
      )
    else if (it.role === 'tool')
      out.push({
        type: 'function_result',
        name: it.name,
        call_id: it.callId,
        result: [textPart(it.output || 'Done.')]
      })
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
  // The reply under way (after the app's tools ran): its transcript so far,
  // under its message id (first, so the size cap never drops it).
  const reply = replyRounds(items)
  if (reply.id) steps[reply.id] = [...transcriptOf(items, reply.from, known), ...turn]
  // Newest first, until the size cap: older items' steps are dropped (they go as text).
  let size = JSON.stringify(turn).length + (reply.id ? JSON.stringify(steps[reply.id]).length : 0)
  for (const it of [...items].reverse()) {
    const s = known[it.key]
    if (!s || steps[it.key]) continue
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
    data: { steps, ...(last ? { pending: { after: last.key, steps: turn } } : {}) },
    // Keyed by the app's own items, so it still applies after the app's tools ran.
    keepAfterTools: true
  }
}

/**
 * The note for a reply that ends right after the app's tools ran (1.8.3):
 * its whole transcript, each function_call with the function_result the app
 * gave it (a refusal too), with no new turn. Google needs every call it's
 * sent back paired with its result (stateless mode).
 */
export function noteAfterTools(req: ChatRequest): ChatState {
  return nextNote(req.model, req.context, knownSteps(req.state, req.context), [])
}

// ─── The app's copy of the conversation → Interactions input steps ──────

export const textPart = (text: string): Json => ({ type: 'text', text })

/**
 * A PDF as an Interactions document block (base64, inline). Plain text isn't
 * one of DocumentContent's mime_type values, so text files go as text parts
 * (create-interaction reference, checked 2026-11-30).
 */
export function pdfPart(bytes: Uint8Array): Json {
  return { type: 'document', data: b64(bytes), mime_type: 'application/pdf' }
}

/** An image as an Interactions content part (base64, inline). */
export function imagePart(mime: string, data: string): Json {
  return { type: 'image', mime_type: mime, data }
}

/**
 * An older image that may be left out to make room (fitRequest): its part,
 * and the text line that takes its place (null: its line is already there).
 */
export interface Drop {
  part: Json
  line: Json | null
}

/**
 * The conversation as `input` steps. `budget`: bytes the images may take in
 * all (the 20 MB request limit, less room for text); older images that don't
 * fit go as a text line. The message being answered and tool results always
 * go as pixels (or the request is refused when they alone don't fit).
 * `drops`: collects the older images sent as pixels, oldest first.
 */
export async function toInput(
  items: ContextItem[],
  known: Record<string, Json[]>,
  budget = REQUEST_LIMIT_BYTES - TEXT_ROOM_BYTES,
  drops?: Drop[],
  /** The model can't read images (a new chat model without "Sees images", 1.9.0): text lines only. */
  textOnly = false
): Promise<Json[]> {
  const pixels = textOnly
    ? new Set<ContextImage>()
    : pixelsToSend(items, NEWEST_IMAGES, (i) => !!known[i.key])
  // Every image the privacy rules let go at all (no newest-N limit): a tool
  // result's images are always sent, but only these.
  const allowed = textOnly ? new Set<ContextImage>() : pixelsToSend(items, Number.MAX_SAFE_INTEGER)
  // Tool results' images always go (the model asked for them), like OpenAI's.
  const must = new Set<ContextImage>()
  const lastUser = [...items].reverse().find((i) => i.role === 'user')
  for (const img of lastUser?.images ?? []) if (pixels.has(img)) must.add(img)
  for (const it of items)
    if (it.role === 'tool') for (const img of it.images) if (allowed.has(img)) must.add(img)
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
    const lined = !!img.facts || who === 'you'
    const part = imagePart(img.mime, d)
    if (!must.has(img)) drops?.push({ part, line: lined ? null : textPart(imageLine(img, who)) })
    return [...(lined ? [textPart(imageLine(img, who))] : []), part]
  }
  const out: Json[] = []
  /** Calls whose steps go as Google's own function_call steps (their results go as function_result). */
  const native = new Set<string>()
  const names = new Map<string, string>()
  for (const it of items) {
    if (it.role === 'user') {
      const content: Json[] = [textPart(it.text || ' ')]
      // Files you attached (Phase 11): always sent (they count toward the 20 MB).
      for (const f of it.files ?? [])
        content.push(f.kind === 'text' ? textPart(await fileText(f)) : pdfPart(await loadFile(f)))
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

/** A request body's size as sent (UTF-8 JSON). */
export function bodyBytes(body: unknown): number {
  return Buffer.byteLength(JSON.stringify(body), 'utf8')
}

export const tooBig = (): ProviderError =>
  new ProviderError(
    {
      kind: 'bad_request',
      title: 'Too much for one request',
      message:
        'This request is over Google’s 20 MB limit (its images, files, the conversation and its steps together). Send fewer or smaller images, or start a new chat (every file goes with every message).',
      retryable: false
    },
    'no'
  )

/**
 * A chat request that fits Google's 20 MB limit as a whole: built once, then
 * older images are left out whole, oldest first (each for its text line),
 * measured by the body's real serialized size after each, until it fits.
 * Files, the message being answered and tool results always go; when they
 * alone don't fit, it's refused before anything is sent.
 */
export async function fitRequest(
  build: (drops: Drop[]) => Promise<Json>,
  limit = REQUEST_LIMIT_BYTES
): Promise<Json> {
  const drops: Drop[] = []
  const body = await build(drops)
  while (bodyBytes(body) > limit) {
    const d = drops.shift()
    if (!d) throw tooBig()
    for (const step of (body.input as Json[] | undefined) ?? [])
      for (const key of ['content', 'result'] as const) {
        const parts = step[key]
        const at = Array.isArray(parts) ? parts.indexOf(d.part) : -1
        if (at >= 0) (parts as Json[]).splice(at, 1, ...(d.line ? [d.line] : []))
      }
  }
  return body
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

export interface GeminiUsage {
  total_input_tokens?: number
  total_cached_tokens?: number
  total_output_tokens?: number
  total_thought_tokens?: number
  total_tool_use_tokens?: number
  input_tokens_by_modality?: { modality?: string; tokens?: number }[]
  output_tokens_by_modality?: { modality?: string; tokens?: number }[]
}

export const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0

export function byModality(
  list: GeminiUsage['input_tokens_by_modality'],
  modality: string
): number {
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
  const level = levelToSend(req.model, req.reasoningEffort)
  const generation: Json = {
    ...(level ? { thinking_level: level } : {}),
    ...(req.maxOutputTokens ? { max_output_tokens: req.maxOutputTokens } : {})
  }
  const make = (input: Json[]): Json => ({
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
  })
  noteImagesNotSent(req, (e) => ctx.emit(e))
  const body = await fitRequest((drops) =>
    toInput(req.context, known, Number.MAX_SAFE_INTEGER, drops, !!req.textOnly).then(make)
  )
  const { res, done } = await client.stream('/interactions', {
    body,
    signal: ctx.signal,
    timeoutMs: 120_000,
    // The final limits check, the last step before the POST (1.9.1).
    ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend } : {})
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

/**
 * The biggest image answer read (1.10.0; 96 MB before): an 8K PNG with a
 * transparent background can be about 200 MB, about 270 MB as base64 in the
 * answer. The same limit as OpenAI's image answers. The answer is read as it
 * arrives with each picture decoded on the way (client.requestDecoding), so
 * the main process holds about the pictures' own size, not their base64
 * text and a parsed copy of it too.
 */
export const MAX_IMAGE_ANSWER_BYTES = 400 * 1024 * 1024

/**
 * How long an image request may take: 300 s, 8K and Upscale included. Google
 * asks for a client timeout of 300 s or more at 4K and 8K
 * (image-generation.md, checked 2026-12-15), but Electron's fetch (Undici)
 * ends any request whose answer hasn't started in 300 s (its headers and body
 * timeouts), so the app never promises more (round 1 of the review: a Known
 * limit; the real-data check records how long 8K takes).
 */
export const IMAGE_TIMEOUT_MS = 300_000

/**
 * An image part's bytes (round 1 of the review): a picture the answer's read
 * decoded on the way ("@part:N", each taken once), or one still in the answer
 * as base64 (a key written another way), decoded strictly. Anything else is
 * null (counted as an image that couldn't be read).
 */
function answerImage(data: unknown, parts: Uint8Array[], used: Set<number>): Uint8Array | null {
  if (typeof data !== 'string') return null
  if (!data.startsWith(PART_PREFIX)) return decodeBase64Strict(data)
  const n = data.slice(PART_PREFIX.length)
  const i = /^\d+$/.test(n) ? Number(n) : -1
  if (!(i >= 0 && i < parts.length) || used.has(i)) return null
  used.add(i)
  return parts[i]
}

/**
 * One request (one send). Google doesn't promise a number of images per
 * reply ("won't always follow the exact number"; layers and cutouts come as
 * several): every image in it is returned, in order, so none that was paid
 * for is lost.
 */
async function oneImage(
  client: GeminiClient,
  req: ImageRequest,
  inputs: Json[],
  ctx: ImageContext
): Promise<{ results: ResultRef[]; usage: UsageLine[]; usageMissing: boolean; text: string }> {
  const ratio = ratioToSend(req.model, req.options.size)
  const size = imageSizeToSend(req.model, req.options.extras.image_size)
  const level = imageThinkingToSend(req.model, req.options.extras.thinking_level)
  const mime = imageMimeToSend(req.model, req.options.format)
  // Transparent goes only with PNG (the options never pair it with JPEG).
  const background =
    mime === 'image/jpeg' ? undefined : imageBackgroundToSend(req.model, req.options.background)
  // Upscale (1.10.0): images only (Google refuses any text with 400), and no
  // aspect ratio (each image keeps its own), background or thinking level.
  const upscale = req.task === 'upscale'
  if (upscale && (req.model !== 'gemini-nano-banana-3' || req.inputs.length !== 1))
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: 'Can’t upscale',
        message: 'Upscale sends one image to Nano Banana 3.',
        retryable: false
      },
      'no'
    )
  const format: Json = {
    type: 'image',
    ...(ratio && !upscale ? { aspect_ratio: ratio } : {}),
    ...(size ? { image_size: size } : {}),
    ...(mime ? { mime_type: mime } : {}),
    ...(background && !upscale ? { background } : {})
  }
  const body: Json = {
    model: req.model,
    store: false,
    input: [{ type: 'user_input', content: upscale ? inputs : [textPart(req.prompt), ...inputs] }],
    response_format: format,
    ...(upscale
      ? { generation_config: { image_config: { task: 'upscale' } } }
      : level
        ? { generation_config: { thinking_level: level } }
        : {})
  }
  // Read as it arrives, each picture decoded on the way (1.10.0): an 8K image
  // is never held as the answer's text or inside its parsed JSON.
  const answer = await client.requestDecoding('/interactions', {
    body,
    signal: ctx.signal,
    timeoutMs: IMAGE_TIMEOUT_MS,
    maxBytes: MAX_IMAGE_ANSWER_BYTES,
    // The final spending check: after the input images are loaded and every
    // journal write, as the last step before the POST (it throws to send nothing).
    ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend } : {})
  })
  const it = (answer.json && typeof answer.json === 'object' ? answer.json : {}) as Json
  const status = String(it?.status ?? '')
  const steps = Array.isArray(it?.steps) ? (it.steps as Json[]) : []
  const images: { mime: string; bytes: Uint8Array }[] = []
  const text: string[] = []
  /** Every image part the answer has: each must be read, or nothing is saved. */
  let imageParts = 0
  const used = new Set<number>()
  try {
    for (const s of steps) {
      if (s.type !== 'model_output' || !Array.isArray(s.content)) continue
      for (const c of s.content as Json[]) {
        if (c.type === 'image') {
          imageParts++
          // A result URI is never downloaded (the allow-list has no Google storage host).
          const bytes = answerImage(c.data, answer.parts, used)
          if (bytes)
            images.push({
              mime: typeof c.mime_type === 'string' ? c.mime_type : 'image/png',
              bytes
            })
        } else if (c.type === 'text' && typeof c.text === 'string') text.push(c.text)
      }
    }
  } catch (err) {
    if (err instanceof SyntaxError) throw unreadableAnswer()
    throw err
  }
  // An image in the answer that couldn't be read (round 1 of the review): the
  // reply fails, maybe charged, rather than saving some and counting all.
  if (images.length !== imageParts)
    throw unreadableAnswer(
      `Google’s answer had ${imageParts} image${imageParts === 1 ? '' : 's'} and ${images.length} could be read, so nothing in it was saved.`
    )
  const u = it?.usage as GeminiUsage | undefined
  const lines = imageUsage(req.model, u, images.length > 0)
  // Pictures came back with no usage reported (or no output counted): the app
  // settles the request at exactly what it held for it, never $0.
  const usageMissing = images.length > 0 && !num(u?.total_output_tokens)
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
    results: images.map((image) => ({
      kind: 'bytes',
      image: { mime: image.mime, bytes: image.bytes }
    })),
    usage: lines,
    usageMissing,
    text: text.join('\n').trim()
  }
}

export async function runImages(
  client: GeminiClient,
  req: ImageRequest,
  ctx: ImageContext
): Promise<ImageOutcome> {
  // One request per send (the capability map's maxCount is 1); every image
  // that comes back in it is kept.
  // The input images go inline; the whole request (prompt, images, options)
  // must fit in Google's 20 MB, measured before anything is sent.
  const loaded: Uint8Array[] = []
  for (const img of req.inputs) loaded.push(await img.load())
  // Counted as the Upscale check counts it (one sum: imageRequestBytes). An
  // Upscale sends no words.
  const sent = req.inputs.map((img, i) => ({ mime: img.mime, bytes: loaded[i].byteLength }))
  if (imageRequestBytes(req.task === 'upscale' ? '' : req.prompt, sent) > REQUEST_LIMIT_BYTES)
    throw tooBig()
  const inputs = req.inputs.map((img, i) => imagePart(img.mime, b64(loaded[i])))
  if (ctx.signal.aborted)
    throw new ProviderError(
      { kind: 'cancelled', title: 'Stopped', message: 'The image was stopped.' },
      'no'
    )
  const one = await oneImage(client, req, inputs, ctx)
  // No picture: the hold stays (maybe charged), and the error says what Google said.
  if (!one.results.length)
    throw new ProviderError(
      {
        ...geminiError('no_image', undefined),
        ...(one.text
          ? { message: `No image came back. Google’s model said: “${one.text.slice(0, 300)}”` }
          : {})
      },
      'maybe'
    )
  return {
    results: one.results,
    usage: one.usage,
    ...(one.usageMissing ? { usageMissing: true } : {}),
    ...(one.text ? { notices: [one.text.slice(0, 500)] } : {})
  }
}
