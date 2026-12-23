// OpenAI API errors → the app's common error kinds, what the app tells you,
// and whether it may retry.
//
// The app branches on `error.code` (the docs say billing errors can all share
// `error.type: insufficient_quota`). Sources, checked 2026-11-18:
// https://developers.openai.com/api/docs/guides/error-codes (incl. slow_down),
// https://developers.openai.com/api/docs/guides/rate-limits (model_not_found),
// the image generation guide (moderation_blocked) and the Responses reference
// (Response.error codes, incomplete_details).

import type { ErrorInfo, ErrorKind } from '@shared/providers/types'
import { parseRetryAfter, quoting, redactKeys } from '@shared/errors'
import { chatCapabilities, imageCapabilities, SHUT_DOWN_MODELS } from './capabilities'

export { parseRetryAfter, redactKeys }

/** The app's common error kinds (src/shared/providers/types.ts). */
export type ApiErrorKind = ErrorKind
export interface ApiErrorInfo extends ErrorInfo {
  kind: ErrorKind
  retryable: boolean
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

/**
 * A model_not_found answer for a model whose shutdown date (OpenAI's
 * deprecations page, in the bundled capability map) has passed: said plainly
 * as retired (the common `model_retired` kind), not as a key or access
 * problem. The model id comes from the API's message ("The model `x` does
 * not exist…").
 */
export function retiredModel(
  message: string | undefined,
  today = new Date().toISOString().slice(0, 10)
): { model: string; label: string; date: string } | null {
  const model = message?.match(/model [`'"]([\w.:-]+)[`'"]/)?.[1]
  if (!model) return null
  const image = imageCapabilities(model)
  const chat = chatCapabilities(model)
  const date = SHUT_DOWN_MODELS[model] ?? image?.shutdownDate ?? chat?.shutdownDate
  if (!date || date > today) return null
  return { model, label: image?.label ?? chat?.label ?? model, date }
}

function retiredInfo(r: { label: string; date: string }): {
  kind: 'model_retired'
  title: string
  message: string
  retryable: false
} {
  return {
    kind: 'model_retired',
    title: 'Model retired',
    message: `${r.label} was shut down on ${r.date}. Pick another model.`,
    retryable: false
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

/** Classify an HTTP error from the API. `body` is the parsed JSON (or text) of the response. */
export function classifyApiError(
  status: number,
  body: unknown,
  retryAfter?: string | null
): ApiErrorInfo {
  const said = (body as ErrorBody | null)?.error?.message
  return quoting(apiErrorInfo(status, body, retryAfter), wordsOf(said))
}

/** OpenAI's own words as the messages below quote them. */
function wordsOf(message: unknown): string | undefined {
  return typeof message === 'string' && message ? redactKeys(message).slice(0, 400) : undefined
}

function apiErrorInfo(status: number, body: unknown, retryAfter?: string | null): ApiErrorInfo {
  const b = (typeof body === 'object' && body ? body : {}) as ErrorBody
  const code = str(b.error?.code)
  const type = str(b.error?.type)
  const apiMessage = str(b.error?.message)
  const detail = wordsOf(apiMessage)
  const retryAfterMs = parseRetryAfter(retryAfter)
  const param = str(b.error?.param)
  const base = { status, code, retryAfterMs, ...(param ? { param } : {}) }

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
  // HTTP 429 with this code: no credits left at all (the API credit that comes
  // with a ChatGPT plan is used first, then any purchased credits). Not a rate
  // limit: waiting doesn't help until the credit renews or you add credits.
  // https://developers.openai.com/api/docs/guides/chatgpt-api-credits
  if (code === 'credit_balance_exhausted')
    return {
      ...base,
      kind: 'credit_exhausted',
      title: 'Your monthly API credit is used up',
      message:
        'OpenAI refused the request: your organization has no credit left. It comes back when your monthly API credit renews, or add paid credits (or turn on auto-recharge) on OpenAI’s billing page. Nothing was charged.',
      retryable: false,
      link: {
        label: 'Open OpenAI’s billing page',
        url: 'https://platform.openai.com/settings/organization/billing/overview'
      }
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
  if (status === 429 && code === 'slow_down')
    return {
      ...base,
      kind: 'rate_limit',
      title: 'Slow down',
      message: `OpenAI asked the app to send requests more slowly${retryAfterMs !== undefined ? ` (try again in ${Math.ceil(retryAfterMs / 1000)} s)` : ''}.`,
      retryable: true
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
  if (code === 'model_not_found') {
    const retired = retiredModel(apiMessage)
    if (retired) return { ...base, ...retiredInfo(retired) }
  }
  if (code === 'model_not_found')
    return {
      ...base,
      kind: 'not_found',
      title: 'Model not available',
      message:
        detail ??
        'This key can’t use that model (it may be retired, or need verification). Pick another model.',
      retryable: false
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

/**
 * An error inside a Responses API answer (not an HTTP error): `response.failed`
 * (Response.error), a failed image_generation_call, an SSE `error` event, or
 * an incomplete response. `where` names it in the log.
 */
export function classifyResponseError(err: unknown): ApiErrorInfo {
  return quoting(
    responseErrorInfo(err),
    wordsOf((err as { message?: unknown } | null | undefined)?.message)
  )
}

function responseErrorInfo(err: unknown): ApiErrorInfo {
  const e = (typeof err === 'object' && err ? err : {}) as {
    code?: unknown
    message?: unknown
    moderation_details?: { moderation_stage?: unknown; categories?: unknown }
  }
  const code = typeof e.code === 'string' ? e.code : undefined
  const raw = wordsOf(e.message)
  if (
    code === 'moderation_blocked' ||
    code === 'image_content_policy_violation' ||
    code === 'content_filter'
  ) {
    const md = e.moderation_details
    return {
      kind: 'moderation',
      code,
      title: 'Blocked by the safety system',
      message:
        'OpenAI’s safety system declined this request. Rephrase the prompt or change the image, then try again.',
      retryable: false,
      ...(md
        ? {
            moderation: {
              stage: typeof md.moderation_stage === 'string' ? md.moderation_stage : undefined,
              categories: Array.isArray(md.categories)
                ? md.categories.filter((c): c is string => typeof c === 'string')
                : undefined
            }
          }
        : {})
    }
  }
  if (code === 'rate_limit_exceeded' || code === 'slow_down')
    return {
      kind: 'rate_limit',
      code,
      title: 'Rate limited',
      message: 'OpenAI asked the app to slow down. Try again in a moment.',
      retryable: true
    }
  if (code === 'insufficient_quota')
    return {
      kind: 'quota',
      code,
      title: 'Out of quota',
      message:
        'Your organization’s quota or billing limit was reached. Check billing in the OpenAI dashboard.',
      retryable: false
    }
  if (code === 'server_error' || code === 'server_is_overloaded')
    return {
      kind: code === 'server_error' ? 'server' : 'overloaded',
      code,
      title: 'OpenAI had a problem',
      message: 'The request failed on OpenAI’s side. Try again in a moment.',
      retryable: true
    }
  if (code === 'model_not_found') {
    const retired = retiredModel(raw)
    if (retired) return { code, ...retiredInfo(retired) }
  }
  if (code === 'model_not_found')
    return {
      kind: 'not_found',
      code,
      title: 'Model not available',
      message: raw ?? 'This key can’t use that model. Pick another model.',
      retryable: false
    }
  if (code && /^invalid_|image_too_|failed_to_download_image|empty_image_file/.test(code))
    return {
      kind: 'bad_request',
      code,
      title: 'The request was refused',
      message: raw ?? `OpenAI couldn’t use the request (${code}).`,
      retryable: false
    }
  return {
    kind: 'unknown',
    code,
    title: 'The reply failed',
    message: raw ?? `OpenAI couldn’t finish the reply${code ? ` (${code})` : ''}.`,
    retryable: true
  }
}
