// Gemini API errors → the app's common error kinds. The codes are the
// Interactions API's (https://aistudio.google.com/docs/api-errors.md, checked
// 2026-11-24): `{"error": {"code": "...", "message": "..."}}` in the body of
// an HTTP error, or in an SSE `error` event. A code not listed falls back to
// the snake_case form of the HTTP status.
//
// "If your request fails with a 400 or 500 error, you won't be charged"
// (billing.md, FAQ), so those are never counted.

import { quoting } from '@shared/errors'
import type { ErrorInfo } from '@shared/providers/types'

export const GEMINI_BILLING_PAGE = 'https://aistudio.google.com/billing'
export const GEMINI_KEYS_PAGE = 'https://aistudio.google.com/api-keys'

/** Codes for a blocked output (generation blocked codes): safety, never retried. */
const BLOCKED: Record<string, string> = {
  safety: 'Google’s safety filters blocked it.',
  recitation: 'Google blocked it as possible copyrighted material.',
  language: 'Google blocked it: the language isn’t supported.',
  prohibited_content: 'Google’s prohibited-content rules blocked it.',
  spii: 'Google blocked it for sensitive personal information.',
  blocklist: 'Google blocked it: it contains a term on a blocklist.',
  image_safety: 'Google’s safety filters blocked the image.',
  image_prohibited_content: 'Google’s prohibited-content rules blocked the image.',
  image_recitation: 'Google blocked the image as possible copyrighted material.',
  image_other: 'Google blocked the image (it didn’t say why).',
  content_blocked: 'Google blocked it for a policy reason.'
}

function bodyError(body: unknown): { code?: string; message?: string } {
  const e = (body as { error?: unknown } | null)?.error
  if (!e || typeof e !== 'object') return {}
  const r = e as { code?: unknown; message?: unknown; status?: unknown }
  return {
    ...(typeof r.code === 'string' ? { code: r.code } : {}),
    ...(typeof r.message === 'string' ? { message: r.message.slice(0, 600) } : {})
  }
}

/** A Gemini error code (and HTTP status, when there is one) in the app's terms. */
export function geminiError(
  code: string | undefined,
  message: string | undefined,
  status?: number
): ErrorInfo {
  return quoting(errorInfo(code, message, status), message)
}

function errorInfo(
  code: string | undefined,
  message: string | undefined,
  status?: number
): ErrorInfo {
  const msg = message ?? (status ? `Google answered ${status}.` : 'Google reported an error.')
  const base = { ...(status ? { status } : {}), ...(code ? { code } : {}) }
  // A model Google has retired (for new keys or for everyone): a 404 such as
  // "This model models/gemini-2.5-flash-lite is no longer available to new
  // users. Please update your code to use models/…" (real-data check,
  // 2026-11-27). Said as retired, with Google's own words and its suggestion.
  if (
    (status === 404 || code === 'not_found' || code === 'model_not_found') &&
    /no longer available/i.test(msg)
  )
    return {
      ...base,
      kind: 'model_retired',
      title: 'Model retired',
      message: `${msg} Pick another model.`,
      retryable: false
    }
  if (code && BLOCKED[code])
    return {
      ...base,
      kind: 'moderation',
      title: 'Blocked by Google',
      message: `${BLOCKED[code]} Nothing more is sent; change the prompt or images and try again.`,
      retryable: false,
      moderation: { categories: [code] }
    }
  switch (code) {
    case 'authentication':
      return {
        ...base,
        kind: 'invalid_key',
        title: 'Google rejected the key',
        message: `${msg} Check the key in Settings → Providers & accounts → Google Gemini.`,
        retryable: false,
        link: { label: 'Google AI Studio keys', url: GEMINI_KEYS_PAGE }
      }
    case 'payment_required':
      return {
        ...base,
        kind: 'credit_exhausted',
        title: 'Your Google Prepay balance is used up',
        message:
          'Google refuses requests until you add credits (or turn on auto-reload) in AI Studio Billing. Promotional credits pause too while the Prepay balance is $0. Nothing was charged.',
        retryable: false,
        link: { label: 'AI Studio Billing', url: GEMINI_BILLING_PAGE }
      }
    case 'permission_denied':
      return {
        ...base,
        kind: 'permission',
        title: 'Google refused this key or project',
        message: `${msg} The project may need billing, verification or a different key.`,
        retryable: false,
        link: { label: 'AI Studio Billing', url: GEMINI_BILLING_PAGE }
      }
    case 'model_not_found':
      return {
        ...base,
        kind: 'not_found',
        title: 'Model not available',
        message: `${msg} Google may have retired it, or this key can’t use it.`,
        retryable: false
      }
    case 'not_found':
      return {
        ...base,
        kind: 'not_found',
        title: 'Not found at Google',
        message: msg,
        retryable: false
      }
    case 'rate_limit_exceeded':
    case 'too_many_requests':
      return {
        ...base,
        kind: 'rate_limit',
        title: 'Google’s rate limit',
        message: `${msg} Wait a moment and try again (Google’s limits are per project).`,
        retryable: true,
        retryAfterMs: 20_000
      }
    case 'quota_exceeded':
      return {
        ...base,
        kind: 'quota',
        title: 'Daily quota reached at Google',
        message: `${msg} It resets daily; a higher usage tier raises it.`,
        retryable: false
      }
    case 'failed_precondition':
      return {
        ...base,
        kind: 'permission',
        title: 'Google needs something set up first',
        message: `${msg} (For example, billing may be off for this key’s project.)`,
        retryable: false,
        link: { label: 'AI Studio Billing', url: GEMINI_BILLING_PAGE }
      }
    case 'invalid_request':
    case 'parameter_unknown':
    case 'out_of_range':
    case 'malformed_function_call':
    case 'malformed_tool_call':
    case 'unexpected_tool_call':
    case 'too_many_tool_calls':
    case 'missing_thought_signature':
      return {
        ...base,
        kind: 'bad_request',
        title: 'Google refused the request',
        message: msg,
        retryable: false
      }
    case 'no_image':
      return {
        ...base,
        kind: 'bad_request',
        title: 'No image came back',
        message: 'The model couldn’t make an image for this prompt. Try rewording it.',
        retryable: false
      }
    case 'no_video':
      return {
        ...base,
        kind: 'bad_request',
        title: 'No video came back',
        message: `Google finished without a video. ${message ?? 'Try rewording the prompt.'}`,
        retryable: false
      }
    case 'cancelled':
      return { ...base, kind: 'cancelled', title: 'Stopped', message: 'The request was stopped.' }
    case 'service_unavailable':
      return {
        ...base,
        kind: 'overloaded',
        title: 'Google is busy',
        message: `${msg} Try again in a little while.`,
        retryable: true,
        retryAfterMs: 15_000
      }
    case 'deadline_exceeded':
    case 'gateway_timeout':
      return {
        ...base,
        kind: 'timeout',
        title: 'Google took too long',
        message: msg,
        retryable: true
      }
  }
  if (status === 401) return errorInfo('authentication', message, status)
  if (status === 402) return errorInfo('payment_required', message, status)
  if (status === 403) return errorInfo('permission_denied', message, status)
  if (status === 404) return errorInfo('not_found', message, status)
  if (status === 429) return errorInfo('rate_limit_exceeded', message, status)
  if (status === 400) return errorInfo('invalid_request', message, status)
  if (status === 503) return errorInfo('service_unavailable', message, status)
  if (status === 504) return errorInfo('deadline_exceeded', message, status)
  return {
    ...base,
    kind: 'server',
    title: 'Google had a problem',
    message: msg,
    retryable: true
  }
}

/** An HTTP error answer from the Gemini API. */
export function classifyGeminiError(status: number, body: unknown): ErrorInfo {
  const e = bodyError(body)
  const text = typeof body === 'string' && !e.message ? body.slice(0, 200) : undefined
  return geminiError(e.code, e.message ?? text, status)
}

/** Errors before or around a request (no answer from Google). */
export function geminiTransport(
  kind: 'network' | 'timeout' | 'cancelled' | 'blocked',
  detail?: string
): ErrorInfo {
  switch (kind) {
    case 'cancelled':
      return { kind, title: 'Stopped', message: 'The request was stopped.' }
    case 'timeout':
      return {
        kind,
        title: 'Google took too long',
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
        title: 'Can’t reach Google',
        message: `Check your internet connection.${detail ? ` (${detail.slice(0, 120)})` : ''}`,
        retryable: true
      }
  }
}
