// API errors → clear messages, and which may be retried (billing and safety
// errors never are; a retry never charges twice silently).

import { describe, expect, it } from 'vitest'
import {
  classifyApiError,
  parseRetryAfter,
  redactKeys,
  transportError
} from '../src/main/providers/openai/errors'

const body = (code: string | null, type = 'invalid_request_error', message = 'x') => ({
  error: { message, type, code, param: null }
})

describe('classifyApiError', () => {
  it('invalid key (401) never echoes the key', () => {
    const e = classifyApiError(
      401,
      body(
        null,
        'invalid_request_error',
        'Incorrect API key provided: sk-proj-abcdefghijklmnopqrstuvwxyz1234'
      )
    )
    expect(e.kind).toBe('invalid_key')
    expect(e.retryable).toBe(false)
    expect(JSON.stringify(e)).not.toContain('abcdefghijklmnop')
  })

  it('billing errors go by error.code and never retry', () => {
    expect(
      classifyApiError(429, body('credit_balance_exhausted', 'insufficient_quota'))
    ).toMatchObject({ kind: 'credit_exhausted', retryable: false })
    expect(
      classifyApiError(429, body('organization_spend_limit_exceeded', 'insufficient_quota'))
    ).toMatchObject({ kind: 'spend_limit', retryable: false })
    expect(
      classifyApiError(429, body('project_spend_limit_exceeded', 'insufficient_quota')).message
    ).toMatch(/project/)
    expect(classifyApiError(429, body(null, 'insufficient_quota'))).toMatchObject({
      kind: 'quota',
      retryable: false
    })
  })

  it('rate limits retry, after Retry-After', () => {
    const e = classifyApiError(429, body('slow_down', 'rate_limit_error'), '2')
    expect(e).toMatchObject({ kind: 'rate_limit', retryable: true, retryAfterMs: 2000 })
  })

  it('safety refusals keep the moderation details', () => {
    const e = classifyApiError(400, {
      error: {
        message: 'blocked',
        type: 'image_generation_user_error',
        code: 'moderation_blocked',
        moderation_details: { moderation_stage: 'output', categories: ['a'] }
      }
    })
    expect(e).toMatchObject({
      kind: 'moderation',
      retryable: false,
      moderation: { stage: 'output', categories: ['a'] }
    })
  })

  it('server trouble and overload retry; redirects never followed', () => {
    expect(
      classifyApiError(503, body('server_is_overloaded', 'service_unavailable_error'))
    ).toMatchObject({ kind: 'overloaded', retryable: true })
    expect(classifyApiError(500, 'oops')).toMatchObject({ kind: 'server', retryable: true })
    expect(classifyApiError(302, '')).toMatchObject({ kind: 'redirect', retryable: false })
    expect(classifyApiError(403, body(null))).toMatchObject({ kind: 'permission' })
  })

  it('network problems', () => {
    expect(transportError('network', 'ECONNRESET')).toMatchObject({
      kind: 'network',
      retryable: true
    })
    expect(transportError('timeout').retryable).toBe(true)
    expect(transportError('cancelled').retryable).toBe(false)
  })
})

describe('redaction', () => {
  it('hides keys and bearer tokens', () => {
    expect(redactKeys('key sk-proj-AbCdEf1234567890xyz end')).toBe('key sk-proj-… end')
    expect(redactKeys('sk-AbCdEf1234567890xyz')).toBe('sk-…')
    expect(redactKeys('Authorization: Bearer sk-abc123456789012')).not.toContain('123456789012')
  })
  it('reads Retry-After in seconds or as a date', () => {
    expect(parseRetryAfter('1.5')).toBe(1500)
    expect(parseRetryAfter(new Date(Date.now() + 3000).toUTCString())).toBeGreaterThan(1000)
    expect(parseRetryAfter(undefined)).toBeUndefined()
  })
})
