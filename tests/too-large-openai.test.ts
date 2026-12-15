// An answer too large to keep, from OpenAI and custom endpoints (1.9.2, item
// 1's second commit): the same rule as Google's (tests/too-large.test.ts):
// counted at what was held for it, "may have been charged". Fake servers and
// fake fetchers only: no real API is ever called and nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { OpenAIClient } from '../src/main/providers/openai/client'
import { runImages } from '../src/main/providers/openai/images'
import { CompatClient } from '../src/main/providers/compat/client'
import { BodyTooLargeError, type Fetcher, type StreamFetcher } from '../src/main/net/http'
import { StreamTooLargeError } from '../src/main/net/sse'
import { ProviderError } from '../src/main/providers/types'
import { chatHarness, OPENAI_IMAGE, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!

/** A fetcher whose every answer is "too large", with this status. */
const tooLargeFetcher =
  (status: number | undefined): Fetcher =>
  async () => {
    const err = new BodyTooLargeError()
    err.status = status
    throw err
  }

describe('OpenAI: an answer too large to keep is counted at what was held for it (1.9.2)', () => {
  it('Direct (not streamed): failed, "may have been charged", one spend row at the hold', async () => {
    h = await chatHarness('too-large-openai-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.answerCap.value = 512
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a red apple', {
        mode: 'direct',
        imageModel: OPENAI_IMAGE,
        image: { ...h.draft('').image, partialImages: 0 }
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error?.title).toBe('Too large to keep')
    expect(a.error?.tooLarge).toBe(true)
    expect(a.error?.message).toMatch(/^OpenAI sent back more than the app’s 400 MB limit/)
    expect(a.charged).toBe('maybe')
    const [job] = h.jobs.forMessage(a.id).filter((j) => j.op === 'image')
    expect(job.hold).toBeGreaterThan(0)
    expect(job.maybeCharged).toBeFalsy()
    const rows = h.spend
      .rowsIn({ start: 0, end: Number.POSITIVE_INFINITY })
      .filter((r) => r.jobId === job.id)
    expect(rows.map((r) => r.usd)).toEqual([job.hold])
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('streamed images over the limit: too large to keep (it said "Can’t reach OpenAI")', async () => {
    const body = new ReadableStream<Uint8Array>({
      start: (c) => c.error(new StreamTooLargeError())
    })
    const streamFetcher: StreamFetcher = async () => ({
      ok: true,
      status: 200,
      header: () => null,
      body
    })
    const client = new OpenAIClient({
      base: 'https://api.openai.com/v1',
      fetcher: tooLargeFetcher(200),
      streamFetcher,
      getKey: async () => 'sk-test-0123456789abcdef'
    })
    let err: unknown
    try {
      await runImages(
        client,
        {
          model: 'gpt-image-2.6-flare',
          prompt: 'a red apple',
          options: { count: 1, partialImages: 2, format: 'png', extras: {} },
          inputs: []
        },
        { signal: new AbortController().signal, onJob: async () => undefined }
      )
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(ProviderError)
    expect((err as ProviderError).info.tooLarge).toBe(true)
    expect((err as ProviderError).charged).toBe('maybe')
  })

  it('an error answer (500) or a GET is "Answer too large", as before', async () => {
    for (const [status, method] of [
      [500, 'POST'],
      [200, 'GET']
    ] as const) {
      const client = new OpenAIClient({
        base: 'https://api.openai.com/v1',
        fetcher: tooLargeFetcher(status),
        getKey: async () => 'sk-test-0123456789abcdef'
      })
      let err: unknown
      try {
        await client.request(method, method === 'GET' ? '/models' : '/images/generations', {
          ...(method === 'POST' ? { body: {} } : {})
        })
      } catch (e) {
        err = e
      }
      expect((err as { info: { title: string } }).info.title).toBe('Answer too large')
      expect((err as { info: { tooLarge?: true } }).info.tooLarge).toBeUndefined()
    }
  })
})

describe('a custom endpoint: an answer too large to keep (1.9.2)', () => {
  const client = (status: number) =>
    new CompatClient({
      base: 'https://example.com/v1',
      name: () => 'My endpoint',
      fetcher: tooLargeFetcher(status),
      getKey: async () => 'key-0123456789abcdef',
      keyOptional: false
    })
  const failure = async (c: CompatClient, method: 'GET' | 'POST'): Promise<unknown> => {
    try {
      await c.request(method, method === 'GET' ? '/models' : '/images/generations', {
        ...(method === 'POST' ? { body: {} } : {}),
        maxBytes: 64 * 1024 * 1024
      })
    } catch (err) {
      return err
    }
    return undefined
  }

  it('a POST answered 200: too large to keep, named after the endpoint (may have been charged)', async () => {
    const err = (await failure(client(200), 'POST')) as ProviderError
    expect(err).toBeInstanceOf(ProviderError)
    expect(err.info.tooLarge).toBe(true)
    expect(err.info.message).toMatch(/^My endpoint sent back more than the app’s 64 MB limit/)
    expect(err.charged).toBe('maybe')
  })

  it('an error answer (500) or a GET is "Answer too large", as before', async () => {
    for (const [status, method] of [
      [500, 'POST'],
      [200, 'GET']
    ] as const) {
      const err = (await failure(client(status), method)) as ProviderError
      expect(err.info.title).toBe('Answer too large')
      expect(err.info.tooLarge).toBeUndefined()
    }
  })
})
