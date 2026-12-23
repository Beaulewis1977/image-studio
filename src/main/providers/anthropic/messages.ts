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

import type { UsageLine } from '@shared/providers/types'
import { parseSse } from '../../net/sse'
import { fileText, loadFile } from '../context-files'
import { imageLine, noteImagesNotSent, pixelsToSend } from '../context-images'
import { fillNulls, plainSchema } from '../plain-schema'
import {
  ProviderError,
  type ChatContext,
  type ChatOutcome,
  type ChatRequest,
  type ContextImage,
  type ContextItem,
  type ToolDef
} from '../types'
import { chatRow } from './capabilities'
import type { AnthropicClient } from './client'
import { anthropicError, bodyError } from './errors'
import { chatUsage, type AnthropicUsage } from './prices'

export type Json = Record<string, unknown>

/** Images sent as pixels when the context is rebuilt (older ones as a text line), as for the others. */
const NEWEST_IMAGES = 3

const textBlock = (text: string): Json => ({ type: 'text', text })

const b64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')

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

/** The conversation as Claude messages (roles alternate: neighbours of one role are one message). */
export async function toMessages(req: ChatRequest): Promise<Json[]> {
  const pixels = req.textOnly ? new Set<ContextImage>() : pixelSet(req.context)
  const shown = async (img: ContextImage, who: 'you' | 'the user'): Promise<Json[]> => {
    if (!pixels.has(img)) return [textBlock(imageLine(img, who))]
    const part: Json = {
      type: 'image',
      source: { type: 'base64', media_type: img.mime, data: b64(await img.load()) }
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
      for (const img of it.images) content.push(...(await shown(img, 'the user')))
      // The API refuses empty text.
      if (it.text.trim()) content.push(textBlock(it.text))
      add('user', content.length ? content : [textBlock('[No text]')])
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
      for (const img of it.images) add('user', await shown(img, 'you'))
    } else {
      const parts: Json[] = [textBlock(it.output.trim() || 'Done.')]
      for (const img of it.images) parts.push(...(await shown(img, 'you')))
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
    input_schema: plainSchema(t.parameters)
  }))
}

/** The request as it's sent. */
export async function buildBody(req: ChatRequest): Promise<Json> {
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
    ...(req.instructions.trim() ? { system: req.instructions } : {}),
    ...(req.tools.length ? { tools: toolsOf(req.tools) } : {}),
    ...(effort ? { output_config: { effort } } : {}),
    // Never left to the workspace's default: US-only inference costs 1.1 times
    // the listed price. Models before Claude 4.6 don't take it (standard price).
    ...(r && !r.geo ? {} : { inference_geo: 'global' }),
    messages: await toMessages(req)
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

export async function runChat(
  client: AnthropicClient,
  req: ChatRequest,
  ctx: ChatContext
): Promise<ChatOutcome> {
  noteImagesNotSent(req, (e) => ctx.emit(e))
  const body = await buildBody(req)
  const r = await streamReply(client, body, ctx)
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
  return {
    status: reason ? 'incomplete' : 'completed',
    ...(reason ? { reason } : {}),
    toolCalls,
    usage: lines,
    ...(r.whole ? {} : { usageMissing: true })
  }
}
