// The network allow-list (CLAUDE.md hard rule 3) and the OpenAI client,
// against the local fake server only (rule 4: tests never call the real API).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  checkApiBase,
  externalAllowed,
  guardFetch,
  NetworkBlockedError,
  OPENAI_BASE,
  outboundAllowed,
  rendererRequestAllowed
} from '../src/main/core/net-guard'
import { OpenAIClient, OpenAIError } from '../src/main/providers/openai/client'
import { createFetcher } from '../src/main/net/http'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'

describe('allow-list', () => {
  it('the real API base is exactly api.openai.com/v1', () => {
    expect(checkApiBase('https://api.openai.com/v1/', false)).toBe(OPENAI_BASE)
    expect(() => checkApiBase('https://api.openai.com.evil.com/v1', false)).toThrow(
      NetworkBlockedError
    )
    expect(() => checkApiBase('http://api.openai.com/v1', false)).toThrow(NetworkBlockedError)
    expect(() => checkApiBase('http://127.0.0.1:9/v1', false)).toThrow(NetworkBlockedError)
  })
  it('fixtures and tests only talk to a local fake server, never the real API', () => {
    expect(checkApiBase('http://127.0.0.1:5000/v1', true)).toBe('http://127.0.0.1:5000/v1')
    expect(() => checkApiBase(OPENAI_BASE, true)).toThrow(/fake OpenAI server/)
    expect(() => checkApiBase('http://192.168.1.5:5000/v1', true)).toThrow()
  })
  it('outbound URLs must be on the API base', () => {
    expect(outboundAllowed('https://api.openai.com/v1/models', OPENAI_BASE)).toBe(true)
    expect(outboundAllowed('https://api.openai.com/v2/x', OPENAI_BASE)).toBe(false)
    expect(outboundAllowed('https://user:pw@api.openai.com/v1/models', OPENAI_BASE)).toBe(false)
    expect(outboundAllowed('https://example.com/v1/models', OPENAI_BASE)).toBe(false)
  })
  it('the guarded fetch refuses anything else before connecting', async () => {
    let called = 0
    const inner = (async () => {
      called++
      return new Response('{}')
    }) as typeof fetch
    const f = guardFetch(inner, () => OPENAI_BASE)
    await expect(f('https://telemetry.example.com/collect')).rejects.toThrow(NetworkBlockedError)
    await expect(guardFetch(inner, () => null)('https://api.openai.com/v1/models')).rejects.toThrow(
      NetworkBlockedError
    )
    await f('https://api.openai.com/v1/models')
    expect(called).toBe(1)
  })
  it('the window only loads the app itself', () => {
    expect(rendererRequestAllowed('file:///C:/app/index.html', undefined)).toBe(true)
    expect(rendererRequestAllowed('https://fonts.googleapis.com/x', undefined)).toBe(false)
    expect(
      rendererRequestAllowed('http://localhost:5173/src/main.tsx', 'http://localhost:5173')
    ).toBe(true)
    expect(rendererRequestAllowed('http://localhost:5174/', 'http://localhost:5173')).toBe(false)
  })
  it('only OpenAI’s pages open in the browser', () => {
    expect(externalAllowed('https://platform.openai.com/settings/organization/api-keys')).toBe(true)
    expect(externalAllowed('https://openai.com.evil.io/')).toBe(false)
    expect(externalAllowed('http://platform.openai.com/')).toBe(false)
    expect(externalAllowed('file:///C:/Windows')).toBe(false)
  })
})

describe('OpenAI client against the fake server', () => {
  let fake: FakeOpenAI
  let key: string | null = 'sk-fake-ok-testtesttesttest'
  let client: OpenAIClient
  beforeAll(async () => {
    fake = await startFakeOpenAI({ slowMs: 2000 })
    client = new OpenAIClient({
      base: checkApiBase(fake.base, true),
      fetcher: createFetcher(guardFetch(fetch, () => fake.base)),
      getKey: async () => key,
      timeoutMs: 1500
    })
  })
  afterAll(async () => {
    await fake.close()
  })

  const fail = async (scenario: string): Promise<OpenAIError> => {
    key = `sk-fake-${scenario}-testtesttesttest`
    try {
      await client.listModels()
    } catch (e) {
      return e as OpenAIError
    } finally {
      key = 'sk-fake-ok-testtesttesttest'
    }
    throw new Error('expected an error')
  }

  it('lists the models', async () => {
    const models = await client.listModels()
    expect(models.map((m) => m.id)).toContain('gpt-image-2.6-sunburst')
    expect(fake.calls.at(-1)).toMatchObject({ method: 'GET', path: '/v1/models', authorized: true })
  })

  it('maps every error, without the key in the message', async () => {
    const cases: [string, string][] = [
      ['invalid_key', 'invalid_key'],
      ['ratelimit', 'rate_limit'],
      ['credit', 'credit_exhausted'],
      ['spendlimit', 'spend_limit'],
      ['quota', 'quota'],
      ['moderation', 'moderation'],
      ['overloaded', 'overloaded'],
      ['servererror', 'server'],
      ['redirect', 'redirect'],
      ['drop', 'network'],
      ['slow', 'timeout']
    ]
    for (const [scenario, kind] of cases) {
      const e = await fail(scenario)
      expect(e, scenario).toBeInstanceOf(OpenAIError)
      expect(e.info.kind, scenario).toBe(kind)
      expect(JSON.stringify(e.info)).not.toContain('testtesttesttest')
    }
  })

  it('never follows a redirect (the key would go elsewhere), and sends each request once', async () => {
    const before = fake.calls.length
    const e = await fail('redirect')
    expect(e.info.kind).toBe('redirect')
    expect(fake.calls.length - before).toBe(1)
  })

  it('makes no request without a key', async () => {
    const before = fake.calls.length
    key = null
    await expect(client.listModels()).rejects.toMatchObject({
      info: { kind: 'invalid_key', title: 'No API key' }
    })
    key = 'sk-fake-ok-testtesttesttest'
    expect(fake.calls.length).toBe(before)
  })

  it('only allow-listed endpoints, and the Admin key only reads costs', async () => {
    expect(() => client.url('/files' as never)).toThrow(NetworkBlockedError)
    await expect(
      client.request('GET', '/organization/costs', { key: 'api' })
    ).rejects.toMatchObject({ info: { kind: 'blocked' } })
    await expect(
      client.request('POST', '/organization/costs', { key: 'admin' })
    ).rejects.toMatchObject({ info: { kind: 'blocked' } })
    await expect(client.request('GET', '/models', { key: 'admin' })).rejects.toMatchObject({
      info: { kind: 'blocked' }
    })
  })

  it('the fake server asks for a key like the real one', async () => {
    const res = await fetch(`${fake.base}/models`)
    expect(res.status).toBe(401)
    const body = (await res.json()) as { error: { type: string } }
    expect(body.error.type).toBe('invalid_request_error')
  })
})
