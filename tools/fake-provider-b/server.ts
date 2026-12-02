// "Fakeco": a fake second provider for tests and `--fixtures --fake-providers`
// (never in the packaged app). It works differently from OpenAI on purpose,
// so the app's chat, sessions, images, jobs and costs are shown not to depend
// on anything OpenAI-specific:
//   - its own auth header (X-Fakeco-Key) and request shapes;
//   - chat streamed as its own SSE events (`token`, `call`, `end`), with
//     function tools but no image tool of its own;
//   - images and videos as long-running jobs: POST /v2/jobs → an id, GET
//     /v2/jobs/{id} until it's ready, results downloaded from a URL it returns
//     (GET /files/…, which must arrive WITHOUT the key);
//   - prices in its own credits per megapixel, per image and per second.
// Scenarios: X-Fake-Scenario header, or the key `fk-<scenario>-…`.
//   slow   jobs take several checks;   fail   jobs fail;   redirect   a
//   result URL redirects elsewhere;    big    a result larger than allowed.

import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fakePng } from '../fake-openai/responses'

type Json = Record<string, unknown>

export interface FakecoCall {
  method: string
  path: string
  /** The request had the Fakeco key (never recorded itself). */
  keyed: boolean
  /** It had any Authorization header at all. */
  authorization: boolean
  at: number
}

export interface FakeJob {
  id: string
  kind: 'image' | 'video'
  model: string
  prompt: string
  count: number
  refs: number
  /** sha256 (first 12 hex) of each reference's bytes, in order. */
  refHashes: string[]
  /** A mask came with it. */
  mask: boolean
  checks: number
  cancelled: boolean
  scenario: string
}

export interface FakecoServer {
  base: string
  calls: FakecoCall[]
  jobs: Map<string, FakeJob>
  /** Chat request bodies (for tests). */
  chats: Json[]
  setScenario(s: string): void
  close(): Promise<void>
}

export const FAKECO_KEY = 'fk-ok-0123456789abcdef'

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

const IMAGE_WORDS = /\b(image|picture|draw|photo|make|create|edit|change|darker|video|animate)\w*/i
// The app's own "[Attached: Image 1 = img_…]" line (Phase 14b) isn't the user's words.
const said = (t: string): string => t.replace(/\[Attached: [^\]]*\]/g, '')

export async function startFakeco(opts: { scenario?: string } = {}): Promise<FakecoServer> {
  let current = opts.scenario ?? 'ok'
  const calls: FakecoCall[] = []
  const jobs = new Map<string, FakeJob>()
  const chats: Json[] = []
  let port = 0
  let n = 0
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const key = String(req.headers['x-fakeco-key'] ?? '')
    const scenario =
      String(req.headers['x-fake-scenario'] ?? '') || /^fk-([a-z]+)-/.exec(key)?.[1] || current
    calls.push({
      method: req.method ?? 'GET',
      path: url.pathname,
      keyed: !!key,
      authorization: !!req.headers.authorization,
      at: Date.now()
    })
    void (async () => {
      // Result files: served without any key (the app must not send one here).
      const file = /^\/files\/([a-z0-9_]+)\.(png|mp4)$/.exec(url.pathname)
      if (req.method === 'GET' && file) {
        if (scenario === 'redirect') {
          res.writeHead(302, { Location: 'https://example.invalid/elsewhere.png' })
          res.end()
          return
        }
        const bytes = file[2] === 'mp4' ? Buffer.from('fake-mp4-bytes') : fakePng(file[1], 48)
        const big = scenario === 'big' ? Buffer.alloc(3 * 1024 * 1024) : null
        res.writeHead(200, { 'Content-Type': file[2] === 'mp4' ? 'video/mp4' : 'image/png' })
        res.end(big ?? bytes)
        return
      }
      if (!key) return json(res, 401, { problem: 'missing key', code: 'unauthenticated' })
      if (key.startsWith('fk-bad'))
        return json(res, 403, { problem: 'key not valid', code: 'forbidden' })
      const body = await readBody(req)
      if (req.method === 'GET' && url.pathname === '/v2/catalog')
        return json(res, 200, {
          models: ['fakeco-chat-1', 'fakeco-image-pro', 'fakeco-image-lite', 'fakeco-video-1']
        })
      if (req.method === 'POST' && url.pathname === '/v2/chat') {
        const b = body ?? {}
        chats.push(b)
        const msgs = Array.isArray(b.messages) ? (b.messages as Json[]) : []
        const last = msgs[msgs.length - 1]
        const tools = Array.isArray(b.tools) ? (b.tools as Json[]).map((t) => String(t.name)) : []
        const userText = [...msgs].reverse().find((m) => m.who === 'user')?.text
        const prompt = typeof userText === 'string' ? userText : ''
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        const send = (event: string, data: unknown): void => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        }
        const afterTool = last?.who === 'tool'
        const reply = afterTool
          ? 'All done. '
          : IMAGE_WORDS.test(said(prompt))
            ? 'On it. '
            : `Fakeco heard: ${prompt}`
        for (const w of reply.match(/\S+\s*/g) ?? []) send('token', { t: w })
        if (!afterTool && IMAGE_WORDS.test(said(prompt))) {
          const video = /\bvideo|animate\b/i.test(prompt) && tools.includes('create_video')
          const edit =
            (b.force === 'edit_image' || /\b(edit|change|darker)\b/i.test(prompt)) &&
            tools.includes('edit_image')
          // The image the user attached to edit, when the message says so.
          const target = /= (img_\d+) \(the image to edit/.exec(prompt)?.[1] ?? 'img_1'
          const tool = video
            ? 'create_video'
            : edit
              ? 'edit_image'
              : tools.includes('create_image')
                ? 'create_image'
                : null
          if (tool)
            send('call', {
              id: `fc_${++n}`,
              tool,
              input:
                tool === 'edit_image'
                  ? {
                      prompt: `Edit: ${prompt}`,
                      // The image to edit first, then every other image attached with the message.
                      image_ids: [
                        target,
                        ...[
                          ...(/\[Attached: ([^\]]*)\]/.exec(prompt)?.[1] ?? '').matchAll(/img_\d+/g)
                        ]
                          .map((m) => m[0])
                          .filter((x) => x !== target)
                      ]
                    }
                  : tool === 'create_video'
                    ? { prompt, image_id: null }
                    : { prompt: `Fakeco picture: ${prompt}`, count: null }
            })
        }
        send('end', {
          usage: {
            in: Math.ceil(JSON.stringify(msgs).length / 4),
            out: Math.ceil(reply.length / 4)
          }
        })
        res.end()
        return
      }
      if (req.method === 'POST' && url.pathname === '/v2/jobs') {
        const b = body ?? {}
        const kind = b.kind === 'video' ? 'video' : 'image'
        const model = String(b.model ?? '')
        if (Array.isArray(b.refs) && b.refs.length && model === 'fakeco-image-lite')
          return json(res, 422, {
            problem: 'This model takes no reference images.',
            code: 'unsupported'
          })
        if (b.mask && model !== 'fakeco-inpaint')
          return json(res, 422, { problem: 'This model takes no mask.', code: 'unsupported' })
        const id = `job_${(++n).toString(36)}`
        jobs.set(id, {
          id,
          kind,
          model,
          prompt: String(b.prompt ?? ''),
          count: Math.max(1, Math.min(4, Number(b.count ?? 1) || 1)),
          refs: Array.isArray(b.refs) ? b.refs.length : 0,
          refHashes: Array.isArray(b.refs)
            ? (b.refs as unknown[]).map((r) =>
                createHash('sha256')
                  .update(Buffer.from(String(r), 'base64'))
                  .digest('hex')
                  .slice(0, 12)
              )
            : [],
          mask: !!b.mask,
          checks: 0,
          cancelled: false,
          scenario
        })
        return json(res, 202, { job: id, poll_after_ms: 10 })
      }
      const jm = /^\/v2\/jobs\/(job_[a-z0-9]+)$/.exec(url.pathname)
      if (jm) {
        const j = jobs.get(jm[1])
        if (!j) return json(res, 404, { problem: 'no such job', code: 'not_found' })
        if (req.method === 'DELETE') {
          j.cancelled = true
          return json(res, 200, { state: 'cancelled' })
        }
        j.checks++
        if (j.cancelled) return json(res, 200, { state: 'cancelled' })
        if (j.scenario === 'fail')
          return json(res, 200, {
            state: 'failed',
            problem: 'The render failed.',
            code: 'render_failed'
          })
        const need = j.scenario === 'slow' ? 4 : 1
        if (j.checks < need)
          return json(res, 200, {
            state: j.checks === 1 ? 'queued' : 'working',
            progress: j.checks / need
          })
        const ext = j.kind === 'video' ? 'mp4' : 'png'
        return json(res, 200, {
          state: 'ready',
          progress: 1,
          outputs: Array.from({ length: j.kind === 'video' ? 1 : j.count }, (_, i) => ({
            url: `http://127.0.0.1:${port}/files/${j.id}_${i}.${ext}`,
            mime: j.kind === 'video' ? 'video/mp4' : 'image/png'
          })),
          billing:
            j.kind === 'video'
              ? { seconds: 4 }
              : j.model === 'fakeco-image-pro'
                ? { credits: 2 * j.count, megapixels: 1.05 * j.count }
                : { images: j.count }
        })
      }
      json(res, 404, {
        problem: `No such endpoint: ${req.method} ${url.pathname}`,
        code: 'not_found'
      })
    })()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}/v2`,
    calls,
    jobs,
    chats,
    setScenario: (s) => {
      current = s
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  }
}
