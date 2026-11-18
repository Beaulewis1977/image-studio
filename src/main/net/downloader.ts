// Result downloads (CLAUDE.md hard rule 3, "result downloads"): a generated
// image or video a provider serves from its storage or CDN is fetched only
// from the exact HTTPS URL that provider returned for your own job, with no
// API key or other credentials, no redirects followed (a redirect could point
// anywhere), and a size cap. The URL must have been granted (DownloadGrants)
// when the provider's answer arrived; the main process's guarded fetch also
// refuses anything else.

import { NetworkBlockedError, type DownloadGrants } from '../core/net-guard'

export class DownloadError extends Error {
  constructor(
    message: string,
    readonly kind: 'blocked' | 'status' | 'too_large' | 'network' | 'redirect' | 'cancelled'
  ) {
    super(message)
    this.name = 'DownloadError'
  }
}

export interface Downloaded {
  bytes: Uint8Array
  /** The Content-Type the server sent (checked by the caller against the expected kind). */
  contentType: string | null
}

export interface DownloadOptions {
  maxBytes: number
  signal?: AbortSignal
  timeoutMs?: number
}

/** Download one granted URL. The request carries no Authorization, cookie or key of any kind. */
export async function downloadResult(
  url: string,
  grants: DownloadGrants,
  opts: DownloadOptions,
  fetchFn: typeof fetch = (...a) => globalThis.fetch(...a)
): Promise<Downloaded> {
  if (!grants.has(url)) throw new DownloadError(new NetworkBlockedError(url).message, 'blocked')
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), opts.timeoutMs ?? 120_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout.signal]) : timeout.signal
  try {
    let res: Response
    try {
      res = await fetchFn(url, {
        method: 'GET',
        // Only these: never the provider's key (it's for the API, not its CDN).
        headers: { Accept: '*/*', 'User-Agent': 'ImageStudio' },
        credentials: 'omit',
        redirect: 'manual',
        signal
      })
    } catch (err) {
      if (opts.signal?.aborted) throw new DownloadError('The download was stopped.', 'cancelled')
      if (err instanceof NetworkBlockedError) throw new DownloadError(err.message, 'blocked')
      throw new DownloadError(
        `The result couldn’t be downloaded: ${(err as Error).message}`,
        'network'
      )
    }
    if (res.status >= 300 && res.status < 400)
      throw new DownloadError(
        'The result’s address redirected elsewhere, so it wasn’t followed.',
        'redirect'
      )
    if (!res.ok)
      throw new DownloadError(`The result couldn’t be downloaded (${res.status}).`, 'status')
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > opts.maxBytes) {
      await res.body?.cancel().catch(() => undefined)
      throw new DownloadError(
        'The result is larger than expected, so it wasn’t downloaded.',
        'too_large'
      )
    }
    const reader = res.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    if (reader)
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > opts.maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new DownloadError(
            'The result is larger than expected, so it wasn’t downloaded.',
            'too_large'
          )
        }
        chunks.push(value)
      }
    return {
      bytes: new Uint8Array(Buffer.concat(chunks)),
      contentType: res.headers.get('content-type')
    }
  } catch (err) {
    if (err instanceof DownloadError) throw err
    if (opts.signal?.aborted) throw new DownloadError('The download was stopped.', 'cancelled')
    throw new DownloadError(
      `The result couldn’t be downloaded: ${(err as Error).message}`,
      'network'
    )
  } finally {
    clearTimeout(timer)
  }
}
