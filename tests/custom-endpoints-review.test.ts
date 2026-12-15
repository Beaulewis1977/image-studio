// Review of PR #32 (Phase 10a, on 7c8f2cd): each rule's test, against the
// fake compatible server only (no real API, nothing charged).
//   1 the allow-list: a host only once saved and while it exists; a link only while it exists
//   2 keys bound to their endpoint's base
//   3 masks: at most the last 4 characters; under 12 characters, none
//   4 every saved key taken out of provider error text
//   5 money: no usage settles at what was held; a blank price gets no tools and asks each time
//   6 $0 never asks "billed to your card"
//   8 a base at the origin root works

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import { DEFAULT_PROVIDER_SPENDING } from '../src/shared/types'
import type { Endpoint } from '../src/shared/endpoints'
import {
  checkEndpointBase,
  DownloadGrants,
  guardFetch,
  policyAllows
} from '../src/main/core/net-guard'
import { redactSecrets, registerSecret } from '../src/main/core/secret-text'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { CompatClient } from '../src/main/providers/compat/client'
import { CompatProvider } from '../src/main/providers/compat/provider'
import { runImage } from '../src/main/providers/compat/images'
import { ProviderError } from '../src/main/providers/types'
import { CHARGED_STOPPED } from '../src/main/chat/service'
import { OpenAIError } from '../src/main/providers/openai/client'
import { bindEndpointKeys, EndpointStore } from '../src/main/services/endpoints'
import { maskKey, SecretsService, shownMask } from '../src/main/services/secrets'
import { fixtureEndpoint, FIXTURE_ENDPOINT_ID } from '../src/main/fixtures/endpoint'
import { startFakeCompat, type FakeCompat } from '../tools/fake-compat/server'
import { chatHarness, OPENAI_CHAT, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp, testKeyBox } from './helpers'
import { called, harnessChanged, until } from './until'

const CHAT = { provider: FIXTURE_ENDPOINT_ID, model: 'fake-chat-mini' }
const IMAGE = { provider: FIXTURE_ENDPOINT_ID, model: 'fake-image-1' }

let h: ChatHarness | undefined
let fc: FakeCompat | undefined
let dir: string | undefined
afterEach(async () => {
  await h?.close()
  await fc?.close()
  await removeTemp(dir)
  h = undefined
  fc = undefined
  dir = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const chatCalls = () => fc!.calls.filter((c) => c.path === '/v1/chat/completions')

/** The chat harness with the fixture endpoint (a credit on it unless `credit: false`). */
async function withEndpoint(
  name: string,
  o: {
    key?: string
    credit?: boolean
    spending?: Partial<ChatHarness['settings']['spending']>
    edit?: (e: Endpoint) => Partial<Endpoint>
  } = {}
): Promise<{ store: EndpointStore; provider: CompatProvider }> {
  h = await chatHarness(name, {
    spending: {
      ...(o.spending ?? {}),
      providers:
        o.credit === false
          ? {}
          : {
              [FIXTURE_ENDPOINT_ID]: {
                ...DEFAULT_PROVIDER_SPENDING,
                credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, monthlyUsd: 1e6 }
              }
            }
    }
  })
  fc = await startFakeCompat()
  const store = new EndpointStore(join(h.dataDir, 'endpoints.json'), [h.dataDir], true)
  await store.load()
  await store.seedFixture(fixtureEndpoint(fc.base))
  if (o.edit) await store.update(FIXTURE_ENDPOINT_ID, o.edit(store.get(FIXTURE_ENDPOINT_ID)!))
  const guarded = guardFetch(fetch, () => h!.policy)
  h.policy.userBases = () => store.bases()
  const e = store.get(FIXTURE_ENDPOINT_ID)!
  const provider = new CompatProvider({
    endpoint: () => store.get(FIXTURE_ENDPOINT_ID)!,
    client: new CompatClient({
      base: e.base,
      name: () => 'Local test server',
      fetcher: createFetcher(guarded),
      streamFetcher: createStreamFetcher(guarded),
      getKey: async () => o.key ?? 'fake-compat-ok-0123456789',
      keyOptional: true
    }),
    keySaved: () => true,
    live: () => store.live(FIXTURE_ENDPOINT_ID),
    grants: h.grants
  })
  h.registry.add(provider)
  return { store, provider }
}

const waitStatus = async (sid: string, id: string, status: string): Promise<void> =>
  until(
    '(await h!.messages(sid)).find((x) => x.id === id)?.status !== status → false',
    async () => {
      if ((await h!.messages(sid)).find((x) => x.id === id)?.status !== status)
        throw new Error('not yet')
    },
    harnessChanged(h!)
  )

describe('1: the allow-list', () => {
  it('an endpoint’s host is allowed only once its save has succeeded', async () => {
    dir = await makeTemp('r10-save-first')
    const store = new EndpointStore(join(dir, 'endpoints.json'), [dir], false)
    await store.load()
    const inner = (store as unknown as { store: { flush(): Promise<void> } }).store
    const real = inner.flush.bind(inner)
    let finish!: () => void
    const spy = vi
      .spyOn(inner, 'flush')
      .mockImplementationOnce(() => new Promise<void>((r) => (finish = () => void real().then(r))))
    const adding = store.add({ name: 'S', base: 'https://llm.example.com/v1' })
    await until(
      "expect(finish).toBeTypeOf('function')",
      () => expect(finish).toBeTypeOf('function'),
      called(inner, 'flush')
    )
    // Being written: not reachable yet.
    expect(store.bases()).toEqual([])
    finish()
    const e = await adding
    expect(store.bases()).toEqual(['https://llm.example.com/v1'])
    expect(store.live(e.id)).toBe(true)
    // A save that fails never allows the host.
    spy.mockImplementationOnce(() => Promise.reject(new Error('disk full')))
    await expect(store.add({ name: 'T', base: 'https://other.example.com/v1' })).rejects.toThrow(
      /disk full/
    )
    expect(store.bases()).toEqual(['https://llm.example.com/v1'])
  })

  it('a removed endpoint is blocked at once, even if its removal can’t be written', async () => {
    dir = await makeTemp('r10-remove-first')
    const store = new EndpointStore(join(dir, 'endpoints.json'), [dir], false)
    await store.load()
    const e = await store.add({ name: 'S', base: 'https://llm.example.com/v1' })
    const inner = (store as unknown as { store: { flush(): Promise<void> } }).store
    vi.spyOn(inner, 'flush').mockImplementationOnce(() => Promise.reject(new Error('locked')))
    await expect(store.remove(e.id)).rejects.toThrow(/locked/)
    expect(store.bases()).toEqual([])
    expect(store.live(e.id)).toBe(false)
  })

  it('an image link is fetched only while its endpoint exists', async () => {
    fc = await startFakeCompat()
    const base = checkEndpointBase(fc.base)
    const grants = new DownloadGrants(false)
    const guarded = guardFetch(fetch, () => ({ bases: [], userBases: () => [base], grants }))
    const c = new CompatClient({
      base,
      name: () => 'S',
      fetcher: createFetcher(guarded),
      getKey: async () => 'fake-compat-imglink-0123456789',
      keyOptional: true
    })
    // The answer came, but the endpoint was removed before its link is fetched.
    const err = await runImage(
      c,
      'custom-x',
      grants,
      {
        model: 'fake-image-1',
        prompt: 'a cat',
        options: { count: 1, partialImages: 0, extras: {} },
        inputs: []
      },
      { signal: new AbortController().signal, onJob: async () => undefined },
      () => false
    ).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ProviderError)
    expect(fc.calls.some((x) => x.path.startsWith('/files/'))).toBe(false)
    // And a grant whose source is gone is refused by the network guard too.
    const url = `${new URL(base).origin}/files/9.png`
    grants.grant(url, 60_000, new URL(base).origin, () => false)
    expect(grants.has(url)).toBe(false)
    await expect(guarded(url)).rejects.toThrow(/allow-list/)
  })
})

describe('2: keys are bound to their endpoint’s base', () => {
  it('a key is read only for the base it was saved for, and dropped for any other', async () => {
    dir = await makeTemp('r10-key-base')
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.add('custom-abc', 'Key 1', 'sk-custom-key-0123456789', 'https://a.example.com/v1')
    expect(await s.getFor('custom-abc', 'https://a.example.com/v1')).toBe(
      'sk-custom-key-0123456789'
    )
    expect(await s.getFor('custom-abc', 'https://b.example.com/v1')).toBeNull()
    // Restored or imported with another base: dropped, you enter it again.
    expect(await s.dropUnbound('custom-abc', 'https://b.example.com/v1')).toBe(1)
    expect(s.has('api', 'custom-abc')).toBe(false)
    // A removed endpoint (no base): every key goes.
    await s.add('custom-abc', 'Key 2', 'sk-custom-key-9876543210', 'https://b.example.com/v1')
    expect(await s.dropUnbound('custom-abc', 'https://b.example.com/v1')).toBe(0)
    expect(await s.dropUnbound('custom-abc', null)).toBe(1)
    expect(s.status().providers['custom-abc']?.keys).toEqual([])
  })
})

describe('3: key masks', () => {
  it('at most the last four characters; a key under 12 shows none', () => {
    expect(maskKey('sk-proj-abcdefghijklmnop1234')).toBe('••••1234')
    expect(maskKey('AIzaSyFAKE-personal-0000000001')).toBe('••••0001')
    expect(maskKey('lm-studio')).toBe('••••')
    expect(maskKey('12345678901')).toBe('••••')
    // Masks saved before: only their last four (OpenAI, Gemini keys are 20+), none for custom.
    expect(shownMask('openai', 'sk-proj-…a1B2')).toBe('••••a1B2')
    expect(shownMask('google', 'AIza…0001')).toBe('••••0001')
    expect(shownMask('custom-abc', 'lm-s…udio')).toBe('••••')
  })

  it('the status the window gets uses them', async () => {
    dir = await makeTemp('r10-masks')
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.add('custom-abc', 'Short', 'tiny-key', 'http://localhost:1234/v1')
    await s.add('google', 'G', 'AIzaSyFAKE-personal-0000000001')
    const st = s.status()
    expect(st.providers['custom-abc']?.keys[0].masked).toBe('••••')
    expect(st.providers.google?.keys[0].masked).toBe('••••0001')
  })
})

describe('4: saved keys never in provider error text', () => {
  it('every saved key is taken out (registered at startup, any provider)', async () => {
    dir = await makeTemp('r10-redact')
    const box = testKeyBox()
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], box)
    await s.load()
    await s.add('google', 'G', 'AIzaSyFAKE-never-shown-00000042')
    // A fresh start: nothing decrypted yet, but every saved key is known.
    const again = new SecretsService(join(dir, 'secrets.json'), [dir], box)
    await again.load()
    await again.registerAll()
    expect(redactSecrets('bad key AIzaSyFAKE-never-shown-00000042!')).toBe('bad key [redacted]!')
    const pe = new ProviderError({
      kind: 'invalid_key',
      title: 'AIzaSyFAKE-never-shown-00000042',
      message: 'Key AIzaSyFAKE-never-shown-00000042 refused'
    })
    expect(JSON.stringify(pe.info)).not.toContain('never-shown')
    expect(pe.message).not.toContain('never-shown')
    const oe = new OpenAIError({
      kind: 'invalid_key',
      title: 'x',
      message: 'Key AIzaSyFAKE-never-shown-00000042 refused',
      retryable: false
    })
    expect(oe.info.message).toBe('Key [redacted] refused')
  })

  it('an endpoint that echoes the key: the chat shows it redacted', async () => {
    const key = 'fake-compat-echo-0123456789'
    registerSecret(key)
    await withEndpoint('r10-echo', { key })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hi', { chatModel: CHAT, imageModel: IMAGE }))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error?.message).toMatch(/\[redacted\]/)
    expect(JSON.stringify(a)).not.toContain(key)
  })
})

describe('5: money', () => {
  it('no usage reported settles at exactly what was held', async () => {
    await withEndpoint('r10-held', {
      key: 'fake-compat-nousage-0123456789',
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hello', { chatModel: CHAT, imageModel: IMAGE }))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('done')
    const hold = h!.jobs.forMessage(a.id)[0].hold!
    expect(hold).toBeGreaterThan(0)
    expect(a.cost!.usd).toBeCloseTo(hold, 12)
    expect(a.cost!.lines.every((l) => l.estimated)).toBe(true)
    expect(JSON.stringify(a)).toMatch(/didn’t report what this reply used/)
  })

  it('a chat model with a blank price gets no tools, and every request asks', async () => {
    const { provider } = await withEndpoint('r10-blank-chat', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } },
      edit: (e) => ({ models: e.models.map((m) => ({ ...m, outputUsd: null })) })
    })
    expect(provider.models()[0].chat?.functionTools).toBe(false)
    const s = h!.chat.createSession()
    for (const text of ['Draw a kite', 'Draw a boat']) {
      const m = await h!.chat.send(s.id, h!.draft(text, { chatModel: CHAT, imageModel: IMAGE }))
      await waitStatus(s.id, m.id, 'waiting')
      expect((await h!.chat.waiting(s.id))[0].confirm).toMatchObject({ reason: 'unknown-price' })
      await h!.chat.confirm(s.id, m.id, null, true)
      await h!.idle(s.id)
    }
    // One OK, one request each: no tools were offered, so nothing more was sent.
    expect(chatCalls()).toHaveLength(2)
    expect(chatCalls().every((c) => c.body!.tools === undefined)).toBe(true)
  })

  it('each create_image call with a blank image price asks on its own, one image each', async () => {
    await withEndpoint('r10-blank-image', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } },
      edit: (e) => ({ models: e.models.map((m) => ({ ...m, imageUsd: null })) })
    })
    const s = h!.chat.createSession()
    const m = await h!.chat.send(
      s.id,
      h!.draft('Draw a sailboat', { chatModel: OPENAI_CHAT, imageModel: IMAGE })
    )
    // The message asks first (its estimate has the image's unknown price)…
    await waitStatus(s.id, m.id, 'waiting')
    await h!.chat.confirm(s.id, m.id, null, true)
    // …and the image request asks again on its own, before anything is sent.
    let call!: ReplyTool
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const a = (await h!.messages(s.id)).filter((x) => x.role === 'assistant').at(-1)
        const t = a ? tools(a)[0] : undefined
        if (t?.status !== 'waiting')
          throw new Error(`not yet: ${JSON.stringify(a?.items)} ${a?.status}`)
        call = t
      },
      { timeout: 10_000 }
    )
    expect(call.confirm).toMatchObject({ reason: 'unknown-price' })
    expect(fc!.calls.some((c) => c.path === '/v1/images/generations')).toBe(false)
    await h!.chat.confirm(s.id, reply(await h!.messages(s.id)).id, call.key, true)
    await h!.idle(s.id)
    const gens = fc!.calls.filter((c) => c.path === '/v1/images/generations')
    expect(gens).toHaveLength(1)
    expect(gens[0].body).toMatchObject({ n: 1 })
  })
})

describe('5b: an unknown-price tool call that may have been charged (1.9.2, round 1 P1 3)', () => {
  it('ends the reply after its step, as one with a price does', async () => {
    // The image comes back as something that isn't an image: it answered, so it may have been charged.
    await withEndpoint('r10-blank-image-maybe', {
      key: 'fake-compat-imgbad-0123456789',
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } },
      edit: (e) => ({ models: e.models.map((m) => ({ ...m, imageUsd: null })) })
    })
    const s = h!.chat.createSession()
    // "retry": the fake chat model asks again after a failed result.
    const m = await h!.chat.send(
      s.id,
      h!.draft('Draw a sailboat, retry', { chatModel: OPENAI_CHAT, imageModel: IMAGE })
    )
    await waitStatus(s.id, m.id, 'waiting')
    await h!.chat.confirm(s.id, m.id, null, true)
    let call!: ReplyTool
    await until(
      'the image call waits for its OK',
      async () => {
        const a = (await h!.messages(s.id)).filter((x) => x.role === 'assistant').at(-1)
        const t = a ? tools(a)[0] : undefined
        if (t?.status !== 'waiting') throw new Error('not yet')
        call = t
      },
      harnessChanged(h!)
    )
    await h!.chat.confirm(s.id, reply(await h!.messages(s.id)).id, call.key, true)
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices).toContain(CHARGED_STOPPED)
    expect(tools(a)[0]).toMatchObject({ status: 'failed', charged: 'maybe' })
    // The chat model got no further (paid) step.
    expect(
      h!.fake.calls.filter((c) => c.method === 'POST' && c.path === '/v1/responses')
    ).toHaveLength(1)
    expect(fc!.calls.filter((c) => c.path === '/v1/images/generations')).toHaveLength(1)
  })
})

describe('6: billed to your card', () => {
  it('$0 prices never ask; a paid endpoint with no credit still does', async () => {
    await withEndpoint('r10-free', {
      credit: false,
      spending: { askAboveUsd: 100 },
      edit: (e) => ({
        models: e.models.map((m) => ({ ...m, inputUsd: 0, outputUsd: 0, imageUsd: 0 }))
      })
    })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hi', { chatModel: CHAT, imageModel: IMAGE }))
    expect(reply(await h!.idle(s.id)).status).toBe('done')
    await h!.close()
    await fc!.close()
    h = undefined
    await withEndpoint('r10-paid', { credit: false, spending: { askAboveUsd: 100 } })
    const s2 = h!.chat.createSession()
    const m = await h!.chat.send(s2.id, h!.draft('Hi', { chatModel: CHAT, imageModel: IMAGE }))
    await waitStatus(s2.id, m.id, 'waiting')
    expect((await h!.chat.waiting(s2.id))[0].confirm).toMatchObject({ reason: 'billed-to-card' })
  })
})

describe('8: a base at the origin root', () => {
  it('works: the requests under it are allowed and built', () => {
    const base = checkEndpointBase('https://llm.example.com/')
    expect(base).toBe('https://llm.example.com')
    const policy = { bases: [], userBases: () => [base] }
    expect(policyAllows('https://llm.example.com/chat/completions', policy, 'POST')).toBe(true)
    expect(policyAllows('https://llm.example.com.evil.com/chat/completions', policy)).toBe(false)
    const c = new CompatClient({
      base,
      name: () => 'S',
      fetcher: createFetcher(),
      getKey: async () => null,
      keyOptional: true
    })
    expect(c.url('/chat/completions')).toBe('https://llm.example.com/chat/completions')
  })
})

// ─── Review round 2 (on 52f3b12) ────────────────────────────────────────

describe('round 2: saves and keys', () => {
  it('overlapping saves: a save that fails never leaves its endpoint allowed', async () => {
    dir = await makeTemp('r10b-overlap')
    const store = new EndpointStore(join(dir, 'endpoints.json'), [dir], false)
    await store.load()
    const inner = (store as unknown as { store: { flush(): Promise<void> } }).store
    let fail!: () => void
    vi.spyOn(inner, 'flush').mockImplementationOnce(
      () => new Promise<void>((_, reject) => (fail = () => reject(new Error('disk full'))))
    )
    const a = store.add({ name: 'A', base: 'https://a.example.com/v1' })
    const b = store.add({ name: 'B', base: 'https://b.example.com/v1' })
    await until(
      "expect(fail).toBeTypeOf('function')",
      () => expect(fail).toBeTypeOf('function'),
      called(inner, 'flush')
    )
    fail()
    await expect(a).rejects.toThrow(/disk full/)
    await b
    expect(store.bases()).toEqual(['https://b.example.com/v1'])
    const again = new EndpointStore(join(dir, 'endpoints.json'), [dir], false)
    await again.load()
    expect(again.list().map((e) => e.name)).toEqual(['B'])
  })

  it('a removed key stays out of error text for the rest of the run', async () => {
    dir = await makeTemp('r10b-removed-key')
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    const key = 'sk-custom-removed-key-000099'
    await s.add('custom-abc', 'K', key, 'https://a.example.com/v1')
    const id = s.status().providers['custom-abc']!.keys[0].id
    await s.delete('custom-abc', id)
    // A request that used it answers after it was removed.
    const late = new ProviderError({ kind: 'invalid_key', title: 'x', message: `Bad key ${key}` })
    expect(late.info.message).toBe('Bad key [redacted]')
  })

  it('keys of an endpoint that isn’t there (an older backup restored) are dropped', async () => {
    dir = await makeTemp('r10b-stranded')
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    const store = new EndpointStore(join(dir, 'endpoints.json'), [dir], false)
    await store.load()
    const e = await store.add({ name: 'Kept', base: 'https://kept.example.com/v1' })
    await s.add(e.id, 'K', 'sk-kept-key-0000000001', e.base)
    await s.add('custom-gone0001', 'G', 'sk-gone-key-0000000001', 'https://gone.example.com/v1')
    await bindEndpointKeys(store, s)
    expect(s.has('api', 'custom-gone0001')).toBe(false)
    expect(s.has('api', e.id)).toBe(true)
  })
})

describe('round 2: money', () => {
  it('partial usage (input only) settles at exactly what was held', async () => {
    await withEndpoint('r10b-half', {
      key: 'fake-compat-halfusage-0123456789',
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hello', { chatModel: CHAT, imageModel: IMAGE }))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('done')
    const hold = h!.jobs.forMessage(a.id)[0].hold!
    expect(a.cost!.usd).toBeCloseTo(hold, 12)
    expect(JSON.stringify(a)).toMatch(/what was held for it is counted/)
  })

  it('the notice says what’s counted, not "the most" (with the cap off)', async () => {
    await withEndpoint('r10b-notice', { key: 'fake-compat-nousage-0123456789' })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hello', { chatModel: CHAT, imageModel: IMAGE }))
    const text = JSON.stringify(reply(await h!.idle(s.id)))
    expect(text).toMatch(/what was held for it is counted/)
    expect(text).not.toMatch(/the most it could cost/)
  })

  it('one send makes one custom image: a second image call is refused, nothing sent', async () => {
    await withEndpoint('r10b-two', { key: 'fake-compat-twoimages-0123456789' })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Draw two kites', { chatModel: CHAT, imageModel: IMAGE }))
    const a = reply(await h!.idle(s.id))
    const cards = tools(a)
    expect(cards.map((t) => t.status)).toEqual(['done', 'refused'])
    expect(cards[1].note).toMatch(/One image per send/)
    expect(fc!.calls.filter((c) => c.path === '/v1/images/generations')).toHaveLength(1)
  })

  it('under the cap, a model with short replies is held (and sent) for its own longest reply', async () => {
    await withEndpoint('r10b-short', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } },
      edit: (e) => ({ models: e.models.map((m) => ({ ...m, maxOutput: 100 })) })
    })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hello', { chatModel: CHAT, imageModel: IMAGE }))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('done')
    expect(h!.jobs.forMessage(a.id)[0].holdParts?.tokens).toBe(100)
    expect(chatCalls()[0].body).toMatchObject({ max_tokens: 100 })
  })
})
