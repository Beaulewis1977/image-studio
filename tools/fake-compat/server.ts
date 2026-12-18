// A fake OpenAI-compatible server (Phase 10a) for tests and fixtures mode:
// never a real API, nothing charged. It speaks the common subset custom
// endpoints share (research of 2026-11-30): `GET /v1/models`,
// `POST /v1/chat/completions` streamed as SSE ending in `data: [DONE]` (usage
// in a last chunk with no choices when asked with stream_options), tool calls
// as `tool_calls` fragments, and `POST /v1/images/generations` (b64_json).
// It checks what the app must do: the key only in `Authorization: Bearer`,
// `n: 1` for images, no `strict` on tools.
//
// Scenarios: the key `fake-compat-<scenario>-…` (or setScenario()):
//   ok · invalid (401) · echo (401 with the key in its text) · broke (402) · busy (429 with Retry-After) ·
//   nousage (no usage, even when asked) · strict (400 for stream_options) ·
//   midstream (an `error` inside the 200 stream, after some text) ·
//   cutoff (the stream ends with no finish and no [DONE]) ·
//   halfusage (usage with input tokens only) · twoimages (two create_image calls in one step) ·
//   imglink (the image comes back as a link on this server) ·
//   imgother (a link on another host) · imgbad (bytes that aren't an image) ·
//   noids (tool calls come without ids; with "again" in the message, the model
//   asks for a second picture in its next step: 1.9.2)
// No key at all is allowed (a local server), as `ok`.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fakePng } from '../fake-openai/responses'
import { echoed, isScripted, scriptedCalls, stepOf } from '../fake-script'

type Json = Record<string, unknown>

export const FAKE_COMPAT_KEY = 'fake-compat-ok-0123456789'
export const FAKE_COMPAT_MODELS = ['fake-chat-mini', 'fake-chat-vision', 'fake-image-1']

const IMAGE_WORDS = /\b(draw|image|picture|photo|paint)\b/i
// The app's own "[Attached: Image 1 = img_…]" line (Phase 14b) isn't the user's words.
const said = (t: string): string => t.replace(/\[Attached: [^\]]*\]/g, '')

export interface FakeCompatCall {
  method: string
  path: string
  authorization: string | null
  body: Json | null
}

export interface FakeCompat {
  base: string
  calls: FakeCompatCall[]
  setScenario(s: string | null): void
  close(): Promise<void>
}

function readBody(req: IncomingMessage): Promise<Json | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const t = Buffer.concat(chunks).toString('utf8')
      try {
        resolve(t ? (JSON.parse(t) as Json) : null)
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

const fail = (res: ServerResponse, status: number, message: string, code?: string): void =>
  json(res, status, {
    error: { message, type: 'invalid_request_error', ...(code ? { code } : {}) }
  })

export async function startFakeCompat(): Promise<FakeCompat> {
  const calls: FakeCompatCall[] = []
  let fixed: string | null = null
  let n = 0
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://x')
      const body = req.method === 'POST' ? await readBody(req) : null
      const authorization = req.headers.authorization ?? null
      calls.push({ method: req.method ?? '', path: url.pathname, authorization, body })
      if (req.method === 'GET' && url.pathname.startsWith('/files/')) {
        res.writeHead(200, { 'Content-Type': 'image/png' })
        res.end(fakePng(url.pathname))
        return
      }
      if (authorization !== null && !/^Bearer \S+$/.test(authorization))
        return fail(res, 401, 'Malformed Authorization header.')
      const key = authorization?.slice(7) ?? ''
      const scenario = fixed ?? (/^fake-compat-([a-z]+)-/.exec(key)?.[1] || 'ok')
      if (scenario === 'invalid') return fail(res, 401, 'Incorrect API key provided.')
      // Some servers echo the key in their error text.
      if (scenario === 'echo') return fail(res, 401, `Incorrect API key provided: ${key}.`)
      if (scenario === 'broke') return fail(res, 402, 'Insufficient credits.')
      if (scenario === 'busy')
        return json(res, 429, { error: { message: 'Slow down.' } }, { 'Retry-After': '3' })
      if (req.method === 'GET' && url.pathname === '/v1/models')
        return json(res, 200, {
          object: 'list',
          data: FAKE_COMPAT_MODELS.map((id) => ({ id, object: 'model', owned_by: 'fake' }))
        })
      if (req.method === 'POST' && url.pathname === '/v1/images/generations') {
        const b = body ?? {}
        if (b.n !== 1) return fail(res, 400, 'n must be 1 here.')
        if (!FAKE_COMPAT_MODELS.includes(String(b.model)))
          return fail(res, 404, 'No such model.', 'model_not_found')
        const prompt = String(b.prompt ?? '')
        if (scenario === 'imglink')
          return json(res, 200, { data: [{ url: `http://${req.headers.host}/files/${++n}.png` }] })
        if (scenario === 'imgother')
          return json(res, 200, { data: [{ url: 'https://cdn.example.com/a.png' }] })
        if (scenario === 'imgbad')
          return json(res, 200, {
            data: [{ b64_json: Buffer.from('not a picture').toString('base64') }]
          })
        return json(res, 200, {
          created: 1,
          data: [
            { b64_json: fakePng(prompt).toString('base64'), revised_prompt: `Fake: ${prompt}` }
          ]
        })
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        const b = body ?? {}
        if (scenario === 'strict' && b.stream_options !== undefined)
          return fail(res, 400, 'Unrecognized request argument supplied: stream_options')
        if (!FAKE_COMPAT_MODELS.includes(String(b.model)))
          return fail(res, 404, 'No such model.', 'model_not_found')
        const tools = Array.isArray(b.tools) ? (b.tools as Json[]) : []
        if (tools.some((t) => (t.function as Json | undefined)?.strict !== undefined))
          return fail(res, 400, 'strict isn’t supported here.')
        const msgs = Array.isArray(b.messages) ? (b.messages as Json[]) : []
        // Tests only (Phase 12b): an error that quotes what the request held.
        const echo = echoed(msgs)
        if (echo) return fail(res, 400, `Bad message near “${echo}”.`)
        const last = msgs[msgs.length - 1]
        const lastUser = [...msgs].reverse().find((m) => m.role === 'user')
        const userText =
          typeof lastUser?.content === 'string'
            ? lastUser.content
            : Array.isArray(lastUser?.content)
              ? (lastUser.content as Json[])
                  .filter((p) => p.type === 'text')
                  .map((p) => String(p.text))
                  .join('\n')
              : ''
        const afterTool = last?.role === 'tool' || /^\[Images from/.test(userText)
        const names = tools.map((t) => String((t.function as Json | undefined)?.name))
        // Tests only (Phase 12b): scripted calls (tools/fake-script.ts), the
        // step counted by the runs of tool results after the user's message.
        const userAt = msgs.lastIndexOf(lastUser as Json)
        const scripted = isScripted(userText)
          ? scriptedCalls(
              userText,
              stepOf(msgs.slice(userAt + 1), (m) => m.role === 'tool'),
              names
            )
          : null
        // noids: after its first picture, "again" asks for a second one (1.9.2).
        const again =
          scenario === 'noids' &&
          afterTool &&
          /\bagain\b/i.test(said(userText)) &&
          msgs.filter((m) => m.role === 'tool').length === 1 &&
          names.includes('create_image')
        const wantsImage =
          !scripted &&
          ((!afterTool && IMAGE_WORDS.test(said(userText)) && names.includes('create_image')) ||
            again)
        const reply = scripted
          ? scripted.length
            ? 'Looking.'
            : 'Done reading.'
          : again
            ? 'One more.'
            : afterTool
              ? 'All done.'
              : wantsImage
                ? 'On it.'
                : `Fake heard: ${userText}`
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        const chunk = (d: Json): void => {
          res.write(
            `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', ...d })}\n\n`
          )
        }
        const words = reply.match(/\S+\s*/g) ?? []
        for (const [i, w] of words.entries()) {
          chunk({ choices: [{ index: 0, delta: { content: w } }] })
          if (scenario === 'midstream' && i === 0) {
            res.write(
              `data: ${JSON.stringify({ error: { code: 502, message: 'Upstream failed.' } })}\n\n`
            )
            res.end()
            return
          }
        }
        if (scenario === 'cutoff') {
          res.end()
          return
        }
        if (wantsImage) {
          const args = JSON.stringify({ prompt: `Fake picture: ${userText}`, count: null })
          const id = `call_${++n}`
          // Split in fragments, as servers stream them.
          chunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      // noids: a server that sends none (the app makes its own).
                      ...(scenario === 'noids' ? {} : { id }),
                      type: 'function',
                      function: { name: 'create_image', arguments: '' }
                    }
                  ]
                }
              }
            ]
          })
          chunk({
            choices: [
              {
                index: 0,
                delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(0, 10) } }] }
              }
            ]
          })
          chunk({
            choices: [
              {
                index: 0,
                delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(10) } }] }
              }
            ]
          })
        }
        // twoimages: a second create_image call in the same step.
        if (wantsImage && scenario === 'twoimages')
          chunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 1,
                      id: `call_${++n}`,
                      type: 'function',
                      function: {
                        name: 'create_image',
                        arguments: JSON.stringify({ prompt: 'A second picture', count: null })
                      }
                    }
                  ]
                }
              }
            ]
          })
        // Tests only (Phase 12b): the scripted calls for this step.
        for (const [k, c] of (scripted ?? []).entries())
          chunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: k,
                      id: `call_s${++n}`,
                      type: 'function',
                      function: { name: c.name, arguments: JSON.stringify(c.args) }
                    }
                  ]
                }
              }
            ]
          })
        chunk({
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: wantsImage || scripted?.length ? 'tool_calls' : 'stop'
            }
          ]
        })
        const opts = b.stream_options as Json | undefined
        if (opts?.include_usage === true && scenario !== 'nousage')
          chunk({
            choices: [],
            usage: {
              prompt_tokens: Math.ceil(JSON.stringify(msgs).length / 4),
              // halfusage: input only (no output count).
              ...(scenario === 'halfusage'
                ? {}
                : { completion_tokens: Math.ceil(reply.length / 4) }),
              total_tokens: 0
            }
          })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      fail(res, 404, `No route ${req.method} ${url.pathname}`)
    })()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}/v1`,
    calls,
    setScenario: (s) => {
      fixed = s
    },
    close: () =>
      new Promise((r) => {
        server.closeAllConnections()
        server.close(() => r())
      })
  }
}
