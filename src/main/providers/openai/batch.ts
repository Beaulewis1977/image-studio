// OpenAI's Batch API for images (Phase 15; checked 2026-12-04 against
// https://developers.openai.com/api/docs/guides/batch, the Batches and Files
// references and the pricing page). A batch is a .jsonl input file (purpose
// "batch") of /v1/images/generations requests, one model per file, up to
// 50,000 requests and 200 MB; results come back as a .jsonl output file (each
// line with its image as base64) and an error file, in any order, matched by
// custom_id. Only GPT Image 2.5 Sunburst and Flare (and their 2026-09-08
// snapshots) are supported. Everything stays on the API base: /files,
// /files/{id}/content and /batches.

import { createWriteStream, openAsBlob } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { costOf, familyOf, type PriceEntry, type PriceTable } from '@shared/pricing'
import type { Cost, UsageLine } from '@shared/providers/types'
import type { BatchImageLine, BatchInfo, ImageBatchOps, ImageOptions } from '../types'
import type { OpenAIClient } from './client'
import { OPENAI_ID } from './ids'
import { imagesUsage } from './images'
import { boundImage, estimateImage } from './prices'

/** Batch rates (half of standard), per 1M tokens: [model, image input, image output, text input]. */
const BATCH_ROWS: [string, number, number, number][] = [
  ['gpt-image-2.5-sunburst', 4, 15, 2.5],
  ['gpt-image-2.5-flare', 4, 15, 2.5]
]
export const BATCH_PRICES_CHECKED = '2026-12-04'

export function openaiBatchPrices(): PriceTable {
  const entries: PriceEntry[] = []
  for (const [model, ii, io, ti] of BATCH_ROWS)
    entries.push(
      { model, unit: 'image_input_token', usd: ii, per: 1_000_000 },
      { model, unit: 'image_output_token', usd: io, per: 1_000_000 },
      { model, unit: 'image_text_input_token', usd: ti, per: 1_000_000 }
    )
  return {
    provider: OPENAI_ID,
    checked: BATCH_PRICES_CHECKED,
    sources: ['https://developers.openai.com/api/docs/pricing'],
    entries
  }
}

const BATCH_TABLE = openaiBatchPrices()

/** Usage lines at batch price. */
const price = (lines: UsageLine[]): Cost => costOf(lines, { [OPENAI_ID]: BATCH_TABLE })

/** The batch statuses after which nothing more runs. */
const ENDED = new Set(['completed', 'failed', 'expired', 'cancelled'])

type Json = Record<string, unknown>

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const secs = (v: unknown): number | null => (typeof v === 'number' && v > 0 ? v * 1000 : null)

export function batchInfo(raw: unknown): BatchInfo {
  const b = (raw ?? {}) as Json
  const status = str(b.status) ?? 'unknown'
  const counts = (b.request_counts ?? {}) as Json
  const u = b.usage as Json | null | undefined
  const errs = ((b.errors as Json | null)?.data ?? []) as Json[]
  const meta: Record<string, string> = {}
  for (const [k, v] of Object.entries((b.metadata ?? {}) as Json))
    if (typeof v === 'string') meta[k] = v
  return {
    id: str(b.id) ?? '',
    status,
    ended: ENDED.has(status),
    refused: status === 'failed',
    inputFileId: str(b.input_file_id),
    outputFileId: str(b.output_file_id),
    errorFileId: str(b.error_file_id),
    createdAt: secs(b.created_at) ?? 0,
    endedAt:
      secs(b.completed_at) ?? secs(b.failed_at) ?? secs(b.expired_at) ?? secs(b.cancelled_at),
    counts: {
      total: num(counts.total),
      completed: num(counts.completed),
      failed: num(counts.failed)
    },
    usage:
      u && typeof u === 'object'
        ? { input: num(u.input_tokens), output: num(u.output_tokens) }
        : null,
    errors: errs.length
      ? errs
          .slice(0, 5)
          .map(
            (e) => `${e.line ? `Line ${String(e.line)}: ` : ''}${String(e.message ?? e.code ?? '')}`
          )
          .join(' ')
      : null,
    metadata: meta
  }
}

function options(l: BatchImageLine): ImageOptions {
  return {
    size: l.size,
    quality: l.quality,
    count: 1,
    format: l.format,
    partialImages: 0,
    extras: {}
  }
}

/** The most a decoded image may be (bytes). */
const MAX_IMAGE_BYTES = 64 * 1024 * 1024

export function createOpenAIBatchOps(client: () => OpenAIClient): ImageBatchOps {
  return {
    line(l) {
      const edit = !!l.images?.length
      return JSON.stringify({
        custom_id: l.customId,
        method: 'POST',
        url: edit ? '/v1/images/edits' : '/v1/images/generations',
        body: {
          model: l.model,
          // Option B: the reference images by file id (the edits endpoint's JSON form).
          ...(edit ? { images: l.images!.map((file_id) => ({ file_id })) } : {}),
          prompt: l.prompt,
          size: l.size,
          quality: l.quality,
          output_format: l.format,
          output_compression: l.compression,
          n: 1
        }
      })
    },

    parseResult(text, model) {
      let x: Json
      try {
        x = JSON.parse(text) as Json
      } catch {
        return null
      }
      const customId = str(x.custom_id)
      if (!customId) return null
      const err = x.error as Json | null | undefined
      const res = x.response as Json | null | undefined
      const body = (res?.body ?? null) as Json | null
      const usage = body?.usage ? price(imagesUsage(model, body.usage)) : null
      if (err)
        return {
          customId,
          ok: false,
          code: str(err.code) ?? 'error',
          message: str(err.message) ?? 'The request failed.',
          cost: usage
        }
      const status = num(res?.status_code)
      if (status !== 200 || !body) {
        const e = (body?.error ?? {}) as Json
        return {
          customId,
          ok: false,
          code: str(e.code) ?? str(e.type) ?? `http_${status}`,
          message: str(e.message) ?? `OpenAI answered ${status}.`,
          cost: usage
        }
      }
      const b64 = str(((body.data as Json[] | undefined) ?? [])[0]?.b64_json)
      if (!b64 || b64.length > (MAX_IMAGE_BYTES * 4) / 3 + 4)
        return {
          customId,
          ok: false,
          code: 'no_image',
          message: 'No image came back.',
          cost: usage
        }
      return {
        customId,
        ok: true,
        image: Buffer.from(b64, 'base64'),
        cost: usage ?? price([]),
        format: str(body.output_format)
      }
    },

    price,

    estimate(l) {
      const o = options(l)
      const dims = l.imageDims ?? []
      const estimate = estimateImage(l.model, o, l.prompt.length, dims)
      const bound = boundImage(l.model, o, Buffer.byteLength(l.prompt, 'utf8'), dims)
      if (!estimate || !bound) return null
      return { estimate, bound }
    },

    usageBound(model, usage) {
      const fam = familyOf(model)
      const row = BATCH_ROWS.find((r) => r[0] === fam)
      if (!row) return Infinity
      const dearIn = Math.max(row[1], row[3])
      return (usage.input * dearIn + usage.output * row[2]) / 1_000_000
    },

    async uploadInput(file, signal) {
      const form = new FormData()
      form.append('purpose', 'batch')
      form.append('file', await openAsBlob(file, { type: 'application/jsonl' }), 'batch.jsonl')
      const res = await client().request<Json>('POST', '/files', {
        form,
        signal,
        timeoutMs: 15 * 60_000
      })
      const id = str(res?.id)
      if (!id || !/^file-[A-Za-z0-9_-]{1,200}$/.test(id))
        throw new Error('OpenAI didn’t give the uploaded file an id.')
      return id
    },

    async uploadImage(file, mime, signal) {
      const form = new FormData()
      form.append('purpose', 'vision')
      // Kept 30 days at most (the app uploads it again after 25).
      form.append('expires_after[anchor]', 'created_at')
      form.append('expires_after[seconds]', String(30 * 24 * 3600))
      const name =
        mime === 'image/png'
          ? 'reference.png'
          : mime === 'image/webp'
            ? 'reference.webp'
            : 'reference.jpg'
      form.append('file', await openAsBlob(file, { type: mime }), name)
      const res = await client().request<Json>('POST', '/files', {
        form,
        signal,
        timeoutMs: 5 * 60_000
      })
      const id = str(res?.id)
      if (!id || !/^file-[A-Za-z0-9_-]{1,200}$/.test(id))
        throw new Error('OpenAI didn’t give the reference image an id.')
      return id
    },

    async create(inputFileId, metadata, edits) {
      const res = await client().request<Json>('POST', '/batches', {
        body: {
          input_file_id: inputFileId,
          endpoint: edits ? '/v1/images/edits' : '/v1/images/generations',
          completion_window: '24h',
          metadata
        },
        timeoutMs: 120_000
      })
      return batchInfo(res)
    },

    async get(id) {
      return batchInfo(await client().request<Json>('GET', `/batches/${id}`))
    },

    async list(after) {
      const res = await client().request<Json>('GET', '/batches', {
        query: [['limit', '100'], ...(after ? ([['after', after]] as [string, string][]) : [])]
      })
      const data = Array.isArray(res?.data) ? (res.data as unknown[]).map(batchInfo) : []
      return { data, more: res?.has_more === true }
    },

    async cancel(id) {
      return batchInfo(
        await client().request<Json>('POST', `/batches/${id}/cancel`, { timeoutMs: 120_000 })
      )
    },

    async download(fileId, to, signal) {
      const { res, done } = await client().stream('GET', `/files/${fileId}/content`, {
        accept: 'application/octet-stream',
        signal,
        timeoutMs: 120_000
      })
      if (!res.body) {
        done()
        throw new Error('The results file came back empty.')
      }
      // Nothing for 2 minutes: the download is stopped (it's tried again later).
      let timer: NodeJS.Timeout | undefined
      const stall = (): void => {
        clearTimeout(timer)
        timer = setTimeout(done, 120_000)
      }
      let size = 0
      const count = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length
          stall()
          cb(null, chunk)
        }
      })
      stall()
      try {
        await pipeline(
          Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>),
          count,
          createWriteStream(to, { flags: 'wx' })
        )
      } finally {
        clearTimeout(timer)
        done()
      }
      return size
    }
  }
}
