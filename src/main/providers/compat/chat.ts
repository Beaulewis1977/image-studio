// Chat with a custom OpenAI-compatible endpoint (Phase 10a): Chat
// Completions, streamed. The conversation is rebuilt from the app's own copy
// every turn (no provider state, so nothing to resume: an interrupted reply
// shows Retry). What every compatible server documents (research of
// 2026-11-30): Bearer auth, `POST /chat/completions` with SSE ending in
// `data: [DONE]`. What varies is handled here:
//   - usage: asked for with `stream_options.include_usage` (unless you turned
//     that off for the endpoint), read from any chunk (OpenAI sends it in a
//     last chunk with no choices). None reported: the request's bound counts
//     (approved 2026-11-30), marked as an estimate;
//   - tools: sent without `strict` (the app checks every argument itself),
//     schemas in the plain subset (nullable fields optional, filled as null);
//     fragments of `tool_calls` are joined by index;
//   - images: data URIs only (the one form every server with vision takes),
//     and only for models you marked as seeing images;
//   - an `error` inside a 200 stream (OpenRouter) ends the reply, maybe charged.
// Canonical shapes: https://developers.openai.com/api/reference/resources/chat.md

import { randomUUID } from 'node:crypto'
import { usage } from '@shared/pricing'
import type { UsageLine } from '@shared/providers/types'
import { missingPrices, type EndpointModel } from '@shared/endpoints'
import { parseSse } from '../../net/sse'
import { fileText } from '../context-files'
import { IMAGE_NOT_SENT, imageLine, pixelsToSend } from '../context-images'
import { fillNulls, geminiSchema } from '../gemini/interactions'
import {
  ProviderError,
  type ChatContext,
  type ChatOutcome,
  type ChatRequest,
  type ContextImage,
  type ContextItem,
  type ToolCall,
  type ToolDef
} from '../types'
import type { CompatClient } from './client'
import { compatError } from './errors'

type Json = Record<string, unknown>

/** The newest images that go as pixels (and always the ones on the message being answered). */
const NEWEST_IMAGES = 3
/** A reply that goes quiet this long is cut off (maybe charged). */
const IDLE_MS = 120_000
export { IMAGE_NOT_SENT }

const text = (t: string): Json => ({ type: 'text', text: t })

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}

/** What a built request holds, for its bound when no usage is reported. */
export interface Built {
  messages: Json[]
  /** UTF-8 bytes of its text (messages, tool calls and results). */
  textBytes: number
  items: number
  images: number
}

/**
 * The conversation as Chat Completions messages. `vision`: the model sees
 * images (otherwise each is its text line). `native`: tool calls and results
 * go as `tool_calls` / `role: tool` (only when tools are offered: a server
 * may refuse them otherwise); else as text.
 */
export async function toMessages(
  instructions: string,
  items: ContextItem[],
  vision: boolean,
  native: boolean
): Promise<Built> {
  // The newest images and the ones on the message being answered (the shared
  // privacy rules), and tool results' images (the model asked for them).
  const pixels = vision ? pixelsToSend(items, NEWEST_IMAGES) : new Set<ContextImage>()
  if (vision) {
    const allowed = pixelsToSend(items, Number.MAX_SAFE_INTEGER)
    for (const it of items)
      if (it.role === 'tool') for (const img of it.images) if (allowed.has(img)) pixels.add(img)
  }
  const out: Json[] = []
  let textBytes = 0
  let images = 0
  const count = (t: string): string => {
    textBytes += Buffer.byteLength(t, 'utf8')
    return t
  }
  const shown = async (img: ContextImage, who: 'you' | 'the user'): Promise<Json[]> => {
    if (!pixels.has(img)) return [text(count(imageLine(img, who)))]
    images++
    const part = {
      type: 'image_url',
      image_url: { url: `data:${img.mime};base64,${b64(await img.load())}` }
    }
    return img.facts || who === 'you' ? [text(count(imageLine(img, who))), part] : [part]
  }
  if (instructions) out.push({ role: 'system', content: count(instructions) })
  // Images from tool results wait until the tool messages after a call are done.
  let pending: Json[] = []
  const flush = (): void => {
    if (pending.length) out.push({ role: 'user', content: pending })
    pending = []
  }
  for (const it of items) {
    if (it.role !== 'tool') flush()
    if (it.role === 'user') {
      const content: Json[] = [text(count(it.text || ' '))]
      for (const f of it.files ?? []) {
        if (f.kind !== 'text')
          throw new ProviderError(
            {
              kind: 'bad_request',
              title: 'PDFs can’t go to this model',
              message:
                'Custom endpoints take text files only. Start a new chat without the PDF, or use an OpenAI or Gemini model.',
              retryable: false
            },
            'no'
          )
        content.push(text(count(await fileText(f))))
      }
      for (const img of it.images) content.push(...(await shown(img, 'the user')))
      out.push({ role: 'user', content: vision ? content : joinText(content) })
    } else if (it.role === 'assistant') {
      const msg: Json = { role: 'assistant', content: it.text ? count(it.text) : null }
      if (native && it.toolCalls.length)
        msg.tool_calls = it.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: count(JSON.stringify(c.args ?? {})) }
        }))
      else if (it.toolCalls.length)
        msg.content = [
          it.text,
          ...it.toolCalls.map((c) =>
            count(`[You called ${c.name} with ${JSON.stringify(c.args ?? {})}]`)
          )
        ]
          .filter(Boolean)
          .join('\n')
      if (msg.content !== null || msg.tool_calls) out.push(msg)
      // Images it made (another provider's own image tool): shown again as the user's.
      if (it.images.length) {
        const content: Json[] = []
        for (const img of it.images) content.push(...(await shown(img, 'you')))
        out.push({ role: 'user', content: vision ? content : joinText(content) })
      }
    } else {
      const parts: Json[] = []
      for (const img of it.images) parts.push(...(await shown(img, 'you')))
      const lines = parts.filter((p) => p.type === 'text').map((p) => String(p.text))
      const pics = parts.filter((p) => p.type !== 'text')
      const output = count([it.output || 'Done.', ...lines].join('\n'))
      if (native) {
        out.push({ role: 'tool', tool_call_id: it.callId, content: output })
        if (pics.length) pending.push(text(`[Images from ${it.name}]`), ...pics)
      } else
        out.push({
          role: 'user',
          content: vision
            ? [text(`[Result of ${it.name}]\n${output}`), ...pics]
            : `[Result of ${it.name}]\n${output}`
        })
    }
  }
  flush()
  return { messages: out, textBytes, items: items.length, images }
}

/** A message's parts as one string (a model that doesn't see images gets text only). */
function joinText(parts: Json[]): string {
  return parts
    .filter((p) => p.type === 'text')
    .map((p) => String(p.text))
    .join('\n')
}

function toolsOf(tools: ToolDef[]): Json[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: geminiSchema(t.parameters) }
  }))
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

/**
 * Usage as reported. Every input token is priced as input (cached input is
 * never assumed cheaper: it never counts low); reasoning is part of
 * completion_tokens in OpenAI's form.
 */
export function chatUsage(provider: string, model: string, u: Json | undefined): UsageLine[] {
  const input = num(u?.prompt_tokens)
  return usage(
    'chat',
    { provider, model },
    { input_token: input, output_token: num(u?.completion_tokens) },
    input
  )
}

export interface ChatSettings {
  provider: string
  model: EndpointModel
  streamUsage: boolean
  maxTokensField: 'max_tokens' | 'max_completion_tokens'
}

export async function runChat(
  client: CompatClient,
  s: ChatSettings,
  req: ChatRequest,
  ctx: ChatContext
): Promise<ChatOutcome> {
  // A model with a price you haven't entered never gets tools: one OK, one request.
  const native = req.tools.length > 0 && s.model.tools && !missingPrices(s.model).length
  const built = await toMessages(req.instructions, req.context, s.model.vision, native)
  // The message's own images can't reach a model that doesn't see them (with
  // tools, the chat may still hand them to an image tool, so no note then).
  const asked = req.context.findLast((it) => it.role === 'user')
  if (!s.model.vision && !native && asked?.role === 'user' && asked.images.length)
    ctx.emit({ type: 'notice', text: IMAGE_NOT_SENT })
  const maxTokens = Math.max(
    1,
    Math.min(req.maxOutputTokens ?? s.model.maxOutput, s.model.maxOutput)
  )
  const body: Json = {
    model: req.model,
    messages: built.messages,
    stream: true,
    ...(s.streamUsage ? { stream_options: { include_usage: true } } : {}),
    [s.maxTokensField]: maxTokens,
    ...(native ? { tools: toolsOf(req.tools) } : {}),
    ...(native && req.toolChoice
      ? { tool_choice: { type: 'function', function: { name: req.toolChoice } } }
      : {})
  }
  const { res, done } = await client.stream('/chat/completions', {
    body,
    signal: ctx.signal,
    // The final limits check, the last step before the POST (1.9.1).
    ...(ctx.beforeSend ? { beforeSend: ctx.beforeSend } : {})
  })
  const calls = new Map<number, { id: string; name: string; args: string }>()
  let u: Json | undefined
  let finish = ''
  let ended = false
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
        if (e.data.trim() === '[DONE]') {
          ended = true
          break
        }
        let d: Json
        try {
          d = JSON.parse(e.data || '{}') as Json
        } catch {
          continue
        }
        if (d.error !== undefined && d.error !== null) {
          const err = d.error as Json
          const status = typeof err.code === 'number' ? err.code : 500
          throw new ProviderError(compatError(client.name, status, d), 'maybe')
        }
        if (d.usage && typeof d.usage === 'object') u = d.usage as Json
        const choice = Array.isArray(d.choices) ? (d.choices[0] as Json | undefined) : undefined
        if (!choice) continue
        const delta = (choice.delta ?? {}) as Json
        if (typeof delta.content === 'string' && delta.content)
          ctx.emit({ type: 'text', delta: delta.content })
        if (Array.isArray(delta.tool_calls))
          for (const raw of delta.tool_calls as Json[]) {
            const index = typeof raw.index === 'number' ? raw.index : calls.size
            const c = calls.get(index) ?? { id: '', name: '', args: '' }
            const fn = (raw.function ?? {}) as Json
            if (typeof raw.id === 'string' && raw.id) c.id = raw.id
            if (typeof fn.name === 'string' && fn.name) c.name += fn.name
            if (typeof fn.arguments === 'string') c.args += fn.arguments
            calls.set(index, c)
          }
        if (typeof choice.finish_reason === 'string' && choice.finish_reason)
          finish = choice.finish_reason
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
  if (!ended && !finish)
    throw new ProviderError(
      {
        kind: 'network',
        title: 'The reply was cut off',
        message: `${client.name}’s stream ended early.`,
        retryable: true
      },
      'maybe'
    )
  const defs = new Map(req.tools.map((t) => [t.name, t.parameters]))
  const toolCalls: ToolCall[] = native
    ? [...calls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, c]) => {
          let args: unknown
          try {
            args = fillNulls(JSON.parse(c.args || '{}') as unknown, defs.get(c.name))
          } catch {
            args = null
          }
          // A server that sends no id: one of the app's own, unique in the reply
          // (1.9.2: `call_<index>` repeated in every step, so a later step's
          // call was taken for one that already ran and never made).
          return { id: c.id || `call_${randomUUID()}`, name: c.name, args }
        })
        .filter((c) => c.name)
    : []
  // Usage counts only when both its input and output are reported; anything
  // less (none, or part of it) settles at exactly what was held for it.
  const whole = typeof u?.prompt_tokens === 'number' && typeof u?.completion_tokens === 'number'
  const lines = whole ? chatUsage(s.provider, req.model, u) : []
  if (!whole)
    ctx.emit({
      type: 'notice',
      text: `${client.name} didn’t report what this reply used, so what was held for it is counted.`
    })
  return {
    status: finish === 'length' || finish === 'content_filter' ? 'incomplete' : 'completed',
    ...(finish === 'length'
      ? { reason: 'max_output_tokens' }
      : finish === 'content_filter'
        ? { reason: 'content_filter' }
        : {}),
    toolCalls,
    usage: lines,
    ...(whole ? {} : { usageMissing: true })
  }
}
