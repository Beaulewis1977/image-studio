// A custom endpoint's errors (Phase 10a) → the app's common error kinds.
// OpenAI-compatible servers differ: most answer `{"error": {"message",
// "type", "code"}}` (OpenAI's shape), some `{"error": "…"}`, `{"message"}`,
// `{"detail"}` or `{"msg"}`. So the HTTP status decides the kind (401/403 key,
// 402 out of credit, 429 rate limit, 5xx server), with the body's code for
// content filters and unknown models. Research of 2026-11-30 (OpenRouter,
// Together, Groq, Fireworks, DeepInfra, Mistral, Ollama, LM Studio, vLLM,
// llama.cpp, LocalAI): 402 is "out of credit" where it's documented.

import { quoting } from '@shared/errors'
import type { ErrorInfo } from '@shared/providers/types'

type Json = Record<string, unknown>

/** The message and code in an error body, whatever its shape. */
export function bodyError(body: unknown): { message?: string; code?: string } {
  if (typeof body === 'string') return body.trim() ? { message: body.trim().slice(0, 600) } : {}
  if (!body || typeof body !== 'object') return {}
  const b = body as Json
  const e = b.error
  const inner = e && typeof e === 'object' ? (e as Json) : b
  const message =
    typeof e === 'string'
      ? e
      : [inner.message, inner.msg, inner.detail].find((v) => typeof v === 'string')
  const code = [inner.code, inner.type].find((v) => typeof v === 'string' || typeof v === 'number')
  return {
    ...(typeof message === 'string' && message ? { message: message.slice(0, 600) } : {}),
    ...(code !== undefined ? { code: String(code) } : {})
  }
}

const FILTERED = /content[_ ]?(filter|policy)|moderation|safety|flagged/i

/** An error the endpoint answered (HTTP status and body) in the app's terms. */
export function compatError(
  name: string,
  status: number,
  body: unknown,
  retryAfter?: string | null
): ErrorInfo {
  return quoting(errorInfo(name, status, body, retryAfter), bodyError(body).message)
}

function errorInfo(
  name: string,
  status: number,
  body: unknown,
  retryAfter?: string | null
): ErrorInfo {
  const { message, code } = bodyError(body)
  const msg = message ?? `${name} answered ${status}.`
  const base = { status, ...(code ? { code } : {}) }
  if (FILTERED.test(code ?? '') || (status === 400 && FILTERED.test(msg)))
    return {
      ...base,
      kind: 'moderation',
      title: `${name} refused it`,
      message: msg,
      retryable: false
    }
  if (status === 401)
    return {
      ...base,
      kind: 'invalid_key',
      title: `${name} refused the key`,
      message: `${msg} Check the key in Settings → Providers & accounts → Custom endpoints.`,
      retryable: false
    }
  if (status === 403)
    return { ...base, kind: 'permission', title: `Not allowed at ${name}`, message: msg }
  if (status === 402)
    return {
      ...base,
      kind: 'credit_exhausted',
      title: `Out of credit at ${name}`,
      message: msg,
      retryable: false
    }
  if (status === 429) {
    const secs = Number(retryAfter)
    return {
      ...base,
      kind: 'rate_limit',
      title: `${name} is rate-limiting`,
      message: msg,
      retryable: true,
      ...(Number.isFinite(secs) && secs > 0 ? { retryAfterMs: Math.min(secs, 600) * 1000 } : {})
    }
  }
  if (status === 404)
    return { ...base, kind: 'not_found', title: `Not found at ${name}`, message: msg }
  if (status === 408 || status === 504)
    return { ...base, kind: 'timeout', title: `${name} timed out`, message: msg, retryable: true }
  if (status >= 500)
    return {
      ...base,
      kind: 'server',
      title: `${name} had a problem`,
      message: msg,
      retryable: true
    }
  if (status >= 300 && status < 400)
    return {
      ...base,
      kind: 'redirect',
      title: `${name} redirected the request`,
      message: 'The app doesn’t follow redirects (the address may be wrong).',
      retryable: false
    }
  return {
    ...base,
    kind: 'bad_request',
    title: `${name} refused the request`,
    message: msg,
    retryable: false
  }
}

/** Errors on the way (no answer): blocked, stopped, timed out, network. */
export function compatTransport(
  name: string,
  kind: 'blocked' | 'cancelled' | 'timeout' | 'network',
  detail?: string
): ErrorInfo {
  if (kind === 'blocked')
    return {
      kind: 'blocked',
      title: 'Blocked by the network allow-list',
      message: detail ?? `The app may only reach ${name}’s address.`,
      retryable: false
    }
  if (kind === 'cancelled')
    return { kind: 'cancelled', title: 'Stopped', message: 'It was stopped.' }
  if (kind === 'timeout')
    return {
      kind: 'timeout',
      title: `${name} didn’t answer in time`,
      message: 'Try again in a moment.',
      retryable: true
    }
  return {
    kind: 'network',
    title: `Can’t reach ${name}`,
    message: detail ? `${detail}` : 'Check the address and that the server is running.',
    retryable: true
  }
}
