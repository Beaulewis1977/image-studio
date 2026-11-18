// The HTTP layer under the OpenAI client. Adapted from Claude Session
// Dashboard's report fetcher (MIT, Copyright (c) 2026 Beau Lewis).
//
// Redirects are never followed: the key travels in a header, and following
// one would send it wherever the redirect points. Bodies are read with a size
// cap, within the caller's deadline.

export interface FetchInit {
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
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
  constructor() {
    super('The answer was larger than expected, so it was not read.')
    this.name = 'BodyTooLargeError'
  }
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
    const text = await readBounded(res.body, maxBytes)
    return {
      ok: res.ok,
      status: res.status,
      header: (n) => res.headers.get(n),
      text
    }
  }
}
