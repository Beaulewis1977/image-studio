// The OpenAI API client. Only these endpoints, only on the API base
// (https://api.openai.com/v1, or the local fake server in fixtures mode and
// tests), with the key in the Authorization header and nowhere else.
//
// Endpoints, checked against https://developers.openai.com/api/reference on
// 2026-11-17. Phase 1 uses GET /models; the others are listed here so the
// allow-list is in one place.

import { classifyApiError, transportError, type ApiErrorInfo } from '@shared/openai/errors'
import type { ApiModel, ModelListResponse } from '@shared/openai/models'
import type { KeyKind } from '@shared/types'
import { NetworkBlockedError, outboundAllowed } from '../core/net-guard'
import { BodyTooLargeError, type Fetcher } from './http'

export const ALLOWED_PATHS = [
  '/models',
  '/responses',
  '/images/generations',
  '/images/edits',
  '/organization/costs'
] as const
export type ApiPath = (typeof ALLOWED_PATHS)[number]

/** Paths only the Admin key may call (read-only). */
const ADMIN_PATHS: readonly ApiPath[] = ['/organization/costs']

export class OpenAIError extends Error {
  constructor(readonly info: ApiErrorInfo) {
    super(info.message)
    this.name = 'OpenAIError'
  }
}

export interface ClientOptions {
  /** The checked API base (see checkApiBase). */
  base: string
  fetcher: Fetcher
  /** The saved key, decrypted in the main process only. null: none saved. */
  getKey: (kind: KeyKind) => Promise<string | null>
  timeoutMs?: number
  userAgent?: string
}

export interface RequestOptions {
  key?: KeyKind
  body?: unknown
  query?: [string, string][]
  signal?: AbortSignal
  timeoutMs?: number
  maxBytes?: number
}

/** Small answers (the models list); image answers in later phases pass their own cap. */
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024

export class OpenAIClient {
  constructor(private readonly opts: ClientOptions) {}

  get base(): string {
    return this.opts.base
  }

  /** A URL for an allowed endpoint. Throws for anything else. */
  url(path: ApiPath, query: [string, string][] = []): string {
    if (!ALLOWED_PATHS.includes(path)) throw new NetworkBlockedError(`${this.opts.base}${path}`)
    const u = new URL(`${this.opts.base}${path}`)
    for (const [k, v] of query) u.searchParams.append(k, v)
    if (!outboundAllowed(u.href, this.opts.base)) throw new NetworkBlockedError(u.href)
    return u.href
  }

  async request<T>(method: 'GET' | 'POST', path: ApiPath, o: RequestOptions = {}): Promise<T> {
    const kind = o.key ?? (ADMIN_PATHS.includes(path) ? 'admin' : 'api')
    if (ADMIN_PATHS.includes(path) && kind !== 'admin')
      throw new OpenAIError(transportError('blocked', 'That endpoint needs the Admin key.'))
    if (kind === 'admin' && (method !== 'GET' || !ADMIN_PATHS.includes(path)))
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
            ? 'Add an Admin key in Settings → OpenAI account.'
            : 'Add your OpenAI API key in Settings → OpenAI account.',
        retryable: false
      })

    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), o.timeoutMs ?? this.opts.timeoutMs ?? 30_000)
    const signal = o.signal ? AbortSignal.any([o.signal, timeout.signal]) : timeout.signal
    const headers: Record<string, string> = {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
      'User-Agent': this.opts.userAgent ?? 'ImageStudio'
    }
    if (o.body !== undefined) headers['Content-Type'] = 'application/json'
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
        throw new OpenAIError(classifyApiError(res.status, parsed, res.header('retry-after')))
      return parsed as T
    } catch (err) {
      if (err instanceof OpenAIError) throw err
      if (err instanceof NetworkBlockedError)
        throw new OpenAIError(transportError('blocked', err.message))
      if (err instanceof BodyTooLargeError)
        throw new OpenAIError({
          kind: 'unknown',
          title: 'Answer too large',
          message: err.message,
          retryable: false
        })
      if (o.signal?.aborted) throw new OpenAIError(transportError('cancelled'))
      if (timeout.signal.aborted) throw new OpenAIError(transportError('timeout'))
      throw new OpenAIError(transportError('network', (err as Error)?.message))
    } finally {
      clearTimeout(timer)
    }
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
