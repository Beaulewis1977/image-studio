// The HTTP layer under the providers' clients. Adapted from Claude Session
// Dashboard's report fetcher (MIT, Copyright (c) 2026 Beau Lewis).
//
// Redirects are never followed: the key travels in a header, and following
// one would send it wherever the redirect points. Bodies are read with a size
// cap, within the caller's deadline.

export interface FetchInit {
  method: 'GET' | 'POST' | 'DELETE'
  headers: Record<string, string>
  /** JSON text, or a multipart form (a file upload, Phase 15). */
  body?: string | FormData
  signal?: AbortSignal
}

export interface FetchResult {
  ok: boolean
  status: number
  header(name: string): string | null
  text: string
}

export type Fetcher = (url: string, init: FetchInit, maxBytes: number) => Promise<FetchResult>

export class BodyTooLargeError extends Error {
  /**
   * The answer's HTTP status, when it's known (1.9.2): a 2xx answer over the
   * limit is one the provider made and sent whole, so it may have been charged.
   */
  status?: number
  constructor() {
    super('The answer was larger than expected, so it was not read.')
    this.name = 'BodyTooLargeError'
  }
}

/** A 2xx answer over the limit (1.9.2): the provider made it and sent it whole. */
export function answeredTooLarge(err: unknown): err is BodyTooLargeError {
  return (
    err instanceof BodyTooLargeError &&
    err.status !== undefined &&
    err.status >= 200 &&
    err.status < 300
  )
}

export async function readBounded(
  body: ReadableStream<Uint8Array> | null,
  max: number
): Promise<string> {
  if (!body) return ''
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      throw new BodyTooLargeError()
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** The real fetcher: the main process's (guarded) fetch, no redirects, bounded body. */
export function createFetcher(fetchFn: typeof fetch = (...a) => globalThis.fetch(...a)): Fetcher {
  return async (url, init, maxBytes) => {
    const res = await fetchFn(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: init.signal,
      redirect: 'manual'
    })
    let text: string
    try {
      text = await readBounded(res.body, maxBytes)
    } catch (err) {
      if (err instanceof BodyTooLargeError) err.status = res.status
      throw err
    }
    return {
      ok: res.ok,
      status: res.status,
      header: (n) => res.headers.get(n),
      text
    }
  }
}

export interface StreamResult {
  ok: boolean
  status: number
  header(name: string): string | null
  /** The body, unread (the caller reads it as a stream, or reads it bounded for an error). */
  body: ReadableStream<Uint8Array> | null
}

export type StreamFetcher = (url: string, init: FetchInit) => Promise<StreamResult>

/** Like createFetcher, for streamed answers (SSE): no redirects, the body left for the caller. */
export function createStreamFetcher(
  fetchFn: typeof fetch = (...a) => globalThis.fetch(...a)
): StreamFetcher {
  return async (url, init) => {
    const res = await fetchFn(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: init.signal,
      redirect: 'manual'
    })
    return { ok: res.ok, status: res.status, header: (n) => res.headers.get(n), body: res.body }
  }
}
