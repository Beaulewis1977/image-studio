// The Gemini API client. Only these endpoints, only on the API base
// (https://generativelanguage.googleapis.com/v1beta, or the local fake server
// in fixtures mode and tests), with the key in the x-goog-api-key header and
// nowhere else (never in the URL).
//
// Endpoints, checked against https://aistudio.google.com/api-reference on
// 2026-11-24:
//   GET  /models          the models the key can use (paged)
//   POST /interactions    chat and images (streamed or not), store: false;
//                         video (Phase 9b): store: true and streamed
//   GET  /interactions/ID    a video checked again by its id (after a restart)
//
// Nothing is ever deleted at Google (approved 2026-11-28): a clip's stored
// request goes when your AI Studio Logs retention ends.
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

export const API_REVISION = '2026-05-20'
export const GEMINI_PATHS = ['/models', '/interactions'] as const
/** A stored interaction, by its id (video only; GET only). */
export type InteractionPath = `/interactions/${string}`
export type GeminiPath = (typeof GEMINI_PATHS)[number] | InteractionPath

/** An interaction id as Google gives it ("v1_…"): letters, digits, _ and -. */
const INTERACTION_ID = /^[A-Za-z0-9_-]{1,200}$/

/** The path of one stored interaction (throws for an id that isn't one). */
export function interactionPath(id: string): InteractionPath {
  if (!INTERACTION_ID.test(id)) throw new NetworkBlockedError(`/interactions/${id}`)
  return `/interactions/${id}`
}

function allowedPath(path: string): boolean {
  if ((GEMINI_PATHS as readonly string[]).includes(path)) return true
  const m = /^\/interactions\/(.+)$/.exec(path)
  return !!m && INTERACTION_ID.test(m[1])
}

export interface GeminiClientOptions {
  /** The checked API base (see checkApiBase). */
  base: string
  fetcher: Fetcher
  streamFetcher?: StreamFetcher
  /** The key in use, decrypted in the main process only. null: none saved. */
  getKey: () => Promise<string | null>
  timeoutMs?: number
  userAgent?: string
}

export interface GeminiRequestOptions {
  body?: unknown
  query?: [string, string][]
  signal?: AbortSignal
  timeoutMs?: number
  maxBytes?: number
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
    if (!allowedPath(path)) throw new NetworkBlockedError(`${this.opts.base}${path}`)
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
      throw this.wrap(err, o.signal, timeout.signal, method === 'POST')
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
    const stop = new AbortController()
    const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal
    const startTimer = setTimeout(() => stop.abort(), o.timeoutMs ?? this.opts.timeoutMs ?? 60_000)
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
      throw new ProviderError(classifyGeminiError(res.status, parsed), 'no')
    }
    return { res, done: () => stop.abort() }
  }

  private wrap(
    err: unknown,
    outer: AbortSignal | undefined,
    own: AbortSignal,
    reached: boolean
  ): ProviderError {
    const charged = reached ? 'maybe' : 'no'
    if (err instanceof ProviderError) return err
    if (err instanceof NetworkBlockedError)
      return new ProviderError(geminiTransport('blocked', err.message))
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

/** A model's id from the models list (`models/gemini-x` → `gemini-x`). */
export function modelId(m: GeminiApiModel): string {
  return m.name.replace(/^models\//, '')
}
