// A fake Gemini API (Interactions API and the models list) for tests and
// fixtures mode: never the real API, nothing charged. It speaks the shapes
// the docs describe (checked 2026-11-24), and checks what the app must do:
//   - the key only in x-goog-api-key (never in the URL), Api-Revision sent;
//   - `store: false` on every interaction (it refuses anything else);
//   - in a stateless turn after a function call, the model's thought step
//     comes back with its signature (else 400 missing_thought_signature,
//     as Google documents).
// Scenarios: the key `sk-fake-gemini-<scenario>-…`, or setScenario():
//   ok · invalid (401) · payment (402) · permission (403) · rate (429)
//   blocked (image_safety) · noimage (no picture comes back) · busy (503)
//   midstream (an error event after some text)
//   dropsecond (the connection drops during the second image request)

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fakePng } from '../fake-openai/responses'

type Json = Record<string, unknown>

export const FAKE_GEMINI_KEY = 'sk-fake-gemini-ok-0123456789abcd'

/** The models the fake lists (mapped ones, a preview and a TTS model the app leaves out). */
export const FAKE_GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-nano-banana-2.1',
  'gemini-3.1-flash-lite-image',
  'gemini-3-pro-image',
  'gemini-3.1-pro-preview',
  'gemini-3.8-flash-tts'
]

export interface FakeGeminiCall {
  method: string
  path: string
  /** It carried a key in x-goog-api-key (the key itself is never recorded). */
  keyed: boolean
  /** A key in the query string (must never happen). */
  keyInUrl: boolean
  revision: string | null
  at: number
}

export interface FakeGemini {
  base: string
  calls: FakeGeminiCall[]
  /** Interaction request bodies (for tests). */
  bodies: Json[]
  setScenario(s: string): void
  /** Hold every interaction until release() (race-free tests). */
  hold(): void
  release(): void
  close(): Promise<void>
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text)
  })
  res.end(text)
}

function readBody(req: IncomingMessage): Promise<Json | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      try {
        resolve(chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Json) : null)
      } catch {
        resolve(null)
      }
    })
  })
}

const err = (res: ServerResponse, status: number, code: string, message: string): void =>
  json(res, status, { error: { code, message } })

const IMAGE_WORDS = /\b(image|picture|draw|photo|make|create|edit|change|darker)\w*/i

/** The last user_input's text (its first text part). */
function lastUserText(input: Json[]): string {
  const u = [...input].reverse().find((s) => s.type === 'user_input')
  const content = Array.isArray(u?.content) ? (u!.content as Json[]) : []
  return content
    .filter((c) => c.type === 'text')
    .map((c) => String(c.text ?? ''))
    .join(' ')
}

const SIGNATURE = 'c2lnbmF0dXJlLWZha2UtZ2VtaW5p'

export async function startFakeGemini(opts: { scenario?: string } = {}): Promise<FakeGemini> {
  let current = opts.scenario ?? 'ok'
  const calls: FakeGeminiCall[] = []
  const bodies: Json[] = []
  let held: (() => void)[] | null = null
  let n = 0
  let imageRequests = 0
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const key = String(req.headers['x-goog-api-key'] ?? '')
    const fromKey = /^sk-fake-gemini-([a-z]+)-/.exec(key)?.[1]
    const scenario = fromKey && fromKey !== 'ok' ? fromKey : current
    calls.push({
      method: req.method ?? 'GET',
      path: url.pathname,
      keyed: !!key,
      keyInUrl: url.searchParams.has('key'),
      revision: (req.headers['api-revision'] as string | undefined) ?? null,
      at: Date.now()
    })
    void (async () => {
      const body = await readBody(req)
      if (held) await new Promise<void>((r) => held!.push(r))
      if (!key)
        return err(res, 401, 'authentication', 'API key not valid. Please pass a valid API key.')
      if (scenario === 'invalid')
        return err(res, 401, 'authentication', 'API key not valid. Please pass a valid API key.')
      if (req.method === 'GET' && url.pathname === '/v1beta/models') {
        const page = url.searchParams.get('pageToken') === 'p2' ? 1 : 0
        const list = FAKE_GEMINI_MODELS.map((m) => ({
          name: `models/${m}`,
          baseModelId: m,
          displayName: m,
          supportedGenerationMethods: ['generateContent']
        }))
        const half = Math.ceil(list.length / 2)
        return json(res, 200, {
          models: page ? list.slice(half) : list.slice(0, half),
          ...(page ? {} : { nextPageToken: 'p2' })
        })
      }
      if (req.method !== 'POST' || url.pathname !== '/v1beta/interactions')
        return err(res, 404, 'not_found', `No such endpoint: ${req.method} ${url.pathname}`)
      const b = body ?? {}
      bodies.push(b)
      if (b.store !== false)
        return err(res, 400, 'invalid_request', 'The fake only takes store: false (stateless).')
      if (scenario === 'payment')
        return err(res, 402, 'payment_required', 'Your Prepay credit balance is depleted.')
      if (scenario === 'permission')
        return err(res, 403, 'permission_denied', 'Your project has been denied access.')
      if (scenario === 'rate') return err(res, 429, 'rate_limit_exceeded', 'Resource exhausted.')
      if (scenario === 'busy')
        return err(res, 503, 'service_unavailable', 'The model is overloaded.')
      const model = String(b.model ?? '')
      const input = Array.isArray(b.input) ? (b.input as Json[]) : []
      const id = `v1_fake${++n}`

      // ── Images: one picture per request, inline ──
      if (b.response_format && typeof b.response_format === 'object') {
        imageRequests++
        // The connection drops after the request reached the fake (it may be charged).
        if (scenario === 'dropsecond' && imageRequests === 2) {
          req.socket.destroy()
          return
        }
        if (scenario === 'blocked')
          return err(res, 400, 'image_safety', 'Safety violations blocked image generation.')
        const inputs = input.flatMap((s) =>
          Array.isArray(s.content) ? (s.content as Json[]).filter((c) => c.type === 'image') : []
        )
        const f = b.response_format as Json
        const size = String(f.image_size ?? '1K')
        const tokens = size === '4K' ? 2520 : size === '2K' ? 1680 : size === '512' ? 747 : 1120
        const mime = f.mime_type === 'image/jpeg' ? 'image/jpeg' : 'image/png'
        const picture =
          scenario === 'noimage' ? null : fakePng(`${model}:${lastUserText(input)}:${n}`, 48)
        return json(res, 200, {
          id,
          status: 'completed',
          model,
          object: 'interaction',
          steps: [
            { type: 'thought', signature: SIGNATURE },
            {
              type: 'model_output',
              content: [
                ...(picture
                  ? [{ type: 'image', mime_type: mime, data: picture.toString('base64') }]
                  : [{ type: 'text', text: 'I can’t make that picture.' }])
              ]
            }
          ],
          usage: {
            total_input_tokens: 20 + inputs.length * 1120,
            input_tokens_by_modality: [
              { modality: 'text', tokens: 20 },
              ...(inputs.length ? [{ modality: 'image', tokens: inputs.length * 1120 }] : [])
            ],
            total_output_tokens: picture ? tokens : 12,
            output_tokens_by_modality: picture
              ? [{ modality: 'image', tokens }]
              : [{ modality: 'text', tokens: 12 }],
            total_thought_tokens: 90
          }
        })
      }

      // ── Chat: streamed ──
      // After a function result, the model's thought step must come back signed.
      const resultAt = input.findIndex((s) => s.type === 'function_result')
      if (resultAt >= 0) {
        const before = input.slice(0, resultAt)
        const thought = before.find((s) => s.type === 'thought')
        if (!thought || thought.signature !== SIGNATURE)
          return err(
            res,
            400,
            'missing_thought_signature',
            'Function call is missing a thought_signature.'
          )
      }
      const tools = Array.isArray(b.tools) ? (b.tools as Json[]).map((t) => String(t.name)) : []
      const forced = ((b.tool_choice as Json | undefined)?.allowed_tools as Json | undefined)
        ?.tools as string[] | undefined
      const prompt = lastUserText(input)
      const last = input[input.length - 1]
      const afterTool =
        last?.type === 'function_result' ||
        (last?.type === 'user_input' && /^\[Result of /.test(lastUserText([last])))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (data: Json): void => {
        res.write(`event: ${String(data.event_type)}\ndata: ${JSON.stringify(data)}\n\n`)
      }
      send({ event_type: 'interaction.created', interaction: { id, model, status: 'in_progress' } })
      let index = 0
      send({ event_type: 'step.start', index, step: { type: 'thought' } })
      send({
        event_type: 'step.delta',
        index,
        delta: { type: 'thought_signature', signature: SIGNATURE }
      })
      send({ event_type: 'step.stop', index })
      index++
      const wantsTool = !afterTool && (IMAGE_WORDS.test(prompt) || !!forced?.length)
      const reply = afterTool ? 'All done. ' : wantsTool ? 'On it. ' : `Gemini heard: ${prompt}`
      send({ event_type: 'step.start', index, step: { type: 'model_output' } })
      for (const w of reply.match(/\S+\s*/g) ?? [])
        send({ event_type: 'step.delta', index, delta: { type: 'text', text: w } })
      if (scenario === 'midstream') {
        send({
          event_type: 'error',
          error: { code: 'service_unavailable', message: 'Overloaded.' }
        })
        res.end()
        return
      }
      send({ event_type: 'step.stop', index })
      index++
      let status = 'completed'
      if (wantsTool) {
        const edit =
          (forced?.includes('edit_image') || /\b(edit|change|darker)\b/i.test(prompt)) &&
          tools.includes('edit_image')
        const tool =
          forced?.[0] ??
          (edit ? 'edit_image' : tools.includes('create_image') ? 'create_image' : null)
        if (tool) {
          const args =
            tool === 'edit_image'
              ? { prompt: `Edit: ${prompt}`, image_ids: ['img_1'] }
              : { prompt: `Gemini picture: ${prompt}` }
          const callId = `fc${n}`
          send({
            event_type: 'step.start',
            index,
            step: { type: 'function_call', id: callId, name: tool, arguments: {} }
          })
          const text = JSON.stringify(args)
          const cut = Math.floor(text.length / 2)
          send({
            event_type: 'step.delta',
            index,
            delta: { type: 'arguments_delta', arguments: text.slice(0, cut) }
          })
          send({
            event_type: 'step.delta',
            index,
            delta: { type: 'arguments_delta', arguments: text.slice(cut) }
          })
          send({ event_type: 'step.stop', index })
          status = 'requires_action'
        }
      }
      const inTokens = Math.ceil(JSON.stringify(input).length / 4)
      send({
        event_type: 'interaction.completed',
        interaction: {
          id,
          status,
          model,
          usage: {
            total_input_tokens: inTokens,
            total_output_tokens: Math.ceil(reply.length / 4),
            total_thought_tokens: 30,
            total_tokens: inTokens + Math.ceil(reply.length / 4) + 30
          }
        }
      })
      res.end()
    })()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}/v1beta`,
    calls,
    bodies,
    setScenario: (s) => {
      current = s
    },
    hold: () => {
      held ??= []
    },
    release: () => {
      const waiting = held ?? []
      held = null
      for (const r of waiting) r()
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}
