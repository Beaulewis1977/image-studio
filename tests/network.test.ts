// The network allow-list (CLAUDE.md hard rule 3) and the OpenAI client,
// against the local fake server only (rule 4: tests never call the real API).

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  checkApiBase,
  externalAllowed,
  guardFetch,
  NetworkBlockedError,
  GEMINI_BASE,
  OPENAI_BASE,
  outboundAllowed,
  rendererRequestAllowed
} from '../src/main/core/net-guard'
import { noSpellcheck, NO_DICTIONARIES_URL } from '../src/main/core/spellcheck'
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
    expect(() => checkApiBase(OPENAI_BASE, true)).toThrow(/fake servers/)
    expect(() => checkApiBase(GEMINI_BASE, true)).toThrow(/fake servers/)
    expect(() => checkApiBase('http://192.168.1.5:5000/v1', true)).toThrow()
  })
  it('the Gemini API base is exactly generativelanguage.googleapis.com/v1beta (Phase 9a)', () => {
    expect(GEMINI_BASE).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(checkApiBase(`${GEMINI_BASE}/`, false, GEMINI_BASE)).toBe(GEMINI_BASE)
    // Not v1 (the legacy generateContent API), not another Google host.
    expect(() =>
      checkApiBase('https://generativelanguage.googleapis.com/v1', false, GEMINI_BASE)
    ).toThrow(NetworkBlockedError)
    expect(() =>
      checkApiBase(
        'https://aiplatform.googleapis.com/v1beta',
        false,
        'https://aiplatform.googleapis.com/v1beta'
      )
    ).toThrow(NetworkBlockedError)
    expect(() => checkApiBase(GEMINI_BASE, false)).toThrow(NetworkBlockedError)
    expect(
      outboundAllowed(`${GEMINI_BASE}/interactions`, GEMINI_BASE) &&
        outboundAllowed(`${GEMINI_BASE}/models?pageSize=1000`, GEMINI_BASE)
    ).toBe(true)
    expect(
      outboundAllowed('https://generativelanguage.googleapis.com/upload/v1beta/files', GEMINI_BASE)
    ).toBe(false)
    expect(
      outboundAllowed('https://generativelanguage.googleapis.com/v1/models', GEMINI_BASE)
    ).toBe(false)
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
    const dir = 'C:/app/out/renderer'
    expect(rendererRequestAllowed('file:///C:/app/out/renderer/index.html', undefined, dir)).toBe(
      true
    )
    expect(
      rendererRequestAllowed('file:///c:/APP/out/renderer/assets/index-1.js', undefined, dir)
    ).toBe(true)
    expect(rendererRequestAllowed('https://fonts.googleapis.com/x', undefined, dir)).toBe(false)
    expect(
      rendererRequestAllowed('http://localhost:5173/src/main.tsx', 'http://localhost:5173', dir)
    ).toBe(true)
    expect(rendererRequestAllowed('http://localhost:5174/', 'http://localhost:5173', dir)).toBe(
      false
    )
  })
  it('the window reads no other file on this PC (Phase 8, S4)', () => {
    const dir = 'C:/app/out/renderer'
    for (const url of [
      'file:///C:/Users/me/secrets.txt',
      'file:///C:/app/out/renderer-evil/x.js',
      'file:///C:/app/out/renderer/../main/index.js',
      'file:///C:/app/out/renderer/%2e%2e/main/index.js',
      'file:///C:/app/out/renderer',
      'file://server/share/out/renderer/index.html',
      'file:not-a-url'
    ])
      expect(rendererRequestAllowed(url, undefined, dir), url).toBe(false)
  })
  it('the built page allows no WebSocket; only the dev server adds its live reload', () => {
    const root = join(import.meta.dirname, '..')
    const html = readFileSync(join(root, 'src/renderer/index.html'), 'utf8')
    expect(html).toMatch(/connect-src 'self';/)
    expect(html).not.toMatch(/ws:/)
    const config = readFileSync(join(root, 'electron.vite.config.ts'), 'utf8')
    expect(config).toMatch(/apply: 'serve'/)
  })
  it('spellcheck is off and its dictionaries have nowhere to come from', () => {
    const calls: string[] = []
    noSpellcheck({
      setSpellCheckerEnabled: (on: boolean) => void calls.push(`enabled:${on}`),
      setSpellCheckerDictionaryDownloadURL: (u: string) => void calls.push(`url:${u}`)
    })
    expect(calls).toEqual(['enabled:false', `url:${NO_DICTIONARIES_URL}`])
    expect(new URL(NO_DICTIONARIES_URL).hostname).toBe('127.0.0.1')
    const root = join(import.meta.dirname, '..')
    for (const f of [
      'src/main/index.ts',
      'src/main/gallery/thumb-worker.ts',
      'src/main/media/svg-render.ts'
    ])
      expect(readFileSync(join(root, f), 'utf8'), f).toMatch(/noSpellcheck\(ses\)/)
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
    expect(() => client.url('/uploads' as never)).toThrow(NetworkBlockedError)
    expect(() => client.url('/files/file-abc' as never)).toThrow(NetworkBlockedError)
    expect(() => client.url('/files/file-abc/content/x' as never)).toThrow(NetworkBlockedError)
    expect(() => client.url('/batches/batch_1/../x' as never)).toThrow(NetworkBlockedError)
    expect(() => client.url('/batches/abc' as never)).toThrow(NetworkBlockedError)
    // Phase 15: the Files and Batch API, on the same base.
    expect(client.url('/files')).toBe(`${client.base}/files`)
    expect(client.url('/batches/batch_abc123/cancel')).toBe(
      `${client.base}/batches/batch_abc123/cancel`
    )
    expect(client.url('/files/file-abc123/content')).toBe(
      `${client.base}/files/file-abc123/content`
    )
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
