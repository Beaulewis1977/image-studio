// Chat with Claude through the Messages API (1.13.0), always streamed
// (https://platform.claude.com/docs/en/api/messages/create and
// https://platform.claude.com/docs/en/build-with-claude/streaming, checked
// 2026-12-22). Anthropic keeps nothing for later turns: every message sends
// the whole conversation from the app's own copy (no resume after a restart:
// an interrupted reply shows Retry).
//
// Tools go without `strict`: up to Claude 5.5 a request's strict tools may
// have at most 16 nullable fields in all, and the app's have more. The app
// checks every argument itself, as for Gemini and custom endpoints.

import { createHash } from 'node:crypto'
import type { UsageLine } from '@shared/providers/types'
import { inspectImage } from '../../edits/inspect'
import { parseSse } from '../../net/sse'
import { fileText, loadFile } from '../context-files'
import { imageLine, noteImagesNotSent, pixelsToSend } from '../context-images'
import { fillNulls, plainSchema } from '../plain-schema'
import {
  ProviderError,
  type ChatContext,
  type ChatOutcome,
  type ChatRequest,
  type ChatState,
  type ContextImage,
  type ContextItem,
  type ImageFacts,
  type ToolDef
} from '../types'
import { ANTHROPIC_ID, chatRow, IMAGE_LIMITS } from './capabilities'
import type { AnthropicClient } from './client'
import { anthropicError, bodyError } from './errors'
import { chatUsage, inputTotal, type AnthropicUsage } from './prices'

export type Json = Record<string, unknown>

/** Images sent as pixels when the context is rebuilt (older ones as a text line), as for the others. */
const NEWEST_IMAGES = 3

const textBlock = (text: string): Json => ({ type: 'text', text })

const b64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')

// ─── A reply's own tool steps (its hidden thinking) ─────────────────────
//
// Between a reply's tool steps Claude's blocks go back exactly as they came,
// its thinking included, so it goes on with the reasoning that led to the
// call. A thinking block holds only in the conversation it was made in: once
// the instructions, the tools or an earlier message changed, sending it back
// is a 400 on some models
// (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks,
// checked 2026-12-22). One rule: what was sent before is hashed, and when the
// next step doesn't start with exactly that (you cancelled a file card, so a
// tool is gone, say), all of the reply's thinking is left out, for good
// ("leave out … all of them"). Never kept past the reply.

interface StepNote {
  /** The hash of the last request's instructions, tools and messages. */
  prefix: string
  /** How many messages it had. */
  sent: number
  /** Claude's blocks in each step of this reply so far, as they're sent back. */
  rounds: Json[][]
  /** What the last step's input and output came to (absent: not reported). */
  tokens?: number
}

const isThinking = (b: Json): boolean => b.type === 'thinking' || b.type === 'redacted_thinking'
const noThinking = (rounds: Json[][]): Json[][] =>
  rounds.map((r) => r.filter((b) => !isThinking(b)))

function hashOf(body: Json, messages: Json[]): string {
  return createHash('sha256')
    .update(JSON.stringify([body.system ?? null, body.tools ?? null, messages]))
    .digest('hex')
}

/** The items of the reply under way that Claude wrote (one per step). */
function ownSteps(items: ContextItem[]): ContextItem[] {
  const asked = items.findLastIndex((i) => i.role === 'user')
  return items.slice(asked + 1).filter((i) => i.role === 'assistant')
}

/** The note, when it's for exactly this reply so far (and this model). */
function noteOf(req: ChatRequest): StepNote | undefined {
  const s = req.state
  if (!s || s.provider !== ANTHROPIC_ID || s.model !== req.model) return undefined
  const d = s.data as unknown as StepNote
  const same = req.context[s.count - 1]?.key === s.lastKey
  return same && ownSteps(req.context).length === d.rounds.length ? d : undefined
}

/**
 * What a reply's next step has beyond the app's copy (1.12.1's rule): the
 * whole step before as Claude counted it, its hidden thinking included, which
 * is billed as input again. The items after it are counted by the app.
 */
export function carried(req: ChatRequest): { tokens: number; from: number } | undefined {
  const tokens = noteOf(req)?.tokens
  return tokens === undefined ? undefined : { tokens, from: req.state!.count + 1 }
}

// ─── The app's copy of the conversation → messages ──────────────────────

/** The images that go as pixels: the chat's newest and the message's own, and what its tools returned. */
function pixelSet(items: ContextItem[]): Set<ContextImage> {
  // Chosen from what came before the reply, so a reply's later steps send the
  // same pictures; `allowed`: the shared privacy rules, over everything.
  const asked = items.findLastIndex((i) => i.role === 'user')
  const head = pixelsToSend(items.slice(0, asked + 1), NEWEST_IMAGES)
  const allowed = pixelsToSend(items, Number.MAX_SAFE_INTEGER)
  for (const it of items) if (it.role === 'tool') for (const img of it.images) head.add(img)
  return new Set([...head].filter((img) => allowed.has(img)))
}

/** Why Claude doesn't take one picture (its limits), or null. `many`: over 20 in the request. */
function pictureProblem(img: ImageFacts, many: boolean): string | null {
  const side = Math.max(img.width, img.height)
  if (!IMAGE_LIMITS.types.includes(img.mime)) return 'a type Claude doesn’t take'
  if (Math.ceil(img.bytes / 3) * 4 > IMAGE_LIMITS.base64)
    return 'over Claude’s 10 MB limit (about 7.5 MB as a file)'
  if (side > IMAGE_LIMITS.side) return 'over 8,000 pixels a side'
  return many && side > IMAGE_LIMITS.manySide
    ? 'over 3,000 pixels a side, Claude’s limit with more than 20 images'
    : null
}

/**
 * The same limits for a picture a tool is about to return into this reply (a
 * file card's, checked before you're asked). Never one past 20 in the request:
 * its stricter size would then hold for the pictures already there too, and
 * one of those could stop the request once the card says "Sent".
 */
export function imageProblem(req: ChatRequest, img: ImageFacts): string | null {
  if (pixelSet(req.context).size >= IMAGE_LIMITS.many)
    return 'Not sent: this request to Claude has 20 images already, the most it can have with an image from your files.'
  const why = pictureProblem(img, false)
  return why && `Too large for this chat model: ${why}.`
}

/**
 * The pictures that go, read once, as Claude takes them. One over its limits
 * goes as its text line (approved 2026-12-22; `left` says so on the reply);
 * one you attached to the message being answered stops the request before
 * it's sent, so you can attach a smaller copy.
 */
async function picturesOf(
  req: ChatRequest
): Promise<{ data: Map<ContextImage, string>; left: boolean }> {
  const data = new Map<ContextImage, string>()
  const facts = new Map<ContextImage, ImageFacts>()
  const mine = new Set(req.context.findLast((i) => i.role === 'user')?.images ?? [])
  let left = false
  const leave = (img: ContextImage, why: string): void => {
    if (mine.has(img))
      throw new ProviderError(
        {
          kind: 'bad_request',
          title: 'An image is too large for Claude',
          message: `Image ${img.handle} is ${why}. Attach a smaller copy, or pick another chat model (or Direct mode).`,
          retryable: false
        },
        'no'
      )
    data.delete(img)
    left = true
  }
  if (!req.textOnly)
    for (const img of pixelSet(req.context)) {
      const bytes = await img.load()
      const { width = 0, height = 0 } = inspectImage(bytes)
      const f = { mime: img.mime, bytes: bytes.byteLength, width, height }
      facts.set(img, f)
      const why = pictureProblem(f, false)
      if (why) leave(img, why)
      else data.set(img, b64(bytes))
    }
  if (data.size > IMAGE_LIMITS.many)
    for (const img of [...data.keys()]) {
      const why = pictureProblem(facts.get(img)!, true)
      if (why) leave(img, why)
    }
  return { data, left }
}

/** The conversation as Claude messages (roles alternate: neighbours of one role are one message). */
export async function toMessages(
  req: ChatRequest,
  pictures: Map<ContextImage, string>,
  rounds?: Json[][]
): Promise<Json[]> {
  const shown = (img: ContextImage, who: 'you' | 'the user'): Json[] => {
    const data = pictures.get(img)
    if (data === undefined) return [textBlock(imageLine(img, who))]
    const part: Json = {
      type: 'image',
      source: { type: 'base64', media_type: img.mime, data }
    }
    return img.facts || who === 'you' ? [textBlock(imageLine(img, who)), part] : [part]
  }
  const out: { role: 'user' | 'assistant'; content: Json[] }[] = []
  const add = (role: 'user' | 'assistant', content: Json[]): void => {
    if (!content.length) return
    const last = out.at(-1)
    if (last?.role === role) last.content.push(...content)
    else out.push({ role, content })
  }
  // With no tools offered (you cancelled the last ones), calls and results go as text.
  const native = req.tools.length > 0
  /** This reply's own steps, as Claude sent them. */
  const own = new Map(native && rounds ? ownSteps(req.context).map((it, i) => [it, rounds[i]]) : [])
  for (const it of req.context) {
    if (it.role === 'user') {
      const content: Json[] = []
      // Files and pictures first, then your words (the PDF and vision guides).
      for (const f of it.files ?? [])
        content.push(
          f.kind === 'text'
            ? textBlock(await fileText(f))
            : {
                type: 'document',
                source: {
                  type: 'base64',
                  media_type: 'application/pdf',
                  data: b64(await loadFile(f))
                }
              }
        )
      for (const img of it.images) content.push(...shown(img, 'the user'))
      // The API refuses empty text.
      if (it.text.trim()) content.push(textBlock(it.text))
      add('user', content.length ? content : [textBlock('[No text]')])
    } else if (it.role === 'assistant' && own.has(it)) {
      add('assistant', [...own.get(it)!])
    } else if (it.role === 'assistant') {
      const content: Json[] = it.text.trim() ? [textBlock(it.text)] : []
      for (const c of it.toolCalls)
        content.push(
          native
            ? { type: 'tool_use', id: c.id, name: c.name, input: c.args ?? {} }
            : textBlock(`[You called ${c.name} with ${JSON.stringify(c.args ?? {})}]`)
        )
      add('assistant', content)
      // Images it made: shown again as the user's.
      for (const img of it.images) add('user', shown(img, 'you'))
    } else {
      const parts: Json[] = [textBlock(it.output.trim() || 'Done.')]
      for (const img of it.images) parts.push(...shown(img, 'you'))
      add(
        'user',
        native
          ? [{ type: 'tool_result', tool_use_id: it.callId, content: parts }]
          : [textBlock(`[Result of ${it.name}]`), ...parts]
      )
    }
  }
  return out
}

function toolsOf(tools: ToolDef[]): Json[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: plainSchema(t.parameters),
    // Without it Claude's API holds a long argument back until all of it is
    // written, and minutes of silence look like a dropped connection (1.14.0;
    // https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming,
    // checked 2026-12-23). The arguments' JSON isn't checked by the API then:
    // the app checks it anyway (streamReply).
    ...(t.longInput ? { eager_input_streaming: true } : {})
  }))
}

/**
 * The request as it's sent, Claude's blocks in it (each step of the reply so
 * far), and whether a picture was left out for Claude's limits.
 */
export async function buildRequest(
  req: ChatRequest
): Promise<{ body: Json; rounds: Json[][]; left: boolean }> {
  const { data, left } = await picturesOf(req)
  const note = noteOf(req)
  const body = await buildBody(req, data, note?.rounds)
  if (!note) return { body, rounds: [], left }
  const before = (body.messages as Json[]).slice(0, note.sent)
  if (hashOf(body, before) === note.prefix) return { body, rounds: note.rounds, left }
  const rounds = noThinking(note.rounds)
  return { body: { ...body, messages: await toMessages(req, data, rounds) }, rounds, left }
}

async function buildBody(
  req: ChatRequest,
  pictures: Map<ContextImage, string>,
  rounds?: Json[][]
): Promise<Json> {
  const r = chatRow(req.model)
  const most = r?.maxOutput ?? req.maxOutputTokens ?? 4_096
  const effort =
    req.reasoningEffort && r?.efforts?.values.includes(req.reasoningEffort)
      ? req.reasoningEffort
      : undefined
  return {
    model: req.model,
    // Required by the API: the model's own limit, or what the daily cap leaves.
    max_tokens: Math.max(1, Math.min(req.maxOutputTokens ?? most, most)),
    stream: true,
    // Prompt caching on every request (approved 2026-12-22): Anthropic keeps a
    // prompt over the model's minimum for at least 5 minutes from its last use,
    // so a reply's next step or a quick follow-up reads it at a fraction of the
    // price; writing it costs 1.25 times the input price. Counted as reported;
    // estimates never assume a hit.
    cache_control: { type: 'ephemeral' },
    ...(req.instructions.trim() ? { system: req.instructions } : {}),
    ...(req.tools.length ? { tools: toolsOf(req.tools) } : {}),
    // A painted edit asks for the edit tool by name. Models that refuse that
    // ("tool_choice: type "tool" and "any" are not supported") have it in
    // their instructions only, and the chat service says so on the reply when
    // it ends with no edit made.
    ...(req.toolChoice && r?.forcedTools
      ? { tool_choice: { type: 'tool', name: req.toolChoice } }
      : {}),
    ...(effort ? { output_config: { effort } } : {}),
    // Never left to the workspace's default: US-only inference costs 1.1 times
    // the listed price. Models before Claude 4.6 don't take it (standard price).
    ...(r && !r.geo ? {} : { inference_geo: 'global' }),
    messages: await toMessages(req, pictures, rounds)
  }
}

// ─── The reply ──────────────────────────────────────────────────────────

/** What a streamed reply came to. */
export interface StreamedReply {
  /** Its content blocks, exactly as Claude sent them (tool input parsed). */
  blocks: Json[]
  stop: string
  /** The refusal's policy category, when it has one. */
  category?: string
  usage: AnthropicUsage
  /** Both its input and its final output were reported. */
  whole: boolean
}

const cancelled = (): ProviderError =>
  new ProviderError(
    { kind: 'cancelled', title: 'Stopped', message: 'The reply was stopped.' },
    'maybe'
  )

const cutOff = (message: string): ProviderError =>
  new ProviderError(
    { kind: 'network', title: 'The reply was cut off', message, retryable: true },
    'maybe'
  )

/** Send one request and read its reply (nothing here ever sends it again). */
export async function streamReply(
  client: AnthropicClient,
  body: Json,
  ctx: ChatContext
): Promise<StreamedReply> {
  const { res, done } = await client.stream(body, {
    signal: ctx.signal,
    // The final limits check, the last step before the POST (1.9.1).
    ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend.bind(ctx) } : {})
  })
  const blocks: Json[] = []
  const args = new Map<number, string>()
  const closed = new Set<number>()
  const reported: Record<string, unknown> = {}
  let stop = ''
  let category: string | undefined
  let finalOutput = false
  let ended = false
  let quiet: ReturnType<typeof setTimeout> | undefined
  const poke = (): void => {
    if (quiet) clearTimeout(quiet)
    quiet = setTimeout(done, client.quietMs)
  }
  /** Usage so far: each number replaces the one before it (they're cumulative), never added up. */
  const report = (u: unknown): void => {
    if (!u || typeof u !== 'object') return
    for (const [k, v] of Object.entries(u as Json))
      if (v !== null && v !== undefined) reported[k] = v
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
        const type = String(d.type ?? e.event ?? '')
        const index = typeof d.index === 'number' ? d.index : -1
        if (type === 'message_start') report((d.message as Json | undefined)?.usage)
        else if (type === 'content_block_start' && index >= 0)
          blocks[index] = { ...((d.content_block ?? {}) as Json) }
        else if (type === 'content_block_delta' && blocks[index]) {
          const b = blocks[index]
          const delta = (d.delta ?? {}) as Json
          if (delta.type === 'text_delta' && typeof delta.text === 'string') {
            b.text = String(b.text ?? '') + delta.text
            if (delta.text) ctx.emit({ type: 'text', delta: delta.text })
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string')
            args.set(index, (args.get(index) ?? '') + delta.partial_json)
          else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string')
            b.thinking = String(b.thinking ?? '') + delta.thinking
          else if (delta.type === 'signature_delta' && typeof delta.signature === 'string')
            b.signature = String(b.signature ?? '') + delta.signature
        } else if (type === 'content_block_stop' && index >= 0) closed.add(index)
        else if (type === 'message_delta') {
          const delta = (d.delta ?? {}) as Json
          report(d.usage)
          if (typeof delta.stop_reason === 'string') {
            stop = delta.stop_reason
            finalOutput = typeof (d.usage as Json | undefined)?.output_tokens === 'number'
            const c = (delta.stop_details as Json | null | undefined)?.category
            if (typeof c === 'string' && /^[a-z_]{1,40}$/.test(c)) category = c
          }
        } else if (type === 'message_stop') {
          ended = true
          break
        } else if (type === 'error') throw new ProviderError(anthropicError(bodyError(d)), 'maybe')
      }
  } catch (err) {
    if (err instanceof ProviderError) throw err
    if (ctx.signal.aborted) throw cancelled()
    throw cutOff(String((err as Error)?.message ?? err))
  } finally {
    if (quiet) clearTimeout(quiet)
  }
  if (ctx.signal.aborted) throw cancelled()
  if (!ended || !stop) throw cutOff('Anthropic’s stream ended early.')
  for (const [i, b] of blocks.entries())
    if (b?.type === 'tool_use') {
      try {
        // Left open, or not JSON: no arguments (the tool then refuses the call).
        b.input = closed.has(i) ? (JSON.parse(args.get(i) || '{}') as unknown) : null
      } catch {
        b.input = null
      }
    }
  return {
    blocks: blocks.filter(Boolean),
    stop,
    ...(category ? { category } : {}),
    usage: reported as AnthropicUsage,
    whole: typeof reported.input_tokens === 'number' && finalOutput
  }
}

/** Why a reply that didn't finish normally ended (undefined: it did). */
function endedEarly(stop: string): string | undefined {
  if (['end_turn', 'tool_use', 'stop_sequence'].includes(stop)) return undefined
  if (stop === 'max_tokens') return 'max_output_tokens'
  if (stop === 'refusal') return 'content_filter'
  if (stop === 'model_context_window_exceeded') return 'the model’s context window is full'
  return /^[a-z_]{1,40}$/.test(stop) ? stop : 'unknown'
}

/** A picture went as its text line (Claude's own limits). */
export const PICTURE_LEFT =
  'A picture in this chat is over Claude’s limits (10 MB, 8,000 pixels a side), so Claude got its description, not the picture. It can still be edited.'

/**
 * Claude refused a request that has a PDF: the app doesn't count a PDF's
 * pages, so what to do comes with Anthropic's own words. The PDF goes with
 * every later message too, so they'd be refused the same way. Limits: the PDF
 * guide, "600 (100 when the request's context window is under 1M tokens)" and
 * "no passwords/encryption" (checked 2026-12-22).
 */
function withPdfAdvice(err: unknown, req: ChatRequest): unknown {
  const pdf = req.context.some((i) => i.role === 'user' && i.files?.some((f) => f.kind === 'pdf'))
  if (!(err instanceof ProviderError) || err.info.kind !== 'bad_request' || !pdf) return err
  const pages = (chatRow(req.model)?.maxInput ?? 0) < 1_000_000 ? 100 : 600
  return new ProviderError(
    {
      ...err.info,
      title: 'Claude refused this request, which has a PDF',
      message: `${err.info.message} This model takes at most ${pages} PDF pages in a request, and no PDF with a password. Remove the PDF, branch from a message before it, or pick another chat model.`
    },
    err.charged
  )
}

export async function runChat(
  client: AnthropicClient,
  req: ChatRequest,
  ctx: ChatContext
): Promise<ChatOutcome> {
  noteImagesNotSent(req, (e) => ctx.emit(e))
  const { body, rounds, left } = await buildRequest(req)
  if (left) ctx.emit({ type: 'notice', text: PICTURE_LEFT })
  const r = await streamReply(client, body, ctx).catch((err: unknown) => {
    throw withPdfAdvice(err, req)
  })
  const defs = new Map(req.tools.map((t) => [t.name, t.parameters]))
  // Its tools run only when it stopped to call them: after any other stop the
  // last call may be cut short ("even a closed block isn't safe to run").
  const toolCalls =
    r.stop === 'tool_use'
      ? r.blocks
          .filter((b) => b.type === 'tool_use')
          .map((b) => ({
            id: String(b.id ?? ''),
            name: String(b.name ?? ''),
            args: b.input === null ? null : fillNulls(b.input, defs.get(String(b.name)))
          }))
      : []
  if (r.stop === 'refusal')
    ctx.emit({
      type: 'notice',
      text: `Claude’s safety system declined this${r.category ? ` (${r.category.replaceAll('_', ' ')})` : ''}. Try rewording it, or another chat model.`
    })
  const lines: UsageLine[] = r.whole ? chatUsage(req.model, r.usage) : []
  if (!r.whole)
    ctx.emit({
      type: 'notice',
      text: 'Anthropic didn’t report what this reply used, so what was held for it is counted.'
    })
  const reason = endedEarly(r.stop)
  // For this reply's next step only (never kept for the next message). With no
  // usage its thinking can't be counted, so it isn't sent back.
  const mine = r.blocks
    .filter((b) => b.type !== 'text' || String(b.text ?? '').trim())
    .map((b) => (b.type === 'tool_use' ? { ...b, input: b.input ?? {} } : b))
  const note: StepNote = {
    prefix: hashOf(body, body.messages as Json[]),
    sent: (body.messages as Json[]).length,
    rounds: r.whole ? [...rounds, mine] : noThinking([...rounds, mine]),
    ...(r.whole ? { tokens: inputTotal(r.usage) + (r.usage.output_tokens ?? 0) } : {})
  }
  const state: ChatState = {
    provider: ANTHROPIC_ID,
    model: req.model,
    lastKey: req.context.at(-1)?.key ?? '',
    count: req.context.length,
    at: Date.now(),
    data: { ...note }
  }
  return {
    status: reason ? 'incomplete' : 'completed',
    ...(reason ? { reason } : {}),
    toolCalls,
    usage: lines,
    ...(r.whole ? {} : { usageMissing: true }),
    ...(toolCalls.length ? { state } : {})
  }
}
