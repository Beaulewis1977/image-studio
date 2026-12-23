// Claude API errors → the app's common error kinds
// (https://platform.claude.com/docs/en/api/errors and
// https://platform.claude.com/docs/en/api/rate-limits, checked 2026-12-22):
// `{"type": "error", "error": {"type", "message", "details": {"error_code"}}}`
// in the body of an HTTP error, or in an SSE `error` event.
//
// "You're billed only for successful API calls and completed tasks. Failed
// requests aren't charged." (support.claude.com/en/articles/8977456, checked
// 2026-12-22), so an HTTP error is never counted. A connection that drops or
// times out in the middle is still charged there: those may have been charged.

import { quoting, redactKeys } from '@shared/errors'
import type { ErrorInfo } from '@shared/providers/types'

export const ANTHROPIC_BILLING_PAGE = 'https://platform.claude.com/spending/billing'
export const ANTHROPIC_KEYS_PAGE = 'https://platform.claude.com/keys/api-keys'
export const ANTHROPIC_LIMITS_PAGE = 'https://platform.claude.com/spending/spend-limits'

const SETTINGS = 'Settings → Providers & accounts → Anthropic'

export interface AnthropicErrorBody {
  type?: string
  message?: string
  /** `error.details.error_code`: one cause of a type that covers several. */
  code?: string
}

export function bodyError(body: unknown): AnthropicErrorBody {
  const e = (body as { error?: unknown } | null)?.error
  if (!e || typeof e !== 'object') return {}
  const r = e as { type?: unknown; message?: unknown; details?: { error_code?: unknown } | null }
  const code = r.details && typeof r.details === 'object' ? r.details.error_code : undefined
  return {
    ...(typeof r.type === 'string' ? { type: r.type } : {}),
    ...(typeof r.message === 'string' ? { message: redactKeys(r.message.slice(0, 600)) } : {}),
    ...(typeof code === 'string' ? { code } : {})
  }
}

/** A Claude API error (with its HTTP status, when it has one) in the app's terms. */
export function anthropicError(
  e: AnthropicErrorBody,
  status?: number,
  retryAfterMs?: number
): ErrorInfo {
  return quoting(errorInfo(e, status, retryAfterMs), e.message)
}

function errorInfo(e: AnthropicErrorBody, status?: number, retryAfterMs?: number): ErrorInfo {
  const msg =
    e.message ?? (status ? `Anthropic answered ${status}.` : 'Anthropic reported an error.')
  const code = e.code ?? e.type
  const base = { ...(status ? { status } : {}), ...(code ? { code } : {}) }
  const billing = { label: 'Claude Console billing', url: ANTHROPIC_BILLING_PAGE }
  // The documented words of a used-up balance, whatever its status.
  if (status === 402 || e.type === 'billing_error' || /credit balance is too low/i.test(msg))
    return {
      ...base,
      kind: 'credit_exhausted',
      title: 'Your Anthropic credit is used up',
      message:
        'Anthropic refuses requests until your next monthly API credit arrives, or until you buy credits or turn on auto-reload in the Claude Console. Nothing was charged.',
      retryable: false,
      link: billing
    }
  // Your own spend limit (a 400), or the usage tier's monthly cap (a 429 with this code).
  if (
    e.code === 'enforced_spend_limit_reached' ||
    /^You have reached your specified (workspace )?API usage limits/i.test(msg)
  )
    return {
      ...base,
      kind: 'spend_limit',
      title: 'Spend limit reached at Anthropic',
      message: `${msg} Raise the limit in the Claude Console to go on sooner.`,
      retryable: false,
      link: { label: 'Claude Console spend limits', url: ANTHROPIC_LIMITS_PAGE }
    }
  if (/not scoped to a workspace/i.test(msg))
    return {
      ...base,
      kind: 'permission',
      title: 'This key isn’t tied to one workspace',
      message: `Create a key in the Claude Console with its Scope set to one workspace, and add it in ${SETTINGS}.`,
      retryable: false,
      link: { label: 'Claude Console API keys', url: ANTHROPIC_KEYS_PAGE }
    }
  switch (e.type) {
    case 'authentication_error':
      return {
        ...base,
        kind: 'invalid_key',
        title: 'Anthropic rejected the key',
        message: `${msg} Check the key in ${SETTINGS} (it may have expired).`,
        retryable: false,
        link: { label: 'Claude Console API keys', url: ANTHROPIC_KEYS_PAGE }
      }
    case 'permission_error':
      return {
        ...base,
        kind: 'permission',
        title: 'Anthropic refused this key',
        message: `${msg} The key’s workspace or role may not allow it.`,
        retryable: false
      }
    case 'not_found_error':
      return {
        ...base,
        kind: 'not_found',
        title: 'Not found at Anthropic',
        message: `${msg} The model may be retired, or this key can’t use it.`,
        retryable: false
      }
    case 'request_too_large':
      return {
        ...base,
        kind: 'bad_request',
        title: 'Too much for one request',
        message:
          'This request is over Anthropic’s size limit. Send fewer or smaller images and files, or start a new chat.',
        retryable: false
      }
    case 'rate_limit_error':
      return {
        ...base,
        kind: 'rate_limit',
        title: 'Anthropic’s rate limit',
        message: `${msg} Wait a moment and try again.`,
        retryable: true,
        retryAfterMs: retryAfterMs ?? 20_000
      }
    case 'overloaded_error':
      return {
        ...base,
        kind: 'overloaded',
        title: 'Anthropic is busy',
        message: `${msg} Try again in a little while.`,
        retryable: true,
        retryAfterMs: retryAfterMs ?? 15_000
      }
    case 'timeout_error':
      return {
        ...base,
        kind: 'timeout',
        title: 'Anthropic took too long',
        message: msg,
        retryable: true
      }
    case 'invalid_request_error':
      return {
        ...base,
        kind: 'bad_request',
        title: 'Anthropic refused the request',
        message: msg,
        retryable: false
      }
  }
  const byStatus: Record<number, string> = {
    400: 'invalid_request_error',
    401: 'authentication_error',
    403: 'permission_error',
    404: 'not_found_error',
    413: 'request_too_large',
    429: 'rate_limit_error',
    504: 'timeout_error',
    529: 'overloaded_error'
  }
  const type = status ? byStatus[status] : undefined
  if (type && type !== e.type) return errorInfo({ ...e, type }, status, retryAfterMs)
  if (status && status >= 300 && status < 400)
    return {
      ...base,
      kind: 'redirect',
      title: 'Unexpected redirect',
      message: 'Anthropic’s address answered with a redirect, which the app never follows.',
      retryable: false
    }
  return {
    ...base,
    kind: 'server',
    title: 'Anthropic had a problem',
    message: msg,
    retryable: true
  }
}

/** An HTTP error answer from the Claude API. */
export function classifyAnthropicError(
  status: number,
  body: unknown,
  retryAfterMs?: number
): ErrorInfo {
  const e = bodyError(body)
  const text = typeof body === 'string' && !e.message ? redactKeys(body.slice(0, 200)) : undefined
  return anthropicError(text ? { ...e, message: text } : e, status, retryAfterMs)
}

/** Errors before or around a request (no answer from Anthropic). */
export function anthropicTransport(
  kind: 'network' | 'timeout' | 'cancelled' | 'blocked',
  detail?: string
): ErrorInfo {
  switch (kind) {
    case 'cancelled':
      return { kind, title: 'Stopped', message: 'The request was stopped.' }
    case 'timeout':
      return {
        kind,
        title: 'Anthropic took too long',
        message: 'No answer in time. Try again.',
        retryable: true
      }
    case 'blocked':
      return {
        kind,
        title: 'Blocked by the app',
        message: detail ?? 'The app’s network allow-list refused this address.',
        retryable: false
      }
    default:
      return {
        kind: 'network',
        title: 'Can’t reach Anthropic',
        message: `Check your internet connection.${detail ? ` (${detail.slice(0, 120)})` : ''}`,
        retryable: true
      }
  }
}
