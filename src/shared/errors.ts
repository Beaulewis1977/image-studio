// Error helpers every provider uses: keys are never shown, and Retry-After
// headers are read the same way. Pure functions.

import type { ErrorInfo } from './providers/types'

/** Never show a key that an error message may echo (e.g. "Incorrect API key provided: sk-…"). */
export function redactKeys(text: string): string {
  return (
    text
      // Only the key's kind prefix stays (sk-proj-…): never any of the key itself.
      .replace(/\b(sk-(?:proj-|admin-|svcacct-|fake-)?)[A-Za-z0-9_*.-]{6,}/g, '$1…')
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer …')
      // Other providers' key shapes: long opaque tokens after key=, api_key: or x-api-key.
      .replace(
        /\b(api[_-]?key|x-api-key|key)(["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/-]{12,}/gi,
        '$1$2…'
      )
  )
}

/** Retry-After (seconds, or an HTTP date) → milliseconds. */
export function parseRetryAfter(
  v: string | null | undefined,
  now = Date.now()
): number | undefined {
  if (!v) return undefined
  const s = Number(v)
  if (Number.isFinite(s) && s >= 0) return Math.round(s * 1000)
  const t = Date.parse(v)
  return Number.isNaN(t) ? undefined : Math.max(0, t - now)
}

/** An error the app itself raises (not from a provider). */
export function appError(
  kind: ErrorInfo['kind'],
  title: string,
  message: string,
  retryable = false
): ErrorInfo {
  return { kind, title, message: redactKeys(message), retryable }
}

/** Any thrown value → an ErrorInfo for the UI (a key in its message is never shown). */
export function toErrorInfo(err: unknown, fallbackTitle = 'Something went wrong'): ErrorInfo {
  if (err && typeof err === 'object' && 'info' in err) {
    const info = (err as { info?: unknown }).info
    if (info && typeof info === 'object' && 'kind' in info && 'message' in info)
      return { ...(info as ErrorInfo), message: redactKeys(String((info as ErrorInfo).message)) }
  }
  const message = err instanceof Error ? err.message : String(err)
  return { kind: 'unknown', title: fallbackTitle, message: redactKeys(message), retryable: false }
}
