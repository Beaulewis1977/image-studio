// The Claude API and the network allow-list (1.13.0, hard rule 3): exactly its
// base, only /messages and /models, one request per call, the key in one
// header only. No network: a fetcher that records what it's asked for.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ANTHROPIC_BASE,
  checkApiBase,
  checkEndpointBase,
  NetworkBlockedError,
  policyAllows
} from '../src/main/core/net-guard'
import { fixtureEndpoint } from '../src/main/fixtures/endpoint'
import type { FetchInit } from '../src/main/net/http'
import {
  AnthropicClient,
  ANTHROPIC_PATHS,
  API_VERSION
} from '../src/main/providers/anthropic/client'
import { classifyAnthropicError } from '../src/main/providers/anthropic/errors'
import { ProviderError } from '../src/main/providers/types'
import { bindEndpointKeys, EndpointStore, parseEndpoints } from '../src/main/services/endpoints'
import { keyProblem, SecretsService } from '../src/main/services/secrets'
import { redactKeys } from '../src/shared/errors'
import { makeTemp, removeTemp, testKeyBox } from './helpers'

const KEY = 'sk-ant-api03-test-0123456789abcdefghij'

function client(status = 200, body: unknown = { data: [] }, o: { key?: string | null } = {}) {
  const calls: { url: string; init: FetchInit }[] = []
  const text = JSON.stringify(body)
  const c = new AnthropicClient({
    base: checkApiBase(ANTHROPIC_BASE, false, ANTHROPIC_BASE),
    fetcher: async (url, init) => {
      calls.push({ url, init })
      return { ok: status < 300, status, header: () => null, text }
    },
    streamFetcher: async (url, init) => {
      calls.push({ url, init })
      return { ok: status < 300, status, header: () => null, body: new Response(text).body }
    },
    getKey: async () => (o.key === undefined ? KEY : o.key)
  })
  return { c, calls }
}

const thrown = async (p: Promise<unknown>): Promise<ProviderError> =>
  p.then(
    () => {
      throw new Error('it didn’t throw')
    },
    (e) => e as ProviderError
  )

describe('the allow-list', () => {
  it('only the API base, never another path of the host or a look-alike', () => {
    const policy = { bases: [], anthropic: ANTHROPIC_BASE }
    expect(ANTHROPIC_BASE).toBe('https://api.anthropic.com/v1')
    expect(policyAllows('https://api.anthropic.com/v1/messages', policy, 'POST')).toBe(true)
    for (const url of [
      'https://api.anthropic.com/v2/messages',
      'https://api.anthropic.com/api/oauth',
      'http://api.anthropic.com/v1/messages',
      'https://api.anthropic.com.evil.com/v1/messages',
      'https://platform.claude.com/v1/messages'
    ])
      expect(policyAllows(url, policy, 'POST')).toBe(false)
    expect(() => checkApiBase(ANTHROPIC_BASE, true)).toThrow(/fake servers/)
    expect(() => checkApiBase('https://api.anthropic.com/v2', false, ANTHROPIC_BASE)).toThrow(
      NetworkBlockedError
    )
  })

  it('exactly POST /messages and GET /models (review 1, 3)', () => {
    const policy = { bases: [], anthropic: ANTHROPIC_BASE }
    const ok = (method: string, path: string): boolean =>
      policyAllows(`${ANTHROPIC_BASE}${path}`, policy, method)
    expect(ok('POST', '/messages')).toBe(true)
    expect(ok('GET', '/models?limit=1000&after_id=x')).toBe(true)
    for (const [method, path] of [
      ['GET', '/messages'],
      ['POST', '/models'],
      ['DELETE', '/models'],
      ['POST', '/files'],
      ['GET', '/files'],
      ['POST', '/messages/batches'],
      ['POST', '/messages/count_tokens'],
      ['GET', '/models/claude-opus-5-6'],
      ['GET', '/organizations/cost_report'],
      ['POST', '/messages/'],
      ['POST', '']
    ])
      expect([method, path, ok(method, path)]).toEqual([method, path, false])
    // Your own endpoint there (from before 1.13.0) has its own permission.
    const mine = { ...policy, userBases: () => [ANTHROPIC_BASE] }
    expect(policyAllows(`${ANTHROPIC_BASE}/chat/completions`, mine, 'POST')).toBe(true)
  })

  it('a built-in host is refused as a new endpoint on any port, with a dot at its end too', () => {
    for (const host of ['api.anthropic.com', 'api.openai.com', 'generativelanguage.googleapis.com'])
      for (const at of [`${host}:8443`, `${host}.`, `${host.toUpperCase()}.:8443`])
        expect(() => checkEndpointBase(`https://${at}/v1`)).toThrow(/built-in/)
    expect(checkEndpointBase('https://api.anthropic.com.example.org/v1')).toBe(
      'https://api.anthropic.com.example.org/v1'
    )
  })

  it('an endpoint saved before 1.13.0 loads as it did, and an upgrade never drops its key (review 2, 1)', async () => {
    const dir = await makeTemp('saved-endpoints')
    try {
      const bases = [
        'https://api.openai.com:8443/v1',
        'https://api.openai.com./v1',
        'https://generativelanguage.googleapis.com:8443/v1beta',
        'https://generativelanguage.googleapis.com./v1beta',
        ANTHROPIC_BASE,
        'https://api.anthropic.com:8443/v1',
        'https://api.anthropic.com./v1'
      ]
      const endpoints = bases.map((base, i) => ({
        ...fixtureEndpoint(base),
        id: `custom-0000000${i}`,
        createdAt: 1,
        removed: false,
        pricesSaved: '2026-12-01'
      }))
      await writeFile(join(dir, 'endpoints.json'), JSON.stringify({ version: 1, endpoints }))
      const secrets = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
      await secrets.load()
      for (const e of endpoints) await secrets.add(e.id, 'Mine', `sk-mine-${e.id}`, e.base)
      // The start of the app after the upgrade.
      const store = new EndpointStore(join(dir, 'endpoints.json'), [dir])
      await store.load()
      await bindEndpointKeys(store, secrets)
      expect(store.bases()).toEqual(bases)
      for (const e of endpoints) expect(await secrets.getFor(e.id, e.base)).toBe(`sk-mine-${e.id}`)
      // A new one there is still refused.
      for (const base of bases)
        await expect(store.add({ name: 'New', base })).rejects.toThrow(/built-in/)
    } finally {
      await removeTemp(dir)
    }
  })

  it('the client opens /messages and /models only', () => {
    const { c } = client()
    expect(ANTHROPIC_PATHS).toEqual(['/models', '/messages'])
    expect(c.url('/messages')).toBe('https://api.anthropic.com/v1/messages')
    for (const path of [
      '/files',
      '/messages/batches',
      '/messages/count_tokens',
      '/organizations/cost_report',
      '/../v1/files',
      '/skills'
    ])
      expect(() => c.url(path)).toThrow(NetworkBlockedError)
  })

  it('an endpoint you already have on that host still loads; a new one is refused', () => {
    const e = {
      ...fixtureEndpoint(ANTHROPIC_BASE),
      createdAt: 1,
      removed: false,
      pricesSaved: '2026-12-01'
    }
    expect(parseEndpoints({ endpoints: [e] }).endpoints.map((x) => x.base)).toEqual([
      ANTHROPIC_BASE
    ])
    expect(() => checkEndpointBase(ANTHROPIC_BASE)).toThrow(/built-in/)
    // The other built-in hosts never load from a hand-edited file.
    expect(
      parseEndpoints({ endpoints: [{ ...e, base: 'https://api.openai.com/v1' }] }).endpoints
    ).toEqual([])
  })
})

describe('the key', () => {
  it('goes in the Authorization header only, with the API version', async () => {
    const { c, calls } = client()
    await c.listModels()
    const { url, init } = calls[0]
    expect(url).toBe('https://api.anthropic.com/v1/models?limit=1000')
    expect(init.headers.Authorization).toBe(`Bearer ${KEY}`)
    expect(init.headers['anthropic-version']).toBe(API_VERSION)
    expect(JSON.stringify({ url, h: { ...init.headers, Authorization: '' } })).not.toContain(KEY)
  })

  it('none saved: nothing is sent', async () => {
    const { c, calls } = client(200, {}, { key: null })
    expect((await thrown(c.stream({}))).info.kind).toBe('invalid_key')
    expect(calls).toHaveLength(0)
  })

  it('an Admin key is refused, and an echoed key is never shown', () => {
    expect(keyProblem('sk-ant-admin01-0123456789abcdefghij', 'anthropic')).toMatch(/Admin key/)
    expect(keyProblem(KEY, 'anthropic')).toBeNull()
    expect(redactKeys(`bad key ${KEY}`)).not.toContain('0123456789')
  })
})

describe('one request per call', () => {
  it('a failed request is never sent again, and isn’t charged', async () => {
    for (const status of [400, 401, 402, 403, 404, 413, 429, 500, 504, 529]) {
      const { c, calls } = client(status, { type: 'error', error: { message: 'No.' } })
      const err = await thrown(c.stream({ model: 'm' }))
      expect(err.charged).toBe('no')
      expect(calls).toHaveLength(1)
    }
  })

  it('beforeSend is the last step: when it throws, nothing is sent', async () => {
    const { c, calls } = client()
    const stop = new ProviderError({ kind: 'budget', title: 'x', message: 'x' })
    const err = await thrown(
      c.stream(
        {},
        {
          beforeSend: () => {
            throw stop
          }
        }
      )
    )
    expect(err).toBe(stop)
    expect(calls).toHaveLength(0)
  })
})

describe('errors', () => {
  const of = (status: number, type: string, message: string, code?: string) =>
    classifyAnthropicError(status, {
      type: 'error',
      error: { type, message, ...(code ? { details: { error_code: code } } : {}) }
    })

  it('credit, spend limits, rate limits and keys are told apart', () => {
    const low =
      'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'
    expect(of(400, 'invalid_request_error', low).kind).toBe('credit_exhausted')
    expect(of(402, 'billing_error', 'Payment issue').kind).toBe('credit_exhausted')
    const cap = of(429, 'rate_limit_error', 'You have reached…', 'enforced_spend_limit_reached')
    expect([cap.kind, cap.retryable]).toEqual(['spend_limit', false])
    const mine = 'You have reached your specified API usage limits. You will regain access soon.'
    expect(of(400, 'invalid_request_error', mine).kind).toBe('spend_limit')
    const rate = of(429, 'rate_limit_error', 'Slow down', 'ramp_limit_exceeded')
    expect([rate.kind, rate.retryable]).toEqual(['rate_limit', true])
    expect(of(401, 'authentication_error', 'bad').kind).toBe('invalid_key')
    expect(of(529, 'overloaded_error', 'Overloaded').kind).toBe('overloaded')
    const scope =
      'This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header'
    expect(of(400, 'invalid_request_error', scope).message).toMatch(/Scope set to one workspace/)
  })

  it('Anthropic’s own words are marked, so no card keeps them', () => {
    expect(of(400, 'invalid_request_error', 'messages.0: “a red fox”').quoted).toBe(true)
    expect(classifyAnthropicError(500, '<html>oops</html>').quoted).toBe(true)
  })
})
