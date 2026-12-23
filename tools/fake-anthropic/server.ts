// A fake Claude API (1.13.0) for tests and fixtures mode: never a real API,
// nothing charged. `GET /v1/models` (two pages) and `POST /v1/messages`,
// streamed as SSE (https://platform.claude.com/docs/en/build-with-claude/streaming).
//
// It refuses what the real API's docs say it refuses (checked 2026-12-22):
// no `max_tokens`, sampling parameters, empty text, a conversation that
// doesn't start and end with the user, tool calls without their results right
// after them, forced tools on models that don't take them, effort or
// inference_geo where a model has none, images over 10 MB or of other types, too many PDF pages,
// and thinking sent back after anything before it changed (the prefix check;
// here on every model, so a test can't miss it).
//
// Usage is counted from the request itself (4 characters a token, 1,000 an
// image, the hidden thinking it carries), split into uncached, cache write
// and cache read as the API does, so tests can compare the app's numbers with
// what was "billed" (`billed`).
//
// Scenarios: the key `sk-ant-fake-<scenario>-…` (or setScenario()):
//   ok · invalid (401) · broke (400, the documented words) · capped (429, the
//   monthly spend cap) · busy (429 with Retry-After) · overloaded (529) ·
//   echo (400 with the key in its text) · nousage · halfusage (input only) ·
//   midstream (an `error` event after some text) · cutoff (the stream just
//   ends) · refused (before any output) · refusal (after some text and a tool
//   call) · cutcall (max_tokens in a tool call) · hold (waits, after its
//   first words, for release())

import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { echoed, isScripted, scriptedCalls, sampleDrawing } from '../fake-script'

type Json = Record<string, unknown>

export const FAKE_ANTHROPIC_KEY = 'sk-ant-fake-ok-0123456789abcdef'

/** Hidden thinking tokens each reply has (billed as output, then as input when sent back). */
export const FAKE_THINKING_TOKENS = 700

const NO_FORCED = /^claude-(opus|sonnet)-5-[56]$|^claude-fable-5-[12]$/
const OLD = /^claude-haiku-4-5/
const IMAGE_WORDS = /\b(draw|image|picture|photo|paint)\b/i
const said = (t: string): string => t.replace(/\[Attached: [^\]]*\]/g, '')

const model = (id: string, more: Json = {}): Json => ({
  type: 'model',
  id,
  display_name: id,
  lifecycle: 'active',
  retires_at: null,
  created_at: '2026-10-07T00:00:00Z',
  ...more
})

export const FAKE_ANTHROPIC_MODELS: Json[] = [
  'claude-opus-5-6',
  'claude-sonnet-5-6',
  'claude-haiku-5-5',
  'claude-fable-5-2',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-opus-5',
  'claude-sonnet-5',
  'claude-haiku-4-5-20251001'
]
  .map((id) => model(id))
  .concat([
    model('claude-nova-6', { display_name: 'Claude Nova 6' }),
    model('claude-opus-4-5-20251101', {
      lifecycle: 'deprecated',
      retires_at: '2027-01-22T00:00:00Z'
    })
  ])

export interface FakeAnthropicCall {
  method: string
  path: string
  headers: Record<string, string | string[] | undefined>
  body: Json | null
}

export interface FakeAnthropicUsage {
  input_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
  output_tokens: number
}

export interface FakeAnthropic {
  base: string
  calls: FakeAnthropicCall[]
  /** What each answered message would be billed, in order. */
  billed: FakeAnthropicUsage[]
  setScenario(s: string | null): void
  /** hold: let the waiting replies go on. */
  release(): void
  close(): Promise<void>
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object')
    return `{${Object.entries(v as Json)
      .filter(([k, x]) => k !== 'cache_control' && x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`)
      .join(',')}}`
  return JSON.stringify(v) ?? 'null'
}
const hash = (v: unknown): string => createHash('sha256').update(canonical(v)).digest('base64')

const blocks = (m: Json): Json[] =>
  typeof m.content === 'string'
    ? [{ type: 'text', text: m.content }]
    : Array.isArray(m.content)
      ? (m.content as Json[])
      : []
const isThinking = (b: Json): boolean => b.type === 'thinking' || b.type === 'redacted_thinking'

/** What a thinking block is bound to: everything before it but thinking, and the thinking before it. */
function prefixOf(body: Json, before: Json[], own: Json[]): string {
  const all = [...before.flatMap(blocks), ...own]
  return hash({
    system: body.system ?? null,
    tools: body.tools ?? null,
    messages: before.map((m) => ({
      role: m.role,
      content: blocks(m).filter((b) => !isThinking(b))
    })),
    own: own.filter((b) => !isThinking(b)),
    last: all.filter(isThinking).at(-1)?.signature ?? null
  })
}

/** Why the API would refuse this request (null: it takes it). */
export function requestProblem(b: Json): string | null {
  const id = String(b.model ?? '')
  if (b.stream !== true) return 'stream: this fake only streams'
  if (typeof b.max_tokens !== 'number' || !(b.max_tokens >= 1)) return 'max_tokens: Field required'
  for (const k of ['temperature', 'top_p', 'top_k', 'store', 'strict'])
    if (k in b) return `${k}: Extra inputs are not permitted`
  if (OLD.test(id) && 'inference_geo' in b) return 'inference_geo is not supported on this model'
  if (OLD.test(id) && b.output_config) return 'effort is not supported on this model'
  const choice = b.tool_choice as Json | undefined
  if (choice && (choice.type === 'tool' || choice.type === 'any') && NO_FORCED.test(id))
    return 'tool_choice: type "tool" and "any" are not supported for this model.'
  if (typeof b.system === 'string' && !b.system.trim()) return 'system: text must be non-empty'
  const msgs = Array.isArray(b.messages) ? (b.messages as Json[]) : []
  if (msgs[0]?.role !== 'user') return 'messages: first message must use the "user" role'
  if (msgs.at(-1)?.role !== 'user')
    return 'This model does not support assistant message prefill. The conversation must end with a user message.'
  let images = 0
  let pages = 0
  for (const [i, m] of msgs.entries()) {
    const list = blocks(m)
    if (!list.length) return `messages.${i}: content must be non-empty`
    const results = list.filter((x) => x.type === 'tool_result')
    if (results.length && list.slice(0, results.length).some((x) => x.type !== 'tool_result'))
      return `messages.${i}: tool_result blocks must come first`
    const prev = i ? blocks(msgs[i - 1]).filter((x) => x.type === 'tool_use') : []
    const want = msgs[i - 1]?.role === 'assistant' ? prev.map((x) => String(x.id)).sort() : []
    const got = results.map((x) => String(x.tool_use_id)).sort()
    if (JSON.stringify(want) !== JSON.stringify(got))
      return `messages.${i}: tool_use ids were found without tool_result blocks immediately after`
    const nested = results.flatMap((x) => (Array.isArray(x.content) ? (x.content as Json[]) : []))
    for (const x of [...list, ...nested]) {
      if (x.type === 'text' && !String(x.text ?? '').trim())
        return `messages.${i}: text content blocks must be non-empty`
      if (x.type === 'document') {
        const data = Buffer.from(String((x.source as Json)?.data ?? ''), 'base64')
        pages += (data.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length
      }
      if (x.type === 'image') {
        images++
        const src = x.source as Json
        if (src?.type !== 'base64') return 'image source must be base64 here'
        if (!/^image\/(jpeg|png|gif|webp)$/.test(String(src.media_type)))
          return `messages.${i}: media_type isn’t supported`
        if (String(src.data).length > 10_000_000) return 'image exceeds 10 MB maximum'
      }
    }
    if (m.role === 'assistant')
      for (const [k, x] of list.entries())
        if (
          isThinking(x) &&
          x.signature !== `sig-${prefixOf(b, msgs.slice(0, i), list.slice(0, k))}`
        )
          return `messages.${i}.content.${k}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation.`
  }
  if (images > 100) return 'too many images'
  // The PDF guide's limits (this fake's own words; the docs don't give the API's).
  const most = OLD.test(id) ? 100 : 600
  if (pages > most) return `A maximum of ${most} PDF pages may be provided.`
  return null
}

function tokensOf(v: unknown): number {
  let images = 0
  let thinking = 0
  const text = JSON.stringify(v, (k, x: unknown) => {
    const o = x as Json | null
    if (o && typeof o === 'object' && o.type === 'image') {
      images++
      return undefined
    }
    if (o && typeof o === 'object' && isThinking(o)) {
      thinking++
      return undefined
    }
    return k === 'cache_control' ? undefined : x
  })
  return Math.ceil((text ?? '').length / 4) + images * 1000 + thinking * FAKE_THINKING_TOKENS
}

function readBody(req: IncomingMessage): Promise<Json | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Json)
      } catch {
        resolve(null)
      }
    })
  })
}

function json(res: ServerResponse, status: number, body: unknown, headers: Json = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...(headers as object) })
  res.end(JSON.stringify(body))
}

const fail = (
  res: ServerResponse,
  status: number,
  type: string,
  message: string,
  o: { code?: string; headers?: Json } = {}
): void =>
  json(
    res,
    status,
    {
      type: 'error',
      error: { type, message, ...(o.code ? { details: { error_code: o.code } } : {}) },
      request_id: 'req_fake'
    },
    o.headers
  )

const ANIMATED =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><style>@keyframes s{to{transform:rotate(360deg)}}rect{animation:s 2s linear infinite;transform-origin:center}</style><rect x="10" y="10" width="20" height="20" fill="#c60"/></svg>'

export async function startFakeAnthropic(): Promise<FakeAnthropic> {
  const calls: FakeAnthropicCall[] = []
  const billed: FakeAnthropicUsage[] = []
  /** Conversations written to the cache: the hash of a request's whole prompt, and its tokens. */
  const cache = new Map<string, number>()
  let fixed: string | null = null
  let n = 0
  let waiting: (() => void)[] = []

  const answer = async (res: ServerResponse, b: Json, scenario: string): Promise<void> => {
    const msgs = b.messages as Json[]
    const id = String(b.model)
    const tools = Array.isArray(b.tools) ? (b.tools as Json[]) : []
    const names = tools.map((t) => String(t.name))
    // The message being answered: the last user one that isn't tool results.
    const at = msgs.findLastIndex(
      (m) => m.role === 'user' && !blocks(m).some((x) => x.type === 'tool_result')
    )
    const text = blocks(msgs[at] ?? {})
      .filter((x) => x.type === 'text')
      .map((x) => String(x.text))
      .join('\n')
    const step = msgs.slice(at + 1).filter((m) => m.role === 'user').length
    const calling: { name: string; args: Json }[] = []
    const painted = /Change it with edit_image, with (img_\d+) first/.exec(String(b.system ?? ''))
    if (isScripted(text)) calling.push(...scriptedCalls(text, step, names))
    else if (step === 0) {
      const forced = (b.tool_choice as Json | undefined)?.name
      if (/just talk/i.test(text)) calling.length = 0
      else if (painted && names.includes('edit_image'))
        calling.push({ name: 'edit_image', args: { prompt: 'Changed', image_ids: [painted[1]] } })
      else if (forced) calling.push({ name: String(forced), args: {} })
      else if (names.includes('draw_svg')) {
        if (/\b(draw|make|change)\b/i.test(said(text))) calling.push(...sampleDrawing(text, names))
      } else if (names.includes('animate_svg'))
        calling.push({ name: 'animate_svg', args: { svg: ANIMATED, name: 'Spin' } })
      else if (names.includes('create_image') && IMAGE_WORDS.test(said(text)))
        calling.push({ name: 'create_image', args: { prompt: `Fake picture: ${said(text)}` } })
    }
    const reply = calling.length ? 'On it.' : step ? 'All done.' : `Claude heard: ${said(text)}`
    const thinks = !OLD.test(id)

    // What it's billed: the prompt (cached or not) and the reply with its thinking.
    const total = tokensOf({ system: b.system, tools: b.tools, messages: msgs })
    let read = 0
    let wrote = 0
    if (b.cache_control) {
      for (let k = msgs.length; k > 0 && !read; k--)
        read = cache.get(hash([id, b.system, b.tools, msgs.slice(0, k)])) ?? 0
      wrote = total - read
      cache.set(hash([id, b.system, b.tools, msgs]), total)
    }
    const input = {
      input_tokens: total - read - wrote,
      cache_creation_input_tokens: wrote,
      cache_read_input_tokens: read
    }
    const out =
      Math.ceil((reply.length + JSON.stringify(calling).length) / 4) +
      (thinks ? FAKE_THINKING_TOKENS : 0)

    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (type: string, d: Json = {}): void => {
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`)
    }
    const noUsage = scenario === 'nousage'
    send('message_start', {
      message: {
        id: `msg_${++n}`,
        type: 'message',
        role: 'assistant',
        model: id,
        content: [],
        stop_reason: null,
        ...(noUsage ? {} : { usage: { ...input, output_tokens: 1 } })
      }
    })
    send('ping')
    const end = (stop: string, output: number, details: Json | null = null): void => {
      // Cumulative, in two events (never to be added up).
      if (!noUsage && scenario !== 'halfusage') {
        send('message_delta', { delta: { stop_reason: null }, usage: { output_tokens: 1 } })
        billed.push({ ...input, output_tokens: output })
      }
      send('message_delta', {
        delta: { stop_reason: stop, stop_sequence: null, stop_details: details },
        ...(noUsage || scenario === 'halfusage' ? {} : { usage: { output_tokens: output } })
      })
      send('message_stop')
      res.end()
    }
    if (scenario === 'refused')
      return end('refusal', 0, { type: 'refusal', category: 'cyber', explanation: 'No.' })
    let index = 0
    const own: Json[] = []
    if (thinks) {
      const signature = `sig-${prefixOf(b, msgs, own)}`
      own.push({ type: 'thinking', thinking: '', signature })
      send('content_block_start', {
        index,
        content_block: { type: 'thinking', thinking: '', signature: '' }
      })
      send('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: '' } })
      send('content_block_delta', { index, delta: { type: 'signature_delta', signature } })
      send('content_block_stop', { index: index++ })
    }
    send('content_block_start', { index, content_block: { type: 'text', text: '' } })
    const words = reply.match(/\S+\s*/g) ?? []
    for (const [i, text] of words.entries()) {
      send('content_block_delta', { index, delta: { type: 'text_delta', text } })
      if (i) continue
      if (scenario === 'hold') await new Promise<void>((r) => waiting.push(r))
      if (scenario === 'midstream') {
        send('error', { error: { type: 'overloaded_error', message: 'Overloaded' } })
        res.end()
        return
      }
      if (scenario === 'cutoff') {
        res.end()
        return
      }
    }
    send('content_block_stop', { index: index++ })
    for (const c of calling) {
      send('content_block_start', {
        index,
        content_block: { type: 'tool_use', id: `toolu_${++n}`, name: c.name, input: {} }
      })
      const args = JSON.stringify(c.args)
      const cut = scenario === 'cutcall' ? 4 : args.length
      send('content_block_delta', {
        index,
        delta: { type: 'input_json_delta', partial_json: args.slice(0, 5).slice(0, cut) }
      })
      if (scenario === 'cutcall') return end('max_tokens', out)
      send('content_block_delta', {
        index,
        delta: { type: 'input_json_delta', partial_json: args.slice(5) }
      })
      send('content_block_stop', { index: index++ })
    }
    if (scenario === 'refusal')
      return end('refusal', out, { type: 'refusal', category: 'bio', explanation: 'No.' })
    end(calling.length ? 'tool_use' : 'end_turn', out)
  }

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://x')
      const body = req.method === 'POST' ? await readBody(req) : null
      calls.push({
        method: req.method ?? '',
        path: url.pathname,
        headers: { ...req.headers },
        body
      })
      const auth = /^Bearer (sk-ant-\S+)$/.exec(req.headers.authorization ?? '')
      if (!auth || req.headers['x-api-key'])
        return fail(res, 401, 'authentication_error', 'invalid x-api-key')
      if (req.headers['anthropic-version'] !== '2026-10-21')
        return fail(res, 400, 'invalid_request_error', 'anthropic-version: header is required')
      const scenario = fixed ?? (/^sk-ant-fake-([a-z]+)-/.exec(auth[1])?.[1] || 'ok')
      if (scenario === 'invalid') return fail(res, 401, 'authentication_error', 'invalid x-api-key')
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        const from = url.searchParams.get('after_id')
        const start = FAKE_ANTHROPIC_MODELS.findIndex((m) => m.id === from) + 1
        const data = FAKE_ANTHROPIC_MODELS.slice(start, start + 6)
        return json(res, 200, {
          data,
          first_id: data[0]?.id ?? null,
          last_id: data.at(-1)?.id ?? null,
          has_more: start + 6 < FAKE_ANTHROPIC_MODELS.length
        })
      }
      if (req.method !== 'POST' || url.pathname !== '/v1/messages')
        return fail(res, 404, 'not_found_error', 'Not found')
      if (scenario === 'broke')
        return fail(
          res,
          400,
          'invalid_request_error',
          'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'
        )
      if (scenario === 'capped')
        return fail(res, 429, 'rate_limit_error', 'You have reached your API usage limits.', {
          code: 'enforced_spend_limit_reached'
        })
      if (scenario === 'busy')
        return fail(res, 429, 'rate_limit_error', 'Slow down.', { headers: { 'Retry-After': '3' } })
      if (scenario === 'overloaded') return fail(res, 529, 'overloaded_error', 'Overloaded')
      if (scenario === 'echo') return fail(res, 400, 'invalid_request_error', `Bad key ${auth[1]}`)
      const b = body ?? {}
      if (
        !FAKE_ANTHROPIC_MODELS.some(
          (m) => m.id === b.model || String(m.id).startsWith(`${String(b.model)}-2025`)
        )
      )
        return fail(res, 404, 'not_found_error', `model: ${String(b.model)}`)
      const problem = requestProblem(b)
      if (problem) return fail(res, 400, 'invalid_request_error', problem)
      const quoted = echoed(b.messages)
      if (quoted) return fail(res, 400, 'invalid_request_error', `Bad message near “${quoted}”.`)
      await answer(res, b, scenario)
    })()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    calls,
    billed,
    setScenario: (s) => {
      fixed = s
    },
    release: () => {
      for (const go of waiting) go()
      waiting = []
    },
    close: () =>
      new Promise((r) => {
        for (const go of waiting) go()
        server.closeAllConnections()
        server.close(() => r())
      })
  }
}
