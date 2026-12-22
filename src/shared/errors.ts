// Error helpers every provider uses: keys are never shown, and Retry-After
// headers are read the same way. Pure functions.

import type { ErrorInfo, ErrorKind } from './providers/types'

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

/**
 * Marks an error whose message holds the provider's own words (`words`, as
 * they were put in it). Every provider's error function ends with this, so a
 * new case can't be missed (1.12.1).
 */
export function quoting<T extends ErrorInfo>(info: T, words: string | undefined): T {
  return words && info.message.includes(words) ? { ...info, quoted: true } : info
}

/** The app's own error kinds: anything else a provider's error says is shown as 'unknown'. */
const ERROR_KINDS: ReadonlySet<string> = new Set<ErrorKind>([
  'invalid_key',
  'permission',
  'rate_limit',
  'credit_exhausted',
  'spend_limit',
  'quota',
  'moderation',
  'bad_request',
  'not_found',
  'model_retired',
  'overloaded',
  'server',
  'network',
  'timeout',
  'redirect',
  'cancelled',
  'blocked',
  'budget',
  'unknown'
])

/**
 * An error without the provider's own words: its kind and HTTP status, and
 * `why` they aren't there. What the app itself knows (retry, the effort or
 * option it refused, a help page) stays.
 */
export function withoutWords(info: ErrorInfo, why: string): ErrorInfo {
  const kind = ERROR_KINDS.has(info.kind) ? info.kind : 'unknown'
  return {
    kind,
    ...(info.status ? { status: info.status } : {}),
    title: 'The request failed',
    message: `The provider answered with an error (${kind}${info.status ? `, HTTP ${info.status}` : ''}). ${why}`,
    ...(info.retryable !== undefined ? { retryable: info.retryable } : {}),
    ...(info.retryAfterMs !== undefined ? { retryAfterMs: info.retryAfterMs } : {}),
    ...(info.terminal ? { terminal: true } : {}),
    ...(info.effortRefused ? { effortRefused: info.effortRefused } : {}),
    ...(info.optionRefused ? { optionRefused: info.optionRefused } : {}),
    ...(info.link ? { link: info.link } : {})
  }
}

/**
 * An error as a tool, image or video card keeps it (and the chat model is
 * told it, and the phone gets it; 1.12.1): the app's own words stay ("Daily
 * cap reached", a safety refusal); the provider's never do, nor its error
 * code or field (nothing shows them).
 */
export function cardError(info: ErrorInfo): ErrorInfo {
  if (info.quoted)
    return withoutWords(info, 'Its own words aren’t kept here: they could quote the prompt.')
  const { code: _code, param: _param, ...rest } = info
  return rest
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
