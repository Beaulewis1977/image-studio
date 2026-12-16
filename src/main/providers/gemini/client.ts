// The Gemini API client. Only these endpoints, only on the API base
// (https://generativelanguage.googleapis.com/v1beta, or the local fake server
// in fixtures mode and tests), with the key in the x-goog-api-key header and
// nowhere else (never in the URL).
//
// Endpoints, checked against https://aistudio.google.com/api-reference on
// 2026-11-24:
//   GET  /models          the models the key can use (paged)
//   POST /interactions    chat and images (streamed or not), always store: false
//
// Every request carries `Api-Revision: 2026-05-20`, as all of Google's REST
// examples for the Interactions API do (pinned, approved 2026-11-24).

import { NetworkBlockedError, outboundAllowed } from '../../core/net-guard'
import {
  BodyTooLargeError,
  readBounded,
  type Fetcher,
  type StreamFetcher,
  type StreamResult
} from '../../net/http'
import { ProviderError } from '../types'
import { classifyGeminiError, geminiTransport } from './errors'
import { readDecoding, unreadableAnswer, type DecodedAnswer } from './reply-stream'

export const API_REVISION = '2026-05-20'
export const GEMINI_PATHS = ['/models', '/interactions'] as const
export type GeminiPath = (typeof GEMINI_PATHS)[number]

export interface GeminiClientOptions {
  /** The checked API base (see checkApiBase). */
  base: string
  fetcher: Fetcher
  streamFetcher?: StreamFetcher
  /** The key in use, decrypted in the main process only. null: none saved. */
  getKey: () => Promise<string | null>
  timeoutMs?: number
  userAgent?: string
  /**
   * How a streamed request's wait for its answer to start is timed (default:
   * a timer of `ms` from the POST); returns its cancel. Tests start it once
   * the fake server has the request, so it never fires before it arrives.
   */
  startTimer?: (ms: number, fire: () => void) => () => void
}

/** The usual wait for a streamed answer to start: a timer. */
function startTimeout(ms: number, fire: () => void): () => void {
  const t = setTimeout(fire, ms)
  return () => clearTimeout(t)
}

export interface GeminiRequestOptions {
  body?: unknown
  query?: [string, string][]
  signal?: AbortSignal
  timeoutMs?: number
  maxBytes?: number
  /**
   * Called synchronously as the very last step before the request is sent,
   * once its key is read (the final spending check of a video, Phase 9b, and
   * of an image, 1.8.3): it throws to send nothing.
   */
  beforeSend?: () => void
}

/** The models list; an interaction with images passes its own cap. */
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

/** A model in GET /models (only what the app reads). */
export interface GeminiApiModel {
  /** `models/gemini-…`. */
  name: string
  baseModelId?: string
  displayName?: string
  supportedGenerationMethods?: string[]
}

export class GeminiClient {
  constructor(private readonly opts: GeminiClientOptions) {}

  get base(): string {
    return this.opts.base
  }

  url(path: string, query: [string, string][] = []): string {
    if (!(GEMINI_PATHS as readonly string[]).includes(path))
      throw new NetworkBlockedError(`${this.opts.base}${path}`)
    const u = new URL(`${this.opts.base}${path}`)
    for (const [k, v] of query) u.searchParams.append(k, v)
    if (!outboundAllowed(u.href, this.opts.base)) throw new NetworkBlockedError(u.href)
    return u.href
  }

  private async prepare(
    path: string,
    o: GeminiRequestOptions,
    accept: string
  ): Promise<{ url: string; headers: Record<string, string> }> {
    let url: string
    try {
      url = this.url(path, o.query)
    } catch (err) {
      throw new ProviderError(geminiTransport('blocked', (err as Error).message))
    }
    const key = await this.opts.getKey()
    if (!key)
      throw new ProviderError({
        kind: 'invalid_key',
        title: 'No Google key',
        message: 'Add your Gemini API key in Settings → Providers & accounts → Google Gemini.',
        retryable: false
      })
    const headers: Record<string, string> = {
      'x-goog-api-key': key,
      'Api-Revision': API_REVISION,
      Accept: accept,
      'User-Agent': this.opts.userAgent ?? 'ImageStudio'
    }
    if (o.body !== undefined) headers['Content-Type'] = 'application/json'
    return { url, headers }
  }

  async request<T>(
    method: 'GET' | 'POST',
    path: GeminiPath,
    o: GeminiRequestOptions = {}
  ): Promise<T> {
    const { url, headers } = await this.prepare(path, o, 'application/json')
    if (o.beforeSend) {
      // Stopped while its key was read: nothing has left the PC (not charged).
      if (o.signal?.aborted) throw new ProviderError(geminiTransport('cancelled'), 'no')
      // Nothing is awaited from here to the request.
      o.beforeSend()
    }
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
      // 400 and 500 answers aren't charged (billing.md); a redirect is never followed.
      if (!res.ok || res.status >= 300)
        throw new ProviderError(classifyGeminiError(res.status, parsed), 'no')
      return parsed as T
    } catch (err) {
      throw this.wrap(err, o.signal, timeout.signal, method === 'POST', o.maxBytes)
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * A POST whose answer can carry big images (1.10.0): read as it arrives,
   * each image's base64 decoded on the way (readDecoding), so neither the
   * answer's text nor its parsed JSON ever holds a picture. As request():
   * the key and `beforeSend` the same, one timeout over the whole request
   * (the answer's body included), an error answer is classified and not
   * charged, and an answer over `maxBytes` is too large to keep.
   */
  async requestDecoding(path: GeminiPath, o: GeminiRequestOptions = {}): Promise<DecodedAnswer> {
    const sf = this.opts.streamFetcher
    if (!sf) throw new ProviderError(geminiTransport('blocked', 'Streaming isn’t set up.'))
    const { url, headers } = await this.prepare(path, o, 'application/json')
    // Stopped while its key was read: nothing has left the PC (not charged).
    if (o.signal?.aborted) throw new ProviderError(geminiTransport('cancelled'), 'no')
    // Nothing is awaited from here to the POST.
    o.beforeSend?.()
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), o.timeoutMs ?? this.opts.timeoutMs ?? 30_000)
    const signal = o.signal ? AbortSignal.any([o.signal, timeout.signal]) : timeout.signal
    const max = o.maxBytes ?? DEFAULT_MAX_BYTES
    try {
      const res = await sf(url, {
        method: 'POST',
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal
      })
      // 400 and 500 answers aren't charged (billing.md); a redirect is never followed.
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
          // Not JSON: keep the text (an error page).
        }
        throw new ProviderError(classifyGeminiError(res.status, parsed), 'no')
      }
      try {
        // Stop and the timeout end the reading too (it cancels the body itself).
        return await readDecoding(res.body, max, signal)
      } catch (err) {
        if (err instanceof BodyTooLargeError) err.status = res.status
        // Google made it, but what came back isn't an answer the app can read.
        if (err instanceof SyntaxError) throw unreadableAnswer()
        throw err
      }
    } catch (err) {
      throw this.wrap(err, o.signal, timeout.signal, true, max)
    } finally {
      clearTimeout(timer)
    }
  }

  /** A streamed interaction (SSE): resolves once the answer has started, with its body. */
  async stream(
    path: GeminiPath,
    o: GeminiRequestOptions = {}
  ): Promise<{ res: StreamResult; done: () => void }> {
    const sf = this.opts.streamFetcher
    if (!sf) throw new ProviderError(geminiTransport('blocked', 'Streaming isn’t set up.'))
    const { url, headers } = await this.prepare(path, o, 'text/event-stream')
    // Stopped while its key was read: nothing has left the PC (not charged).
    if (o.signal?.aborted) throw new ProviderError(geminiTransport('cancelled'), 'no')
    // Nothing is awaited from here to the POST.
    o.beforeSend?.()
    const stop = new AbortController()
    const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal
    const cancelStart = (this.opts.startTimer ?? startTimeout)(
      o.timeoutMs ?? this.opts.timeoutMs ?? 60_000,
      () => stop.abort()
    )
    let res: StreamResult
    try {
      res = await sf(url, {
        method: 'POST',
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal
      })
    } catch (err) {
      cancelStart()
      throw this.wrap(err, o.signal, stop.signal, true)
    }
    if (!res.ok || res.status >= 300) {
      let text = ''
      try {
        // The request's timeout (and Stop) covers its error body too.
        text = await untilAborted(readBounded(res.body, 256 * 1024), signal)
      } catch {
        // Too large, cut off, stalled or stopped: classify by status alone.
      } finally {
        cancelStart()
      }
      let parsed: unknown = text
      try {
        parsed = text ? (JSON.parse(text) as unknown) : null
      } catch {
        // keep the text
      }
      throw new ProviderError(classifyGeminiError(res.status, parsed), 'no')
    }
    cancelStart()
    return { res, done: () => stop.abort() }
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
      return new ProviderError(geminiTransport('blocked', err.message))
    // A reply Google made and sent whole, over the app's limit for one reply
    // (1.9.2): it was made, so it says so. It's held for its day like any
    // other request that may have been charged (never counted: a Known limit).
    if (err instanceof BodyTooLargeError && reached && answered(err.status))
      return new ProviderError(
        {
          kind: 'unknown',
          title: 'Too large to keep',
          message: `Google sent back more than the app’s ${Math.round(limit / 1024 / 1024)} MB limit for one reply, so it couldn’t be read and nothing in it was saved. It may have been charged, so what was held for it counts toward today’s daily cap. Ask for fewer images or a smaller size.`,
          retryable: false
        },
        'maybe'
      )
    if (err instanceof BodyTooLargeError)
      return new ProviderError(
        { kind: 'unknown', title: 'Answer too large', message: err.message, retryable: false },
        charged
      )
    if (outer?.aborted) return new ProviderError(geminiTransport('cancelled'), charged)
    if (own.aborted) return new ProviderError(geminiTransport('timeout'), charged)
    return new ProviderError(geminiTransport('network', (err as Error)?.message), charged)
  }

  /** GET /models (every page): the models this key can use. */
  async listModels(signal?: AbortSignal): Promise<GeminiApiModel[]> {
    const out: GeminiApiModel[] = []
    let token: string | undefined
    for (let page = 0; page < 20; page++) {
      const res = await this.request<{ models?: unknown; nextPageToken?: unknown }>(
        'GET',
        '/models',
        {
          signal,
          query: [
            ['pageSize', '1000'],
            ...(token ? ([['pageToken', token]] as [string, string][]) : [])
          ]
        }
      )
      if (!res || (res.models !== undefined && !Array.isArray(res.models)))
        throw new ProviderError({
          kind: 'unknown',
          title: 'Unexpected answer',
          message: 'Google’s models list wasn’t in the expected form.',
          retryable: true
        })
      for (const m of (res.models as unknown[] | undefined) ?? [])
        if (m && typeof (m as GeminiApiModel).name === 'string') out.push(m as GeminiApiModel)
      token =
        typeof res.nextPageToken === 'string' && res.nextPageToken ? res.nextPageToken : undefined
      if (!token) break
    }
    return out
  }
}

/** An HTTP status the provider answers a request it made with (2xx). */
function answered(status: number | undefined): boolean {
  return status !== undefined && status >= 200 && status < 300
}

/** `p`, or a rejection as soon as `signal` aborts (whichever comes first). */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  let onAbort = (): void => undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([p, aborted]).finally(() => signal.removeEventListener('abort', onAbort))
}

/** A model's id from the models list (`models/gemini-x` → `gemini-x`). */
export function modelId(m: GeminiApiModel): string {
  return m.name.replace(/^models\//, '')
}
