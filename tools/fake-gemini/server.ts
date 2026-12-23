// A fake Gemini API (Interactions API and the models list) for tests and
// fixtures mode: never the real API, nothing charged. It speaks the shapes
// the docs describe (checked 2026-11-24), and checks what the app must do:
//   - the key only in x-goog-api-key (never in the URL), Api-Revision sent;
//   - `store: false` on every interaction (it refuses anything else);
//   - in a stateless turn after a function call, the model's thought step
//     comes back with its signature (else 400 missing_thought_signature,
//     as Google documents).
// Scenarios: the key `AIza-fake-gemini-<scenario>-…`, or setScenario():
//   ok · invalid (401) · payment (402) · permission (403) · rate (429)
//   blocked (image_safety) · noimage (no picture comes back) · busy (503) ·
//   quietnoimage (as noimage, and the chat model calls its tool with no text
//   before it: 1.9.2)
//   midstream (an error event after some text) · nousage (an image comes back
//   with no usage) · triple (three images in one reply, each billed) ·
//   triplenousage (three images, no usage) · chatnousage (a chat reply with no
//   usage) · chathalfusage (its input only) ·
//   chatnooutput (its input and thinking, no output) · chatzerousage (both 0)
// Video (Gemini Omni, Phase 9b): `store: false` and `stream: true` only (it
// refuses `store: true`, `background`, `task` and a missing duration), the
// clip inline in the stream; nothing is kept, and there's nothing to GET by
// id. Video scenarios:
//   drop (the stream ends after interaction.created) · videofail (the
//   interaction fails) · uri (the clip comes back as a link only) · cutoff
//   (the stream ends before interaction.created) · badclip (the clip isn't an
//   MP4) · bigclip (a valid MP4 of about 200 KB) · nousage (the clip comes
//   back with no usage) · fatstream (about 200 KB of keep-alive comments on
//   the stream after interaction.created) · resetafter (the connection is
//   reset right after interaction.completed) · late (nothing, not even the
//   headers, until the clip is done: hold it with holdVideo(); 1.10.1)
// holdVideo()/releaseVideo(): a clip stays in progress (after its id was
// sent) until released, for race-free tests.

import { createReadStream, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fakePng } from '../fake-openai/responses'
import { echoed, isScripted, scriptedCalls, stepOf } from '../fake-script'

type Json = Record<string, unknown>

export const FAKE_GEMINI_KEY = 'AIza-fake-gemini-ok-0123456789abcd'

/** Chat scenarios whose usage isn't whole. */
const CHAT_USAGE: Record<string, (input: number) => Json> = {
  chathalfusage: (n) => ({ total_input_tokens: n }),
  chatnooutput: (n) => ({ total_input_tokens: n, total_thought_tokens: 30 }),
  chatzerousage: () => ({ total_input_tokens: 0, total_output_tokens: 0 })
}

/**
 * The models the fake lists: mapped ones; a chat model the map doesn't know
 * (gemini-5-flash, offered as "New" in 1.9.0); and models the app leaves out
 * (a preview, TTS, live, embeddings, Gemma, Lyria, an alias, a routed model
 * on the "not offered" list, one that can't generate content).
 */
export const FAKE_GEMINI_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-nano-banana-3',
  'gemini-nano-banana-2.1',
  'gemini-3.1-flash-lite-image',
  'gemini-3-pro-image',
  'gemini-omni-1.2-flash',
  'gemini-omni-1.1-flash',
  'gemini-3.1-pro-preview',
  'gemini-3.8-flash-tts',
  'gemini-5-flash',
  'gemini-5-flash-tts',
  'gemini-5-live',
  'gemini-embedding-3',
  'gemini-flash-latest',
  'gemma-5-31b-it',
  'lyria-4',
  'gemini-3.7-flash',
  'gemini-5-pro'
]

/** supportedGenerationMethods where it isn't just generateContent (the list's documented field). */
const FAKE_GEMINI_METHODS: Record<string, string[]> = {
  'gemini-5-live': ['bidiGenerateContent'],
  'gemini-embedding-3': ['embedContent', 'countTokens'],
  // Listed, but it can't generate content: never a chat model.
  'gemini-5-pro': ['countTokens']
}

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

/** A video interaction the fake made (for tests; nothing is kept for the app). */
export interface FakeVideoInteraction {
  id: string
  model: string
  status: 'in_progress' | 'completed' | 'failed'
  steps: Json[]
  usage?: Json
  scenario: string
}

export interface FakeGemini {
  base: string
  calls: FakeGeminiCall[]
  /** Interaction request bodies (for tests). */
  bodies: Json[]
  /** Video interactions, by id (for tests). */
  videos: Map<string, FakeVideoInteraction>
  setScenario(s: string): void
  /** Hold every interaction until release() (race-free tests). */
  hold(): void
  release(): void
  /** Keep clips in progress (after their id is sent) until releaseVideo(). */
  holdVideo(): void
  releaseVideo(): void
  /**
   * Resolves once a clip in the `late` scenario is held: the fake has its
   * POST and sends nothing yet (1.10.1, so a test's wait starts from there).
   */
  whenHeld(): Promise<void>
  close(): Promise<void>
}

/**
 * A few bytes shaped like an MP4 (an ftyp box, then the seed in an mdat box):
 * enough for the app's type checks, not a playable video.
 */
export function fakeMp4(seed: string): Buffer {
  const ftyp = Buffer.from('00000018667479706d703432000000006d7034316973366d', 'hex')
  const data = Buffer.from(`fake-omni:${seed}`, 'utf8')
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + data.length, 0)
  head.write('mdat', 4, 'ascii')
  return Buffer.concat([ftyp, head, data])
}

/** Omni's video tokens per second (pricing.md): 360p, 720p, 1080p and 4k (1.10.1). */
const VIDEO_TPS: Record<string, number> = {
  '360p': 1931,
  '720p': 5792,
  '1080p': 8688,
  '4k': 17376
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

const IMAGE_WORDS = /\b(image|picture|draw|photo|make|create|edit|change|darker|video|clip)\w*/i
// The app's own "[Attached: Image 1 = img_…]" line (Phase 14b) isn't the user's words.
const said = (t: string): string => t.replace(/\[Attached: [^\]]*\]/g, '')
/** Asked for a video: it calls create_video (when it's offered), with img_N it's given. */
const VIDEO_WORDS = /\b(video|clip|animate)\w*/i

/** DocumentContent's mime_type values the fake checks for (PDF and CSV are enough here). */
const DOCUMENT_MIMES = ['application/pdf', 'text/csv']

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
  const videos = new Map<string, FakeVideoInteraction>()
  let videoHeld: (() => void)[] | null = null
  const videoGate = (): Promise<void> =>
    videoHeld ? new Promise<void>((r) => videoHeld!.push(r)) : Promise.resolve()
  // Clips held in the `late` scenario so far, and who waits for the first.
  let lateHeld = 0
  const onLateHeld: (() => void)[] = []
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const key = String(req.headers['x-goog-api-key'] ?? '')
    const fromKey = /^AIza-fake-gemini-([a-z]+)-/.exec(key)?.[1]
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
          supportedGenerationMethods: FAKE_GEMINI_METHODS[m] ?? ['generateContent', 'countTokens']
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
      const format = (b.response_format ?? {}) as Json
      if (format.type === 'video' || String(b.model ?? '').startsWith('gemini-omni'))
        return video(b, scenario, res)
      if (b.store !== false)
        return err(res, 400, 'invalid_request', 'The fake only takes store: false (stateless).')
      // A document block takes only DocumentContent's mime_type values (the
      // reference, checked 2026-11-30): plain text isn't one (Phase 11).
      const docs = (Array.isArray(b.input) ? (b.input as Json[]) : []).flatMap((s) =>
        Array.isArray(s.content) ? (s.content as Json[]).filter((c) => c.type === 'document') : []
      )
      if (docs.some((d) => !DOCUMENT_MIMES.includes(String(d.mime_type)) || !d.data))
        return err(res, 400, 'invalid_argument', 'Unsupported document mime_type.')
      // Tests only (Phase 12b): an error that quotes what the request held.
      const echo = echoed(b.input)
      if (echo) return err(res, 400, 'invalid_argument', `Invalid content near “${echo}”.`)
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
        // Measuring big replies (1.10.0): every image request gets this whole
        // reply, streamed from its file as it's read (the fake holds none of it).
        const replyFile = process.env.FAKE_GEMINI_REPLY_FILE
        if (replyFile && (b.response_format as Json).type === 'image') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Length': statSync(replyFile).size
          })
          createReadStream(replyFile).pipe(res)
          return
        }
        if (scenario === 'blocked')
          return err(res, 400, 'image_safety', 'Safety violations blocked image generation.')
        const inputs = input.flatMap((s) =>
          Array.isArray(s.content) ? (s.content as Json[]).filter((c) => c.type === 'image') : []
        )
        const f = b.response_format as Json
        const size = String(f.image_size ?? '1K')
        const nb3 = model === 'gemini-nano-banana-3'
        // Only Nano Banana 3 takes `background`; transparent needs PNG (as Google documents).
        if ('background' in f && !nb3)
          return err(res, 400, 'invalid_argument', `background isn’t supported for ${model}.`)
        if (f.background === 'transparent' && f.mime_type === 'image/jpeg')
          return err(res, 400, 'invalid_argument', 'A transparent background needs image/png.')
        // 8K is Nano Banana 3's only (1.10.0); other models refuse it, as Google does.
        if (size === '8K' && !nb3)
          return err(res, 400, 'invalid_argument', `8K isn’t supported for ${model}.`)
        const tokens =
          size === '8K'
            ? 11340
            : size === '4K'
              ? nb3
                ? 3780
                : 2520
              : size === '2K'
                ? 1680
                : size === '512'
                  ? 747
                  : 1120
        // Nano Banana 3 returns a JPEG for an opaque picture unless PNG is asked for by name.
        const mime =
          f.mime_type === 'image/jpeg' ||
          (nb3 && f.mime_type !== 'image/png' && f.background !== 'transparent')
            ? 'image/jpeg'
            : 'image/png'
        // A transparent request gets real transparency (its left quarter clear).
        const pictures =
          scenario === 'noimage' || scenario === 'quietnoimage'
            ? []
            : Array.from({ length: scenario.startsWith('triple') ? 3 : 1 }, (_, i) =>
                fakePng(
                  `${model}:${lastUserText(input)}:${n}:${i}`,
                  48,
                  f.background === 'transparent'
                )
              )
        const picture = pictures.length > 0
        return json(res, 200, {
          id,
          status: 'completed',
          model,
          object: 'interaction',
          steps: [
            { type: 'thought', signature: SIGNATURE },
            {
              type: 'model_output',
              content: picture
                ? pictures.map((p) => ({
                    type: 'image',
                    mime_type: mime,
                    data: p.toString('base64')
                  }))
                : [{ type: 'text', text: 'I can’t make that picture.' }]
            }
          ],
          ...(scenario === 'nousage' || scenario === 'triplenousage'
            ? {}
            : {
                usage: {
                  total_input_tokens: 20 + inputs.length * 1120,
                  input_tokens_by_modality: [
                    { modality: 'text', tokens: 20 },
                    ...(inputs.length ? [{ modality: 'image', tokens: inputs.length * 1120 }] : [])
                  ],
                  total_output_tokens: picture ? tokens * pictures.length : 12,
                  output_tokens_by_modality: picture
                    ? [{ modality: 'image', tokens: tokens * pictures.length }]
                    : [{ modality: 'text', tokens: 12 }],
                  total_thought_tokens: 90
                }
              })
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
      // Stateless mode: the history sent back must include each function_call
      // and "the function_result step containing the output" (Google's function
      // calling guide, "Stateless function calling", checked 2026-12-10). What
      // Google answers when a result is missing isn't documented: this 400 and
      // its message are the fake's own.
      const resultIds = new Set(
        input.filter((s) => s.type === 'function_result').map((s) => String(s.call_id))
      )
      const unpaired = input.find((s) => s.type === 'function_call' && !resultIds.has(String(s.id)))
      if (unpaired)
        return err(
          res,
          400,
          'invalid_argument',
          `The function_call ${String(unpaired.id)} has no function_result.`
        )
      const tools = Array.isArray(b.tools) ? (b.tools as Json[]).map((t) => String(t.name)) : []
      const forced = ((b.tool_choice as Json | undefined)?.allowed_tools as Json | undefined)
        ?.tools as string[] | undefined
      const prompt = lastUserText(input)
      const last = input[input.length - 1]
      const afterTool =
        last?.type === 'function_result' ||
        (last?.type === 'user_input' && /^\[Result of /.test(lastUserText([last])))
      // Tests only (Phase 12b): scripted calls (tools/fake-script.ts), the
      // step counted by the runs of results after the user's message.
      const isResult = (s: Json): boolean =>
        s.type === 'function_result' ||
        (s.type === 'user_input' && /^\[Result of /.test(lastUserText([s])))
      const userAt = input.map((s) => s.type === 'user_input' && !isResult(s)).lastIndexOf(true)
      const scripted = isScripted(prompt)
        ? scriptedCalls(prompt, stepOf(input.slice(userAt + 1), isResult), tools)
        : null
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
      // "again": a model that asks for the video again after each answer
      // (even when create_video is no longer offered), at most 3 times.
      const again =
        scenario === 'again' &&
        VIDEO_WORDS.test(prompt) &&
        input.filter((s) => s.type === 'function_result').length < 3
      const wantsTool =
        !scripted && (!afterTool || again) && (IMAGE_WORDS.test(said(prompt)) || !!forced?.length)
      const reply = scripted
        ? scripted.length
          ? 'Looking. '
          : 'Done reading. '
        : wantsTool
          ? 'On it. '
          : afterTool
            ? 'All done. '
            : `Gemini heard: ${prompt}`
      // quiet…: a tool call with no text before it.
      const quiet = wantsTool && scenario.startsWith('quiet')
      if (!quiet) {
        send({ event_type: 'step.start', index, step: { type: 'model_output' } })
        for (const w of reply.match(/\S+\s*/g) ?? [])
          send({ event_type: 'step.delta', index, delta: { type: 'text', text: w } })
      }
      if (scenario === 'midstream') {
        send({
          event_type: 'error',
          error: { code: 'service_unavailable', message: 'Overloaded.' }
        })
        res.end()
        return
      }
      if (!quiet) {
        send({ event_type: 'step.stop', index })
        index++
      }
      let status = 'completed'
      // Tests only (Phase 12b): the scripted calls for this step.
      for (const [k, c] of (scripted ?? []).entries()) {
        const callId = `fc${n}s${k}`
        send({
          event_type: 'step.start',
          index,
          step: { type: 'function_call', id: callId, name: c.name, arguments: {} }
        })
        send({
          event_type: 'step.delta',
          index,
          delta: { type: 'arguments_delta', arguments: JSON.stringify(c.args) }
        })
        send({ event_type: 'step.stop', index })
        index++
        status = 'requires_action'
      }
      if (wantsTool) {
        const edit =
          (forced?.includes('edit_image') || /\b(edit|change|darker)\b/i.test(prompt)) &&
          tools.includes('edit_image')
        const video = again || (VIDEO_WORDS.test(prompt) && tools.includes('create_video'))
        const tool =
          forced?.[0] ??
          (video
            ? 'create_video'
            : edit
              ? 'edit_image'
              : tools.includes('create_image')
                ? 'create_image'
                : null)
        if (tool) {
          const ids = prompt.match(/img_\d+/g)
          const args =
            tool === 'create_video'
              ? { prompt: `Gemini clip: ${prompt}`, image_ids: ids ?? null }
              : tool === 'edit_image'
                ? { prompt: `Edit: ${prompt}`, image_ids: ['img_1'] }
                : { prompt: `Gemini picture: ${prompt}` }
          // Tests only (1.8.3): "pair" makes two calls in one step.
          const calls = /\bpair\b/.test(prompt) && !afterTool ? 2 : 1
          for (let k = 0; k < calls; k++) {
            const callId = k ? `fc${n}b` : `fc${n}`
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
            index++
          }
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
          ...(scenario === 'chatnousage'
            ? {}
            : CHAT_USAGE[scenario]
              ? { usage: CHAT_USAGE[scenario](inTokens) }
              : {
                  usage: {
                    total_input_tokens: inTokens,
                    total_output_tokens: Math.ceil(reply.length / 4),
                    total_thought_tokens: 30,
                    total_tokens: inTokens + Math.ceil(reply.length / 4) + 30
                  }
                })
        }
      })
      res.end()
    })()
  })
  /** A clip is done at "Google" (or it failed there). */
  function finishVideo(v: FakeVideoInteraction): void {
    v.status = v.scenario === 'videofail' ? 'failed' : 'completed'
  }

  async function video(b: Json, scenario: string, res: ServerResponse): Promise<void> {
    const f = (b.response_format ?? {}) as Json
    const model = String(b.model ?? '')
    if (b.store !== false || b.stream !== true)
      return err(
        res,
        400,
        'invalid_request',
        'The fake takes video only with store: false and stream: true.'
      )
    if ('background' in b)
      return err(res, 400, 'invalid_request', 'background isn’t sent for Omni.')
    if ((b.generation_config as Json | undefined)?.video_config)
      return err(res, 400, 'invalid_request', 'task isn’t sent (the docs say prompt first).')
    const m = /^(\d+)s$/.exec(String(f.duration ?? ''))
    const seconds = m ? Number(m[1]) : NaN
    if (!(seconds >= 3 && seconds <= 15))
      return err(res, 400, 'invalid_request', 'duration must be "3s" to "15s".')
    const tps = VIDEO_TPS[String(f.resolution ?? '')]
    if (!tps)
      return err(
        res,
        400,
        'invalid_request',
        `resolution must be one of ${Object.keys(VIDEO_TPS).join(', ')} here.`
      )
    if (f.aspect_ratio !== undefined && f.aspect_ratio !== '16:9' && f.aspect_ratio !== '9:16')
      return err(res, 400, 'invalid_request', 'aspect_ratio must be 16:9 or 9:16.')
    if (scenario === 'payment')
      return err(res, 402, 'payment_required', 'Your Prepay credit balance is depleted.')
    if (scenario === 'rate') return err(res, 429, 'rate_limit_exceeded', 'Resource exhausted.')
    if (scenario === 'blocked')
      return err(res, 400, 'safety', 'Safety violations blocked the request.')
    const input = Array.isArray(b.input) ? (b.input as Json[]) : []
    const images = input.flatMap((s) =>
      Array.isArray(s.content) ? (s.content as Json[]).filter((c) => c.type === 'image') : []
    )
    if (images.length === 2 && seconds > 10)
      return err(res, 400, 'invalid_request', 'First and last frame: 3 to 10 seconds.')
    const id = `v1_omni${++n}`
    const clip =
      scenario === 'badclip'
        ? Buffer.from('not an mp4 at all, just some bytes', 'utf8')
        : scenario === 'bigclip'
          ? fakeMp4(`big:${n}:${'x'.repeat(200 * 1024)}`)
          : fakeMp4(`${lastUserText(input)}:${seconds}:${String(f.resolution)}:${n}`)
    const videoPart: Json =
      scenario === 'uri'
        ? {
            type: 'video',
            mime_type: 'video/mp4',
            uri: 'https://generativelanguage.googleapis.com/v1beta/files/x:download?alt=media'
          }
        : { type: 'video', mime_type: 'video/mp4', data: clip.toString('base64') }
    const v: FakeVideoInteraction = {
      id,
      model,
      status: 'in_progress',
      steps: [
        { type: 'thought', signature: SIGNATURE },
        { type: 'model_output', content: [videoPart] }
      ],
      usage: {
        total_input_tokens: 20 + images.length * 1120,
        input_tokens_by_modality: [
          { modality: 'text', tokens: 20 },
          ...(images.length ? [{ modality: 'image', tokens: images.length * 1120 }] : [])
        ],
        total_output_tokens: tps * seconds,
        output_tokens_by_modality: [{ modality: 'video', tokens: tps * seconds }],
        total_thought_tokens: 400
      },
      scenario
    }
    videos.set(id, v)
    // As Google was seen to do (9b, 1.10.0): nothing at all, not even the
    // headers, until the clip is done (held with holdVideo()).
    if (scenario === 'late') {
      lateHeld++
      for (const r of onLateHeld.splice(0)) r()
      await videoGate()
      if (res.destroyed || res.writableEnded) {
        finishVideo(v)
        return
      }
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    // Accepted, but cut off before its id was sent (it may have been charged).
    if (scenario === 'cutoff') {
      res.write(': keep-alive\n\n')
      setTimeout(() => res.destroy(), 20)
      return
    }
    const send = (data: Json): void => {
      if (!res.destroyed)
        res.write(`event: ${String(data.event_type)}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    send({ event_type: 'interaction.created', interaction: { id, model, status: 'in_progress' } })
    send({ event_type: 'interaction.status_update', interaction_id: id, status: 'in_progress' })
    if (scenario === 'fatstream')
      res.write(`:${' '.repeat(200 * 1024)}` + String.fromCharCode(10, 10))
    if (scenario === 'drop') {
      // Sent, then cut off: the clip is lost (it may have been charged).
      setTimeout(() => res.destroy(), 20)
      return
    }
    await videoGate()
    // The app stopped waiting (closed the stream): the clip still finishes here.
    if (res.destroyed || res.writableEnded) {
      if (v.status === 'in_progress') finishVideo(v)
      return
    }
    finishVideo(v)
    if (v.status === 'failed') {
      send({ event_type: 'interaction.completed', interaction: { id, model, status: 'failed' } })
      res.end()
      return
    }
    send({ event_type: 'step.start', index: 0, step: { type: 'thought' } })
    send({ event_type: 'step.stop', index: 0 })
    send({ event_type: 'step.start', index: 1, step: { type: 'model_output' } })
    send({ event_type: 'step.delta', index: 1, delta: videoPart })
    send({ event_type: 'step.stop', index: 1 })
    send({
      event_type: 'interaction.completed',
      interaction: {
        id,
        model,
        status: 'completed',
        ...(scenario === 'nousage' ? {} : { usage: v.usage })
      }
    })
    // Everything came, then the connection is reset (not closed cleanly).
    if (scenario === 'resetafter') setTimeout(() => res.destroy(), 20)
    else res.end()
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}/v1beta`,
    calls,
    bodies,
    videos,
    holdVideo: () => {
      videoHeld ??= []
    },
    releaseVideo: () => {
      const waiting = videoHeld ?? []
      videoHeld = null
      for (const r of waiting) r()
    },
    whenHeld: () =>
      lateHeld > 0 ? Promise.resolve() : new Promise<void>((r) => onLateHeld.push(r)),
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
