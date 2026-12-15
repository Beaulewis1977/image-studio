// A custom OpenAI-compatible endpoint's client (Phase 10a). Only these paths,
// only under the endpoint's base (the address you added), with its key (when
// it has one) in the Authorization header and nowhere else. Redirects are
// never followed (a 3xx is an error).
//
//   GET  {base}/models               the model ids it lists (free; Settings)
//   POST {base}/chat/completions     chat, streamed (SSE ending with [DONE])
//   POST {base}/images/generations   one image (b64_json asked for)

import { NetworkBlockedError, outboundAllowed } from '../../core/net-guard'
import {
  answeredTooLarge,
  BodyTooLargeError,
  readBounded,
  type Fetcher,
  type StreamFetcher,
  type StreamResult
} from '../../net/http'
import { ProviderError } from '../types'
import { compatError, compatTransport } from './errors'

export const COMPAT_PATHS = ['/models', '/chat/completions', '/images/generations'] as const
export type CompatPath = (typeof COMPAT_PATHS)[number]

export interface CompatClientOptions {
  /** The endpoint's checked base (checkEndpointBase). */
  base: string
  /** Its name, for messages. */
  name: () => string
  fetcher: Fetcher
  streamFetcher?: StreamFetcher
  /** The key in use, decrypted in the main process only. null: none saved. */
  getKey: () => Promise<string | null>
  /** A server on this PC may have no key. */
  keyOptional: boolean
  timeoutMs?: number
  userAgent?: string
}

export interface CompatRequestOptions {
  body?: unknown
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

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

export class CompatClient {
  constructor(private readonly opts: CompatClientOptions) {}

  get base(): string {
    return this.opts.base
  }

  get name(): string {
    return this.opts.name()
  }

  url(path: string): string {
    if (!(COMPAT_PATHS as readonly string[]).includes(path))
      throw new NetworkBlockedError(`${this.opts.base}${path}`)
    const u = `${this.opts.base}${path}`
    if (!outboundAllowed(u, this.opts.base)) throw new NetworkBlockedError(u)
    return u
  }

  private async prepare(
    path: string,
    o: CompatRequestOptions,
    accept: string
  ): Promise<{ url: string; headers: Record<string, string> }> {
    let url: string
    try {
      url = this.url(path)
    } catch (err) {
      throw new ProviderError(compatTransport(this.name, 'blocked', (err as Error).message))
    }
    const key = await this.opts.getKey()
    if (!key && !this.opts.keyOptional)
      throw new ProviderError({
        kind: 'invalid_key',
        title: `No key for ${this.name}`,
        message: `Add its key in Settings → Providers & accounts → Custom endpoints.`,
        retryable: false
      })
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': this.opts.userAgent ?? 'ImageStudio',
      ...(key ? { Authorization: `Bearer ${key}` } : {})
    }
    if (o.body !== undefined) headers['Content-Type'] = 'application/json'
    return { url, headers }
  }

  async request<T>(
    method: 'GET' | 'POST',
    path: CompatPath,
    o: CompatRequestOptions = {}
  ): Promise<T> {
    const { url, headers } = await this.prepare(path, o, 'application/json')
    this.lastStep(o)
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), o.timeoutMs ?? this.opts.timeoutMs ?? 30_000)
    const signal = o.signal ? AbortSignal.any([o.signal, timeout.signal]) : timeout.signal
    try {
      const res = await this.opts.fetcher(
        url,
        {
          method,
          headers,
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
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
        throw new ProviderError(
          compatError(this.name, res.status, parsed, res.header('retry-after')),
          // A refusal isn't a charge we know of (it may be, at some servers: the docs differ).
          'no'
        )
      return parsed as T
    } catch (err) {
      throw this.wrap(err, o.signal, timeout.signal, method === 'POST', o.maxBytes)
    } finally {
      clearTimeout(timer)
    }
  }

  /** A streamed request (SSE): resolves once the answer has started, with its body. */
  async stream(
    path: CompatPath,
    o: CompatRequestOptions = {}
  ): Promise<{ res: StreamResult; done: () => void }> {
    const sf = this.opts.streamFetcher
    if (!sf)
      throw new ProviderError(compatTransport(this.name, 'blocked', 'Streaming isn’t set up.'))
    const { url, headers } = await this.prepare(path, o, 'text/event-stream')
    if (o.signal?.aborted) throw new ProviderError(compatTransport(this.name, 'cancelled'), 'no')
    this.lastStep(o)
    const stop = new AbortController()
    const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal
    const startTimer = setTimeout(() => stop.abort(), o.timeoutMs ?? this.opts.timeoutMs ?? 120_000)
    let res: StreamResult
    try {
      res = await sf(url, {
        method: 'POST',
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal
      })
    } catch (err) {
      clearTimeout(startTimer)
      throw this.wrap(err, o.signal, stop.signal, true)
    }
    if (!res.ok || res.status >= 300) {
      let text = ''
      try {
        text = await readBounded(res.body, 256 * 1024)
      } catch {
        // classify by status alone
      } finally {
        clearTimeout(startTimer)
      }
      let parsed: unknown = text
      try {
        parsed = text ? (JSON.parse(text) as unknown) : null
      } catch {
        // keep the text
      }
      throw new ProviderError(
        compatError(this.name, res.status, parsed, res.header('retry-after')),
        'no'
      )
    }
    clearTimeout(startTimer)
    return { res, done: () => stop.abort() }
  }

  /**
   * A paid request's last step (1.9.1), outside the request's try: stopped
   * while its key was read (nothing has left the PC: not charged), then its
   * final check. Nothing is awaited from here to the request.
   */
  private lastStep(o: CompatRequestOptions): void {
    if (!o.beforeSend) return
    if (o.signal?.aborted) throw new ProviderError(compatTransport(this.name, 'cancelled'), 'no')
    o.beforeSend()
  }

  private wrap(
    err: unknown,
    outer: AbortSignal | undefined,
    own: AbortSignal,
    reached: boolean,
    /** The answer's size limit (an answer read whole). */
    limit = DEFAULT_MAX_BYTES
  ): ProviderError {
    const charged = reached ? 'maybe' : 'no'
    if (err instanceof ProviderError) return err
    if (err instanceof NetworkBlockedError)
      return new ProviderError(compatTransport(this.name, 'blocked', err.message))
    // An answer the endpoint made and sent whole, over the app's limit for one
    // reply (1.9.2): it was made, so it's counted at what was held for it.
    if (reached && answeredTooLarge(err))
      return new ProviderError(
        {
          kind: 'unknown',
          title: 'Too large to keep',
          message: `${this.name} sent back more than the app’s ${Math.round(limit / 1024 / 1024)} MB limit for one reply, so it couldn’t be read and nothing in it was saved. It’s counted at what was held for it, and may have been charged. Ask for a smaller size.`,
          retryable: false,
          tooLarge: true
        },
        'maybe'
      )
    if (err instanceof BodyTooLargeError)
      return new ProviderError(
        { kind: 'unknown', title: 'Answer too large', message: err.message, retryable: false },
        charged
      )
    if (outer?.aborted) return new ProviderError(compatTransport(this.name, 'cancelled'), charged)
    if (own.aborted) return new ProviderError(compatTransport(this.name, 'timeout'), charged)
    return new ProviderError(
      compatTransport(this.name, 'network', (err as Error)?.message),
      charged
    )
  }

  /** GET /models: the ids it lists (`data[].id`), at most 1,000. */
  async listModels(signal?: AbortSignal): Promise<string[]> {
    const res = await this.request<{ data?: unknown }>('GET', '/models', { signal })
    if (!res || !Array.isArray(res.data))
      throw new ProviderError({
        kind: 'unknown',
        title: 'Unexpected answer',
        message: `${this.name}’s models list wasn’t in the OpenAI form ({"data": [{"id": …}]}). Type the model ids yourself.`,
        retryable: false
      })
    const ids: string[] = []
    for (const m of res.data as unknown[]) {
      const id = (m as { id?: unknown } | null)?.id
      if (typeof id === 'string' && id && id.length <= 200 && !/\s/.test(id) && !ids.includes(id))
        ids.push(id)
      if (ids.length >= 1_000) break
    }
    return ids.sort((a, b) => a.localeCompare(b))
  }
}
