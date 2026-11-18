// OpenAI API errors → what the app tells you, and whether it may retry.
//
// The app branches on `error.code` (the docs say billing errors can all share
// `error.type: insufficient_quota`). Source, checked 2026-11-17:
// https://developers.openai.com/api/docs/guides/error-codes and the image
// generation guide (moderation_blocked).

export type ApiErrorKind =
  | 'invalid_key'
  | 'permission'
  | 'rate_limit'
  | 'credit_exhausted'
  | 'spend_limit'
  | 'quota'
  | 'moderation'
  | 'bad_request'
  | 'not_found'
  | 'overloaded'
  | 'server'
  | 'network'
  | 'timeout'
  | 'redirect'
  | 'cancelled'
  | 'blocked'
  | 'unknown'

export interface ApiErrorInfo {
  kind: ApiErrorKind
  status?: number
  code?: string
  /** A short title ("The key was rejected"). */
  title: string
  /** What happened and what to do. Never contains the key. */
  message: string
  /** A retry may work (after retryAfterMs when given). Billing and safety errors never retry. */
  retryable: boolean
  retryAfterMs?: number
  /** Moderation details from the API, when it sent them. */
  moderation?: { stage?: string; categories?: string[] }
}

interface ErrorBody {
  error?: {
    message?: unknown
    type?: unknown
    code?: unknown
    param?: unknown
    moderation_details?: { moderation_stage?: unknown; categories?: unknown }
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

/** Never show a key that an error message may echo (e.g. "Incorrect API key provided: sk-…"). */
export function redactKeys(text: string): string {
  return (
    text
      // Only the key's kind prefix stays (sk-proj-…): never any of the key itself.
      .replace(/\b(sk-(?:proj-|admin-|svcacct-|fake-)?)[A-Za-z0-9_*.-]{6,}/g, '$1…')
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer …')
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

/** Classify an HTTP error from the API. `body` is the parsed JSON (or text) of the response. */
export function classifyApiError(
  status: number,
  body: unknown,
  retryAfter?: string | null
): ApiErrorInfo {
  const b = (typeof body === 'object' && body ? body : {}) as ErrorBody
  const code = str(b.error?.code)
  const type = str(b.error?.type)
  const apiMessage = str(b.error?.message)
  const detail = apiMessage ? redactKeys(apiMessage).slice(0, 400) : undefined
  const retryAfterMs = parseRetryAfter(retryAfter)
  const base = { status, code, retryAfterMs }

  if (code === 'moderation_blocked' || type === 'image_generation_user_error') {
    const md = b.error?.moderation_details
    return {
      ...base,
      kind: 'moderation',
      title: 'Blocked by the safety system',
      message:
        'OpenAI’s safety system declined this request. Rephrase the prompt or change the image, then try again.',
      retryable: false,
      moderation: md
        ? {
            stage: str(md.moderation_stage),
            categories: Array.isArray(md.categories)
              ? md.categories.filter((c): c is string => typeof c === 'string')
              : undefined
          }
        : undefined
    }
  }
  if (status === 401)
    return {
      ...base,
      kind: 'invalid_key',
      title: 'The key was rejected',
      message:
        'OpenAI didn’t accept this API key (401). Check that it’s an active key for the right organization, or add a new one.',
      retryable: false
    }
  if (status === 403)
    return {
      ...base,
      kind: 'permission',
      title: 'Not allowed for this key',
      message: `OpenAI refused the request (403)${detail ? `: ${detail}` : '.'} Image models may need API Organization Verification.`,
      retryable: false
    }
  if (code === 'credit_balance_exhausted')
    return {
      ...base,
      kind: 'credit_exhausted',
      title: 'Out of API credit',
      message:
        'Your organization has no prepaid credit left. Add credit or wait for the monthly credit to renew. Nothing was charged.',
      retryable: false
    }
  if (
    code === 'organization_spend_limit_exceeded' ||
    code === 'project_spend_limit_exceeded' ||
    code === 'organization_usage_limit_exceeded'
  )
    return {
      ...base,
      kind: 'spend_limit',
      title: 'Spend limit reached',
      message:
        code === 'project_spend_limit_exceeded'
          ? 'This project reached its spend limit in OpenAI’s settings. Raise or remove it there.'
          : code === 'organization_usage_limit_exceeded'
            ? 'Your organization reached its OpenAI usage limit. Ask OpenAI for a higher limit.'
            : 'Your organization reached its spend limit in OpenAI’s settings. Raise or remove it there.',
      retryable: false
    }
  if (status === 429 && (type === 'insufficient_quota' || code === 'insufficient_quota'))
    return {
      ...base,
      kind: 'quota',
      title: 'Out of quota',
      message:
        'Your organization’s quota or billing limit was reached. Check billing in the OpenAI dashboard.',
      retryable: false
    }
  if (status === 429)
    return {
      ...base,
      kind: 'rate_limit',
      title: 'Rate limited',
      message: `OpenAI asked the app to slow down${retryAfterMs !== undefined ? ` (try again in ${Math.ceil(retryAfterMs / 1000)} s)` : ''}.`,
      retryable: true
    }
  if (status === 503 || code === 'server_is_overloaded')
    return {
      ...base,
      kind: 'overloaded',
      title: 'OpenAI is busy',
      message: 'The model is overloaded right now. Try again in a moment.',
      retryable: true
    }
  if (status >= 500)
    return {
      ...base,
      kind: 'server',
      title: 'OpenAI had a problem',
      message: `The server had an error (${status}). Try again in a moment.`,
      retryable: true
    }
  if (status === 404)
    return {
      ...base,
      kind: 'not_found',
      title: 'Not found',
      message: detail ?? 'The model or endpoint wasn’t found for this key.',
      retryable: false
    }
  if (status >= 300 && status < 400)
    return {
      ...base,
      kind: 'redirect',
      title: 'Unexpected redirect',
      message: `The API answered with a redirect (${status}), which the app never follows (it would send your key elsewhere).`,
      retryable: false
    }
  if (status === 400)
    return {
      ...base,
      kind: 'bad_request',
      title: 'The request was refused',
      message: detail ?? 'OpenAI couldn’t accept the request (400).',
      retryable: false
    }
  return {
    ...base,
    kind: 'unknown',
    title: 'Request failed',
    message: `The request failed (${status})${detail ? `: ${detail}` : '.'}`,
    retryable: false
  }
}

/** Errors that happen before any answer from the API. */
export function transportError(
  kind: 'network' | 'timeout' | 'cancelled' | 'blocked',
  detail?: string
): ApiErrorInfo {
  switch (kind) {
    case 'timeout':
      return {
        kind,
        title: 'No answer in time',
        message: 'OpenAI didn’t answer in time. Check your connection and try again.',
        retryable: true
      }
    case 'cancelled':
      return { kind, title: 'Stopped', message: 'The request was stopped.', retryable: false }
    case 'blocked':
      return {
        kind,
        title: 'Blocked by the app',
        message: detail ?? 'The app only talks to api.openai.com.',
        retryable: false
      }
    default:
      return {
        kind: 'network',
        title: 'Can’t reach OpenAI',
        message: `There’s no connection to api.openai.com${detail ? ` (${redactKeys(detail).slice(0, 120)})` : ''}. Check your internet connection.`,
        retryable: true
      }
  }
}
