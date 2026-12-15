// The OpenAI API client. Only these endpoints, only on the API base
// (https://api.openai.com/v1, or the local fake server in fixtures mode and
// tests), with the key in the Authorization header and nowhere else.
//
// Endpoints, checked against https://developers.openai.com/api/reference on
// 2026-11-18:
//   GET  /models                      the models the key can use
//   POST /responses                   chat (streamed; background when resumable)
//   GET  /responses/{id}              a background response (?stream=true&starting_after=N resumes)
//   POST /responses/{id}/cancel       stop a background response
//   POST /images/generations          Direct mode
//   POST /images/edits                Direct mode and the app's edit tool
//   GET  /organization/costs          Admin key, read-only (Phase 5)
//   POST /files                       a batch's input file (multipart; Phase 15, checked 2026-12-04)
//   GET  /files/{id}/content          a batch's results file (streamed to disk)
//   POST /batches, GET /batches       create a batch; list them (to find one after a restart)
//   GET  /batches/{id}, POST /batches/{id}/cancel

import type { KeyKind } from '@shared/types'
import { NetworkBlockedError, outboundAllowed } from '../../core/net-guard'
import {
  answeredTooLarge,
  BodyTooLargeError,
  readBounded,
  type Fetcher,
  type StreamFetcher,
  type StreamResult
} from '../../net/http'
import { classifyApiError, transportError, type ApiErrorInfo } from './errors'
import { cleanError } from '../types'
import type { ApiModel, ModelListResponse } from './catalog'

export const ALLOWED_PATHS = [
  '/models',
  '/responses',
  '/images/generations',
  '/images/edits',
  '/organization/costs',
  '/files',
  '/batches'
] as const
export type FixedPath = (typeof ALLOWED_PATHS)[number]

/** A response id (resp_…), the only variable part of a path. */
const RESPONSE_PATH = /^\/responses\/resp_[A-Za-z0-9_-]{1,200}(\/cancel)?$/
/** A batch (batch_…) and its cancel; a file's content (file-…): Phase 15. */
const BATCH_PATH = /^\/batches\/batch_[A-Za-z0-9_-]{1,200}(\/cancel)?$/
const FILE_CONTENT_PATH = /^\/files\/file-[A-Za-z0-9_-]{1,200}\/content$/
export type ApiPath =
  FixedPath | `/responses/${string}` | `/batches/${string}` | `/files/${string}/content`

export function pathAllowed(path: string): path is ApiPath {
  return (
    (ALLOWED_PATHS as readonly string[]).includes(path) ||
    RESPONSE_PATH.test(path) ||
    BATCH_PATH.test(path) ||
    FILE_CONTENT_PATH.test(path)
  )
}

/** Paths only the Admin key may call (read-only). */
const ADMIN_PATHS: readonly string[] = ['/organization/costs']

export class OpenAIError extends Error {
  /** OpenAI's words, with every saved key taken out. */
  readonly info: ApiErrorInfo
  constructor(
    info: ApiErrorInfo,
    /** The request may have reached OpenAI (it may have been charged). */
    readonly reached = false
  ) {
    const clean = cleanError(info)
    super(clean.message)
    this.info = clean
    this.name = 'OpenAIError'
  }
}

export interface ClientOptions {
  /** The checked API base (see checkApiBase). */
  base: string
  fetcher: Fetcher
  streamFetcher?: StreamFetcher
  /** The saved key, decrypted in the main process only. null: none saved. */
  getKey: (kind: KeyKind) => Promise<string | null>
  timeoutMs?: number
  userAgent?: string
}

export interface RequestOptions {
  key?: KeyKind
  body?: unknown
  /** A multipart form instead of a JSON body (Files upload). */
  form?: FormData
  /** What a streamed answer is (default: server-sent events). */
  accept?: string
  query?: [string, string][]
  signal?: AbortSignal
  timeoutMs?: number
  maxBytes?: number
  /**
   * Called synchronously as the very last step before the request is sent,
   * once its key is read (the final limits check of a paid request, 1.9.1):
   * it throws to send nothing.
   */
  beforeSend?: () => void
}

/** Small answers (the models list); image answers pass their own cap. */
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

export class OpenAIClient {
  constructor(private readonly opts: ClientOptions) {}

  get base(): string {
    return this.opts.base
  }

  /** A URL for an allowed endpoint. Throws for anything else. */
  url(path: string, query: [string, string][] = []): string {
    if (!pathAllowed(path)) throw new NetworkBlockedError(`${this.opts.base}${path}`)
    const u = new URL(`${this.opts.base}${path}`)
    for (const [k, v] of query) u.searchParams.append(k, v)
    if (!outboundAllowed(u.href, this.opts.base)) throw new NetworkBlockedError(u.href)
    return u.href
  }

  private async prepare(
    method: 'GET' | 'POST',
    path: string,
    o: RequestOptions,
    accept: string
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const admin = ADMIN_PATHS.includes(path)
    const kind = o.key ?? (admin ? 'admin' : 'api')
    if (admin && kind !== 'admin')
      throw new OpenAIError(transportError('blocked', 'That endpoint needs the Admin key.'))
    if (kind === 'admin' && (method !== 'GET' || !admin))
      throw new OpenAIError(transportError('blocked', 'The Admin key is only used to read costs.'))
    let url: string
    try {
      url = this.url(path, o.query)
    } catch (err) {
      throw new OpenAIError(transportError('blocked', (err as Error).message))
    }
    const key = await this.opts.getKey(kind)
    if (!key)
      throw new OpenAIError({
        kind: 'invalid_key',
        title: kind === 'admin' ? 'No Admin key' : 'No API key',
        message:
          kind === 'admin'
            ? 'Add an Admin key in Settings → Providers & accounts.'
            : 'Add your OpenAI API key in Settings → Providers & accounts.',
        retryable: false
      })
    const headers: Record<string, string> = {
      Authorization: `Bearer ${key}`,
      Accept: accept,
      'User-Agent': this.opts.userAgent ?? 'ImageStudio'
    }
    // A form sets its own multipart boundary.
    if (o.body !== undefined && !o.form) headers['Content-Type'] = 'application/json'
    return { url, headers }
  }

  async request<T>(method: 'GET' | 'POST', path: ApiPath, o: RequestOptions = {}): Promise<T> {
    const { url, headers } = await this.prepare(method, path, o, 'application/json')
    this.lastStep(o)
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), o.timeoutMs ?? this.opts.timeoutMs ?? 30_000)
    const signal = o.signal ? AbortSignal.any([o.signal, timeout.signal]) : timeout.signal
    let sent = false
    try {
      sent = true
      const res = await this.opts.fetcher(
        url,
        {
          method,
          headers,
          body: o.form ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
          signal
        },
        o.maxBytes ?? DEFAULT_MAX_BYTES
      )
      let parsed: unknown = res.text
      try {
        parsed = res.text ? (JSON.parse(res.text) as unknown) : null
      } catch {
        // Not JSON: keep the text (an error page).
      }
      if (!res.ok || res.status >= 300)
        throw new OpenAIError(
          classifyApiError(res.status, parsed, res.header('retry-after')),
          false
        )
      return parsed as T
    } catch (err) {
      throw this.wrap(err, o.signal, timeout.signal, sent && method === 'POST', o.maxBytes)
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * A streamed request (SSE). Resolves once the answer has started (status
   * 2xx), with its body for the caller to read; an error status is read
   * (bounded) and thrown as an OpenAIError. `done()` stops the stream (the
   * reader uses it when nothing arrives for too long).
   */
  async stream(
    method: 'GET' | 'POST',
    path: ApiPath,
    o: RequestOptions = {}
  ): Promise<{ res: StreamResult; done: () => void }> {
    const sf = this.opts.streamFetcher
    if (!sf) throw new OpenAIError(transportError('blocked', 'Streaming isn’t set up.'))
    const { url, headers } = await this.prepare(method, path, o, o.accept ?? 'text/event-stream')
    this.lastStep(o)
    const stop = new AbortController()
    const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal
    // Until the answer starts: the usual timeout.
    const startTimer = setTimeout(() => stop.abort(), o.timeoutMs ?? this.opts.timeoutMs ?? 60_000)
    let res: StreamResult
    try {
      res = await sf(url, {
        method,
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal
      })
    } catch (err) {
      clearTimeout(startTimer)
      throw this.wrap(err, o.signal, stop.signal, method === 'POST')
    }
    clearTimeout(startTimer)
    if (!res.ok || res.status >= 300) {
      let text = ''
      try {
        text = await readBounded(res.body, 256 * 1024)
      } catch {
        // Too large or cut off: classify by status alone.
      }
      let parsed: unknown = text
      try {
        parsed = text ? (JSON.parse(text) as unknown) : null
      } catch {
        // keep the text
      }
      throw new OpenAIError(classifyApiError(res.status, parsed, res.header('retry-after')), false)
    }
    return { res, done: () => stop.abort() }
  }

  /**
   * A paid request's last step (1.9.1), outside the request's try so its
   * refusal is never taken for a request that went: stopped while its key was
   * read (nothing has left the PC: not charged), then its final check.
   * Nothing is awaited from here to the request.
   */
  private lastStep(o: RequestOptions): void {
    if (!o.beforeSend) return
    if (o.signal?.aborted) throw new OpenAIError(transportError('cancelled'), false)
    o.beforeSend()
  }

  private wrap(
    err: unknown,
    outer: AbortSignal | undefined,
    own: AbortSignal,
    reached: boolean,
    /** The answer's size limit (an answer read whole). */
    limit = DEFAULT_MAX_BYTES
  ): OpenAIError {
    if (err instanceof OpenAIError) return err
    if (err instanceof NetworkBlockedError)
      return new OpenAIError(transportError('blocked', err.message))
    // An answer OpenAI made and sent whole, over the app's limit for one reply
    // (1.9.2): it was made, so it's counted at what was held for it.
    if (reached && answeredTooLarge(err))
      return new OpenAIError(tooLargeToKeep('OpenAI', limit), true)
    if (err instanceof BodyTooLargeError)
      return new OpenAIError(
        { kind: 'unknown', title: 'Answer too large', message: err.message, retryable: false },
        reached
      )
    if (outer?.aborted) return new OpenAIError(transportError('cancelled'), reached)
    if (own.aborted) return new OpenAIError(transportError('timeout'), reached)
    return new OpenAIError(transportError('network', (err as Error)?.message), reached)
  }

  /** GET /v1/models: the models this key can use. */
  async listModels(signal?: AbortSignal): Promise<ApiModel[]> {
    const res = await this.request<ModelListResponse>('GET', '/models', { signal })
    if (!res || !Array.isArray(res.data))
      throw new OpenAIError({
        kind: 'unknown',
        title: 'Unexpected answer',
        message: 'OpenAI’s models list wasn’t in the expected form.',
        retryable: true
      })
    return res.data.filter((m): m is ApiModel => !!m && typeof m.id === 'string')
  }
}

/**
 * An answer OpenAI made and sent whole, over the app's limit for one reply
 * (1.9.2): nothing in it could be read. It's counted at what was held for it.
 */
export function tooLargeToKeep(who: string, limit: number): ApiErrorInfo {
  return {
    kind: 'unknown',
    title: 'Too large to keep',
    message: `${who} sent back more than the app’s ${Math.round(limit / 1024 / 1024)} MB limit for one reply, so it couldn’t be read and nothing in it was saved. It’s counted at what was held for it, and may have been charged. Ask for fewer images or a smaller size.`,
    retryable: false,
    tooLarge: true
  }
}
