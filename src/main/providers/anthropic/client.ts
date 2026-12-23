// The Claude API client (1.13.0). Only these endpoints, only on the API base
// (https://api.anthropic.com/v1, or the local fake server in fixtures mode
// and tests), with the key in the Authorization header and nowhere else.
//
// Endpoints (https://platform.claude.com/docs/en/api/messages/create and
// /api/models/list, checked 2026-12-22):
//   GET  /models      the models the key can use (paged; free)
//   POST /messages    chat, always streamed
//
// Not Anthropic's SDK: it sends a failed request again by itself (twice by
// default), and the app sends exactly one request per OK, with its final
// limits check as the last step before the POST. Nothing here ever retries.

import { parseRetryAfter } from '@shared/errors'
import { NetworkBlockedError, outboundAllowed } from '../../core/net-guard'
import {
  BodyTooLargeError,
  readBounded,
  type Fetcher,
  type StreamFetcher,
  type StreamResult
} from '../../net/http'
import { ProviderError } from '../types'
import { REQUEST_LIMIT_BYTES } from './capabilities'
import { anthropicTransport, classifyAnthropicError } from './errors'

/** The `anthropic-version` header (https://platform.claude.com/docs/en/api/versioning). */
export const API_VERSION = '2026-10-21'
export const ANTHROPIC_PATHS = ['/models', '/messages'] as const
export type AnthropicPath = (typeof ANTHROPIC_PATHS)[number]

/**
 * How long an answer may take to start, or go quiet: Claude can think for
 * minutes with nothing on the stream. Under the 300 s at which Electron's
 * fetch (Undici) ends a request by itself.
 */
export const QUIET_MS = 290_000

const MAX_LIST_BYTES = 8 * 1024 * 1024
const MAX_ERROR_BYTES = 256 * 1024

export interface AnthropicClientOptions {
  /** The checked API base (see checkApiBase). */
  base: string
  fetcher: Fetcher
  streamFetcher: StreamFetcher
  /** The key in use, decrypted in the main process only. null: none saved. */
  getKey: () => Promise<string | null>
  userAgent?: string
  /** QUIET_MS (tests make it small). */
  quietMs?: number
}

/** A model in GET /models (only what the app reads). */
export interface AnthropicApiModel {
  id: string
  display_name?: string
  lifecycle?: string
  retires_at?: string | null
}

export class AnthropicClient {
  constructor(private readonly opts: AnthropicClientOptions) {}

  get quietMs(): number {
    return this.opts.quietMs ?? QUIET_MS
  }

  url(path: string, query: [string, string][] = []): string {
    if (!(ANTHROPIC_PATHS as readonly string[]).includes(path))
      throw new NetworkBlockedError(`${this.opts.base}${path}`)
    const u = new URL(`${this.opts.base}${path}`)
    for (const [k, v] of query) u.searchParams.append(k, v)
    if (!outboundAllowed(u.href, this.opts.base)) throw new NetworkBlockedError(u.href)
    return u.href
  }

  private async prepare(
    path: AnthropicPath,
    accept: string,
    query?: [string, string][]
  ): Promise<{ url: string; headers: Record<string, string> }> {
    let url: string
    try {
      url = this.url(path, query)
    } catch (err) {
      throw new ProviderError(anthropicTransport('blocked', (err as Error).message))
    }
    const key = await this.opts.getKey()
    if (!key)
      throw new ProviderError({
        kind: 'invalid_key',
        title: 'No Anthropic key',
        message: 'Add your Claude API key in Settings → Providers & accounts → Anthropic.',
        retryable: false
      })
    return {
      url,
      headers: {
        Authorization: `Bearer ${key}`,
        'anthropic-version': API_VERSION,
        Accept: accept,
        'User-Agent': this.opts.userAgent ?? 'ImageStudio'
      }
    }
  }

  /** GET /models, every page: the models this key can use (active and deprecated ones). */
  async listModels(signal?: AbortSignal): Promise<AnthropicApiModel[]> {
    const out: AnthropicApiModel[] = []
    let after: string | undefined
    for (let page = 0; page < 20; page++) {
      const { url, headers } = await this.prepare('/models', 'application/json', [
        ['limit', '1000'],
        ...(after ? ([['after_id', after]] as [string, string][]) : [])
      ])
      const timeout = AbortSignal.timeout(30_000)
      const both = signal ? AbortSignal.any([signal, timeout]) : timeout
      let body: unknown
      try {
        const res = await this.opts.fetcher(
          url,
          { method: 'GET', headers, signal: both },
          MAX_LIST_BYTES
        )
        body = parsed(res.text)
        if (!res.ok || res.status >= 300)
          throw new ProviderError(
            classifyAnthropicError(res.status, body, parseRetryAfter(res.header('retry-after')))
          )
      } catch (err) {
        throw this.wrap(err, signal, timeout, 'no')
      }
      const r = body as { data?: unknown; has_more?: unknown; last_id?: unknown } | null
      if (!Array.isArray(r?.data))
        throw new ProviderError({
          kind: 'unknown',
          title: 'Unexpected answer',
          message: 'Anthropic’s models list wasn’t in the expected form.',
          retryable: true
        })
      for (const m of r.data)
        if (m && typeof (m as AnthropicApiModel).id === 'string') out.push(m as AnthropicApiModel)
      after = r.has_more === true && typeof r.last_id === 'string' ? r.last_id : undefined
      if (!after) break
    }
    return out
  }

  /**
   * POST /messages, streamed: resolves once the answer has started, with its
   * body. `beforeSend` (the final limits check) is called synchronously as
   * the very last step, once the key is read: it throws to send nothing.
   */
  async stream(
    body: Record<string, unknown>,
    o: { signal?: AbortSignal; beforeSend?: () => void } = {}
  ): Promise<{ res: StreamResult; done: () => void }> {
    const { url, headers } = await this.prepare('/messages', 'text/event-stream')
    headers['Content-Type'] = 'application/json'
    const text = JSON.stringify(body)
    if (Buffer.byteLength(text) > REQUEST_LIMIT_BYTES)
      throw new ProviderError(classifyAnthropicError(413, null), 'no')
    // Stopped while its key was read: nothing has left the PC (not charged).
    if (o.signal?.aborted) throw new ProviderError(anthropicTransport('cancelled'), 'no')
    // Nothing is awaited from here to the POST.
    o.beforeSend?.()
    const stop = new AbortController()
    const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal
    const timer = setTimeout(() => stop.abort(), this.quietMs)
    try {
      const res = await this.opts.streamFetcher(url, {
        method: 'POST',
        headers,
        body: text,
        signal
      })
      if (!res.ok || res.status >= 300) {
        // Its status alone says it failed (not charged), even if the rest never comes.
        const words = await readBounded(res.body, MAX_ERROR_BYTES).catch(() => '')
        throw new ProviderError(
          classifyAnthropicError(
            res.status,
            parsed(words),
            parseRetryAfter(res.header('retry-after'))
          ),
          'no'
        )
      }
      return { res, done: () => stop.abort() }
    } catch (err) {
      throw this.wrap(err, o.signal, stop.signal, 'maybe')
    } finally {
      clearTimeout(timer)
    }
  }

  private wrap(
    err: unknown,
    outer: AbortSignal | undefined,
    own: AbortSignal,
    charged: 'no' | 'maybe'
  ): ProviderError {
    if (err instanceof ProviderError) return err
    if (err instanceof NetworkBlockedError)
      return new ProviderError(anthropicTransport('blocked', err.message))
    if (err instanceof BodyTooLargeError)
      return new ProviderError(
        { kind: 'unknown', title: 'Answer too large', message: err.message, retryable: false },
        charged
      )
    if (outer?.aborted) return new ProviderError(anthropicTransport('cancelled'), charged)
    if (own.aborted) return new ProviderError(anthropicTransport('timeout'), charged)
    return new ProviderError(anthropicTransport('network', (err as Error)?.message), charged)
  }
}

/** JSON, or the text itself when it isn't (an error page). */
function parsed(text: string): unknown {
  try {
    return text ? (JSON.parse(text) as unknown) : null
  } catch {
    return text
  }
}
