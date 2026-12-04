// The fake Files and Batch API (Phase 15), in the real API's shapes (checked
// 2026-12-04 against https://developers.openai.com/api/docs/guides/batch and
// the Batches and Files references):
//   POST /v1/files (multipart: purpose, file), GET /v1/files/{id}/content,
//   POST /v1/batches, GET /v1/batches (newest first, limit, after),
//   GET /v1/batches/{id}, POST /v1/batches/{id}/cancel.
// A batch moves validating → in_progress → finalizing → completed only when
// a test says so (advance / finish), or, with `auto` (fixtures mode), one
// step on every GET. Each result line carries a real 1600 × 1200 JPEG.

import type { IncomingMessage, ServerResponse } from 'node:http'
import { solidJpeg } from './jpeg'

type Json = Record<string, unknown>

interface FakeFile {
  id: string
  purpose: string
  filename: string
  bytes: Buffer
  createdAt: number
}

interface FakeBatch {
  obj: Json
  lines: Json[]
}

export interface FakeBatchState {
  files: Map<string, FakeFile>
  batches: Map<string, FakeBatch>
  /** Each GET of a batch moves it one step (fixtures mode). */
  auto: boolean
  /**
   * What the next POST /v1/batches does: '400' refuses it, '500' fails
   * without making it, 'made-500' makes it but answers 500 (the app can't
   * tell it was made).
   */
  nextCreate: '400' | '500' | 'made-500' | null
  /** Downloads of results answer with a redirect (must never be followed). */
  redirectDownloads: boolean
  /** Uploads fail with a 500 (nothing made). */
  failUploads: boolean
  /** Bodies of the request lines the app sent, by custom_id (latest batch wins). */
  sent: Map<string, Json>
}

export function newBatchState(auto = false): FakeBatchState {
  return {
    files: new Map(),
    batches: new Map(),
    auto,
    nextCreate: null,
    redirectDownloads: false,
    failUploads: false,
    sent: new Map()
  }
}

let seq = 0
const nextId = (prefix: string): string =>
  `${prefix}${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 8)}`

const nowSec = (): number => Math.floor(Date.now() / 1000)

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text)
  })
  res.end(text)
}

function err(
  res: ServerResponse,
  status: number,
  message: string,
  code: string | null = null
): void {
  send(res, status, { error: { message, type: 'invalid_request_error', param: null, code } })
}

function fileObject(f: FakeFile): Json {
  return {
    id: f.id,
    object: 'file',
    bytes: f.bytes.length,
    created_at: Math.floor(f.createdAt / 1000),
    filename: f.filename,
    purpose: f.purpose,
    status: 'processed'
  }
}

/** Output tokens for 1600 × 1200 (the calculator: low 189, medium 424). */
function outTokens(body: Json): number {
  if (body.size === '1600x1200') return body.quality === 'medium' ? 424 : 189
  return 1056
}

function addFile(
  state: FakeBatchState,
  purpose: string,
  filename: string,
  bytes: Buffer
): FakeFile {
  const f = { id: nextId('file-'), purpose, filename, bytes, createdAt: Date.now() }
  state.files.set(f.id, f)
  return f
}

/** Each custom_id's shade (so thumbnails differ). */
function shade(id: string): number {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return 60 + (h % 160)
}

/** The image the fake returns for a custom_id (tests compare masters with it). */
export function fakeBatchImage(id: string): Buffer {
  return solidJpeg(1600, 1200, shade(id))
}

export interface FinishOptions {
  status?: 'completed' | 'expired' | 'cancelled'
  /** custom_ids that come back as failed requests (moderation). */
  fail?: string[]
  /** custom_ids left undone (expired or cancelled): every other line is done. */
  undone?: string[]
  /** Leave the batch's usage totals out. */
  noUsage?: boolean
}

/** End a batch now: its output and error files are made. */
export function finishBatch(state: FakeBatchState, id: string, o: FinishOptions = {}): void {
  const b = state.batches.get(id)
  if (!b) throw new Error(`No fake batch ${id}`)
  const status = o.status ?? 'completed'
  const fail = new Set(o.fail ?? [])
  const undone = new Set(o.undone ?? [])
  const out: string[] = []
  const errs: string[] = []
  let input = 0
  let output = 0
  let completed = 0
  for (const line of b.lines) {
    const cid = String(line.custom_id)
    const body = (line.body ?? {}) as Json
    if (undone.has(cid)) {
      const code = status === 'cancelled' ? 'batch_cancelled' : 'batch_expired'
      errs.push(
        JSON.stringify({
          id: nextId('batch_req_'),
          custom_id: cid,
          response: null,
          error: {
            code,
            message:
              code === 'batch_expired'
                ? 'This request could not be executed before the completion window expired.'
                : 'This request was cancelled.'
          }
        })
      )
      continue
    }
    if (fail.has(cid)) {
      errs.push(
        JSON.stringify({
          id: nextId('batch_req_'),
          custom_id: cid,
          response: {
            status_code: 400,
            request_id: nextId('req_'),
            body: {
              error: {
                message: 'Your request was rejected by the safety system.',
                type: 'image_generation_user_error',
                param: null,
                code: 'moderation_blocked'
              }
            }
          },
          error: null
        })
      )
      continue
    }
    const textTokens = Math.ceil(String(body.prompt ?? '').length / 4)
    // Option B: each reference image as 1,536 input image tokens.
    const imageTokens = 1536 * (Array.isArray(body.images) ? body.images.length : 0)
    const outT = outTokens(body)
    input += textTokens + imageTokens
    output += outT
    completed++
    out.push(
      JSON.stringify({
        id: nextId('batch_req_'),
        custom_id: cid,
        response: {
          status_code: 200,
          request_id: nextId('req_'),
          body: {
            created: nowSec(),
            background: 'opaque',
            output_format: body.output_format ?? 'png',
            quality: body.quality,
            size: body.size,
            data: [{ b64_json: fakeBatchImage(cid).toString('base64') }],
            usage: {
              input_tokens: textTokens + imageTokens,
              input_tokens_details: { text_tokens: textTokens, image_tokens: imageTokens },
              output_tokens: outT,
              output_tokens_details: { image_tokens: outT, text_tokens: 0 },
              total_tokens: textTokens + imageTokens + outT
            }
          }
        },
        error: null
      })
    )
  }
  const t = nowSec()
  const outFile = out.length
    ? addFile(state, 'batch_output', 'batch_output.jsonl', Buffer.from(out.join('\n') + '\n'))
    : null
  const errFile = errs.length
    ? addFile(state, 'batch_output', 'batch_errors.jsonl', Buffer.from(errs.join('\n') + '\n'))
    : null
  Object.assign(b.obj, {
    status,
    output_file_id: outFile?.id ?? null,
    error_file_id: errFile?.id ?? null,
    request_counts: { total: b.lines.length, completed, failed: b.lines.length - completed },
    usage: o.noUsage
      ? null
      : {
          input_tokens: input,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: output,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: input + output
        },
    ...(status === 'completed' ? { finalizing_at: t, completed_at: t } : {}),
    ...(status === 'expired' ? { expired_at: t } : {}),
    ...(status === 'cancelled' ? { cancelled_at: t } : {})
  })
}

/** One step: validating → in_progress → finalizing → completed (cancelling → cancelled). */
export function advanceBatch(state: FakeBatchState, id: string): void {
  const b = state.batches.get(id)
  if (!b) return
  const s = b.obj.status
  if (s === 'validating') Object.assign(b.obj, { status: 'in_progress', in_progress_at: nowSec() })
  else if (s === 'in_progress')
    Object.assign(b.obj, { status: 'finalizing', finalizing_at: nowSec() })
  else if (s === 'finalizing') finishBatch(state, id)
  else if (s === 'cancelling')
    finishBatch(state, id, { status: 'cancelled', undone: b.lines.map((l) => String(l.custom_id)) })
}

async function formOf(req: IncomingMessage, raw: Buffer): Promise<FormData | null> {
  const type = String(req.headers['content-type'] ?? '')
  if (!type.startsWith('multipart/form-data')) return null
  try {
    return await new Request('http://fake/upload', {
      method: 'POST',
      headers: { 'content-type': type },
      body: raw
    }).formData()
  } catch {
    return null
  }
}

function validate(
  state: FakeBatchState,
  file: FakeFile,
  endpoint: string
): { lines: Json[]; problem: Json | null } {
  const lines: Json[] = []
  const ids = new Set<string>()
  let model: unknown
  const text = file.bytes.toString('utf8').split('\n')
  for (let i = 0; i < text.length; i++) {
    const t = text[i].trim()
    if (!t) continue
    let x: Json
    try {
      x = JSON.parse(t) as Json
    } catch {
      return {
        lines,
        problem: { code: 'invalid_json_line', line: i + 1, message: 'Not valid JSON.' }
      }
    }
    const cid = x.custom_id
    if (typeof cid !== 'string' || ids.has(cid))
      return {
        lines,
        problem: { code: 'duplicate_custom_id', line: i + 1, message: 'custom_id must be unique.' }
      }
    ids.add(cid)
    if (x.url !== endpoint || x.method !== 'POST')
      return {
        lines,
        problem: {
          code: 'mismatched_endpoint',
          line: i + 1,
          message: 'url must match the batch endpoint.'
        }
      }
    const body = (x.body ?? {}) as Json
    // An edit names its images by uploaded file id (purpose vision).
    if (endpoint === '/v1/images/edits') {
      const imgs = Array.isArray(body.images) ? (body.images as Json[]) : []
      if (
        !imgs.length ||
        imgs.some((m) => state.files.get(String(m.file_id ?? ''))?.purpose !== 'vision')
      )
        return {
          lines,
          problem: { code: 'invalid_file', line: i + 1, message: 'An image file_id is not valid.' }
        }
    }
    if (model === undefined) model = body.model
    else if (body.model !== model)
      return {
        lines,
        problem: { code: 'mismatched_model', line: i + 1, message: 'One model per batch.' }
      }
    lines.push(x)
  }
  if (lines.length > 50_000)
    return {
      lines,
      problem: { code: 'too_many_requests', line: null, message: 'At most 50,000 requests.' }
    }
  return { lines, problem: null }
}

export async function handleBatches(
  state: FakeBatchState,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  raw: Buffer | null
): Promise<boolean> {
  const p = url.pathname
  if (req.method === 'POST' && p === '/v1/files') {
    if (state.failUploads) {
      send(res, 500, {
        error: { message: 'The server had an error.', type: 'server_error', code: null }
      })
      return true
    }
    const form = raw ? await formOf(req, raw) : null
    const file = form?.get('file')
    const purpose = form?.get('purpose')
    if (!form || !(file instanceof Blob) || typeof purpose !== 'string') {
      err(res, 400, 'Upload a file with a purpose.')
      return true
    }
    const f = addFile(
      state,
      purpose,
      (file as File).name || 'upload',
      Buffer.from(await file.arrayBuffer())
    )
    send(res, 200, fileObject(f))
    return true
  }
  const content = /^\/v1\/files\/([^/]+)\/content$/.exec(p)
  if (req.method === 'GET' && content) {
    const f = state.files.get(content[1])
    if (!f) {
      err(res, 404, 'No such File object.')
      return true
    }
    if (state.redirectDownloads) {
      res.writeHead(302, { Location: 'https://files.example.com/somewhere' })
      res.end()
      return true
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': f.bytes.length
    })
    res.end(f.bytes)
    return true
  }
  if (req.method === 'POST' && p === '/v1/batches') {
    const body = raw ? (JSON.parse(raw.toString('utf8') || '{}') as Json) : {}
    const mode = state.nextCreate
    state.nextCreate = null
    if (mode === '400') {
      err(res, 400, 'The input file is not valid.', 'invalid_request')
      return true
    }
    if (mode === '500') {
      send(res, 500, {
        error: { message: 'The server had an error.', type: 'server_error', code: null }
      })
      return true
    }
    const file = state.files.get(String(body.input_file_id ?? ''))
    if (!file || file.purpose !== 'batch') {
      err(res, 400, 'The input file is not a batch file.', 'invalid_file')
      return true
    }
    const endpoint = String(body.endpoint ?? '')
    const { lines, problem } = validate(state, file, endpoint)
    for (const l of lines) state.sent.set(String(l.custom_id), (l.body ?? {}) as Json)
    const t = nowSec()
    const obj: Json = {
      id: nextId('batch_'),
      object: 'batch',
      endpoint,
      model: ((lines[0]?.body ?? {}) as Json).model ?? null,
      errors: problem ? { object: 'list', data: [problem] } : null,
      input_file_id: file.id,
      completion_window: '24h',
      status: problem ? 'failed' : 'validating',
      output_file_id: null,
      error_file_id: null,
      created_at: t,
      in_progress_at: null,
      expires_at: t + 86_400,
      finalizing_at: null,
      completed_at: null,
      failed_at: problem ? t : null,
      expired_at: null,
      cancelling_at: null,
      cancelled_at: null,
      request_counts: { total: problem ? 0 : lines.length, completed: 0, failed: 0 },
      usage: null,
      metadata: body.metadata ?? null
    }
    state.batches.set(String(obj.id), { obj, lines })
    // Made, but the answer says it failed.
    if (mode === 'made-500') {
      send(res, 500, {
        error: { message: 'The server had an error.', type: 'server_error', code: null }
      })
      return true
    }
    send(res, 200, obj)
    return true
  }
  if (req.method === 'GET' && p === '/v1/batches') {
    const all = [...state.batches.values()].map((b) => b.obj).reverse()
    const after = url.searchParams.get('after')
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 20)))
    const start = after ? all.findIndex((b) => b.id === after) + 1 : 0
    const page = all.slice(start, start + limit)
    send(res, 200, {
      object: 'list',
      data: page,
      first_id: page[0]?.id ?? null,
      last_id: page.at(-1)?.id ?? null,
      has_more: start + limit < all.length
    })
    return true
  }
  const one = /^\/v1\/batches\/([^/]+)(\/cancel)?$/.exec(p)
  if (one) {
    const b = state.batches.get(one[1])
    if (!b) {
      err(res, 404, 'No such batch.')
      return true
    }
    if (one[2] && req.method === 'POST') {
      if (['validating', 'in_progress', 'finalizing'].includes(String(b.obj.status)))
        Object.assign(b.obj, { status: 'cancelling', cancelling_at: nowSec() })
      send(res, 200, b.obj)
      return true
    }
    if (req.method === 'GET') {
      if (state.auto) advanceBatch(state, one[1])
      send(res, 200, b.obj)
      return true
    }
  }
  return false
}
