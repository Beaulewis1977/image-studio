// Custom OpenAI-compatible endpoints (Phase 10a): the store, the provider
// against the fake compatible server, and mixing it with OpenAI through the
// real chat service. Fake servers only: no real API is ever called and
// nothing is charged.

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { costOf } from '../src/shared/pricing'
import { DEFAULT_PROVIDER_SPENDING } from '../src/shared/types'
import { elsewhereNote, newEndpointModel, type Endpoint } from '../src/shared/endpoints'
import { checkEndpointBase, DownloadGrants, guardFetch } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { CompatClient } from '../src/main/providers/compat/client'
import { CompatProvider } from '../src/main/providers/compat/provider'
import { IMAGE_NOT_SENT, toMessages } from '../src/main/providers/compat/chat'
import { runImage } from '../src/main/providers/compat/images'
import { compatError } from '../src/main/providers/compat/errors'
import { ProviderError, type ContextImage, type ImageRequest } from '../src/main/providers/types'
import { EndpointStore, parseEndpoints } from '../src/main/services/endpoints'
import { fixtureEndpoint, FIXTURE_ENDPOINT_ID } from '../src/main/fixtures/endpoint'
import { RPC } from '../src/main/phone/rpc'
import { startFakeCompat, type FakeCompat } from '../tools/fake-compat/server'
import { ENDPOINT_REMOVED } from '../src/main/chat/service'
import { chatHarness, OPENAI_CHAT, OPENAI_IMAGE, type ChatHarness } from './chat-harness'
import { photo } from './edit-fixtures'
import { makeTemp, removeTemp } from './helpers'
import { harnessChanged, until } from './until'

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
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')

/**
 * The chat harness with the fixture endpoint on the fake compatible server
 * (a credit on it, so its requests aren't "billed to card", which asks first).
 */
async function withEndpoint(
  name: string,
  o: {
    key?: string | null
    spending?: Partial<ChatHarness['settings']['spending']>
    edit?: (e: Endpoint) => Partial<Endpoint>
  } = {}
): Promise<{ store: EndpointStore; provider: CompatProvider; key: { value: string | null } }> {
  h = await chatHarness(name, {
    spending: {
      ...(o.spending ?? {}),
      providers: {
        [FIXTURE_ENDPOINT_ID]: {
          ...DEFAULT_PROVIDER_SPENDING,
          credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, monthlyUsd: 1_000_000 }
        }
      }
    }
  })
  fc = await startFakeCompat()
  const store = new EndpointStore(join(h.dataDir, 'endpoints.json'), [h.dataDir], true)
  await store.load()
  await store.seedFixture(fixtureEndpoint(fc.base))
  if (o.edit) await store.update(FIXTURE_ENDPOINT_ID, o.edit(store.get(FIXTURE_ENDPOINT_ID)!))
  const key = { value: o.key === undefined ? 'fake-compat-ok-0123456789' : o.key }
  const guarded = guardFetch(fetch, () => h!.policy)
  h.policy.userBases = () => store.bases()
  const e = store.get(FIXTURE_ENDPOINT_ID)!
  const provider = new CompatProvider({
    endpoint: () => store.get(FIXTURE_ENDPOINT_ID)!,
    client: new CompatClient({
      base: e.base,
      name: () => store.get(FIXTURE_ENDPOINT_ID)!.name,
      fetcher: createFetcher(guarded),
      streamFetcher: createStreamFetcher(guarded),
      getKey: async () => key.value,
      keyOptional: true
    }),
    keySaved: () => !!key.value,
    live: () => store.live(FIXTURE_ENDPOINT_ID),
    grants: h.grants
  })
  h.registry.add(provider)
  return { store, provider, key }
}

const chatCalls = (): { body: Record<string, unknown> | null; authorization: string | null }[] =>
  fc!.calls.filter((c) => c.path === '/v1/chat/completions')

describe('the endpoints store', () => {
  it('adds an endpoint at a checked address, never a built-in provider’s or a duplicate', async () => {
    dir = await makeTemp('endpoints-store')
    const store = new EndpointStore(join(dir, 'endpoints.json'), [dir], false)
    await store.load()
    const e = await store.add({ name: '  My   server ', base: 'https://llm.example.com/v1/' })
    expect(e).toMatchObject({
      name: 'My server',
      base: 'https://llm.example.com/v1',
      models: [],
      removed: false,
      streamUsage: true,
      maxTokensField: 'max_tokens'
    })
    expect(e.id).toMatch(/^custom-[0-9a-f]{8}$/)
    await expect(store.add({ name: 'Again', base: 'https://llm.example.com/v1' })).rejects.toThrow(
      /already/
    )
    await expect(store.add({ name: 'O', base: 'https://api.openai.com/v1' })).rejects.toThrow(
      /built-in/
    )
    await expect(store.add({ name: 'L', base: 'http://10.0.0.2/v1' })).rejects.toThrow(/https/)
    // Saved to disk, and read back the same.
    const again = new EndpointStore(join(dir, 'endpoints.json'), [dir], false)
    await again.load()
    expect(again.list()).toEqual([e])
  })

  it('a price change dates the price table; a removed endpoint is kept (hidden) and its host goes', async () => {
    dir = await makeTemp('endpoints-prices')
    const store = new EndpointStore(join(dir, 'endpoints.json'), [dir], false)
    await store.load()
    const e = await store.add({ name: 'S', base: 'https://llm.example.com/v1' })
    const m = { ...newEndpointModel('m1'), inputUsd: 0.1, outputUsd: 0.2 }
    const next = await store.update(e.id, { models: [m] })
    expect(next.pricesSaved).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    await expect(store.update(e.id, { models: [m, m] })).rejects.toThrow(/twice/)
    await expect(store.update(e.id, { base: 'https://other.example.com' })).rejects.toThrow()
    expect(store.bases()).toEqual(['https://llm.example.com/v1'])
    await store.remove(e.id)
    expect(store.list()).toEqual([])
    expect(store.bases()).toEqual([])
    expect(store.get(e.id)).toMatchObject({ removed: true, name: 'S' })
  })

  it('a hand-edited file can’t add a host the app doesn’t allow', () => {
    const ok = {
      ...fixtureEndpoint('https://llm.example.com/v1'),
      createdAt: 1,
      removed: false,
      pricesSaved: null
    }
    const parsed = parseEndpoints({
      endpoints: [ok, { ...ok, id: 'custom-two', base: 'http://192.168.1.9/v1' }, { junk: true }]
    })
    expect(parsed.endpoints.map((e) => e.id)).toEqual([FIXTURE_ENDPOINT_ID])
    // In fixtures mode and tests: loopback only.
    expect(parseEndpoints({ endpoints: [ok] }, true).endpoints).toEqual([])
  })

  it('the phone can’t reach any endpoint IPC', () => {
    const channels = Object.values(RPC).map((m) => m.channel)
    expect(channels.some((c) => c.startsWith('endpoints:'))).toBe(false)
    expect(channels.some((c) => c.startsWith('keys:'))).toBe(false)
  })
})

describe('the provider', () => {
  it('describes itself from the endpoint: custom, its host, third-party, your models and prices', async () => {
    const { provider, store, key } = await withEndpoint('compat-info')
    expect(provider.info).toMatchObject({
      id: FIXTURE_ENDPOINT_ID,
      label: 'Local test server',
      kind: 'custom',
      hosts: [{ source: 'user' }],
      thirdParty: { vendor: 'Local test server (added by you)' },
      stopEndsCharges: false
    })
    expect(provider.models().map((m) => m.ref.model)).toEqual(['fake-chat-mini', 'fake-image-1'])
    expect(provider.models()[1].image).toMatchObject({ maxCount: 1, edit: false, style: 'sync' })
    expect(provider.prices().entries).toEqual([
      { model: 'fake-chat-mini', unit: 'input_token', usd: 0.1, per: 1_000_000 },
      { model: 'fake-chat-mini', unit: 'output_token', usd: 0.4, per: 1_000_000 },
      { model: 'fake-image-1', unit: 'image', usd: 0.002, per: 1 }
    ])
    // A server on this PC needs no key.
    key.value = null
    expect(provider.hasKey()).toBe(true)
    await store.remove(FIXTURE_ENDPOINT_ID)
    expect(provider.hasKey()).toBe(false)
    expect(provider.models()).toEqual([])
    expect(h!.registry.catalog().providers.find((p) => p.id === FIXTURE_ENDPOINT_ID)).toMatchObject(
      { hasKey: false, label: 'Local test server' }
    )
  })

  it('reads its models list (free) with the key only in the Authorization header', async () => {
    const { provider } = await withEndpoint('compat-list')
    expect(await provider.listRemote()).toEqual([
      'fake-chat-mini',
      'fake-chat-vision',
      'fake-image-1'
    ])
    const call = fc!.calls.find((c) => c.path === '/v1/models')!
    expect(call.authorization).toBe('Bearer fake-compat-ok-0123456789')
  })

  it('a removed endpoint’s host is blocked at once', async () => {
    const { provider, store } = await withEndpoint('compat-blocked')
    await store.remove(FIXTURE_ENDPOINT_ID)
    await expect(provider.listRemote()).rejects.toMatchObject({ info: { kind: 'blocked' } })
    expect(fc!.calls).toHaveLength(0)
  })
})

describe('chat', () => {
  it('a streamed reply, priced from its reported usage at your prices', async () => {
    await withEndpoint('compat-chat')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hello there', { chatModel: CHAT, imageModel: IMAGE }))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.text).toBe('Fake heard: Hello there')
    const [call] = chatCalls()
    expect(call.authorization).toBe('Bearer fake-compat-ok-0123456789')
    expect(call.body).toMatchObject({
      model: 'fake-chat-mini',
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 4_096
    })
    expect((call.body!.messages as { role: string }[])[0].role).toBe('system')
    expect(a.cost?.lines.every((l) => !l.estimated && l.usd !== null)).toBe(true)
    expect(a.cost?.usd).toBeGreaterThan(0)
  })

  it('usage in the stream can be turned off for a server that refuses stream_options', async () => {
    const { key } = await withEndpoint('compat-strict', {
      edit: () => ({ streamUsage: false, maxTokensField: 'max_completion_tokens' })
    })
    key.value = 'fake-compat-strict-0123456789'
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hi', { chatModel: CHAT, imageModel: IMAGE }))
    expect(reply(await h!.idle(s.id)).status).toBe('done')
    const [call] = chatCalls()
    expect(call.body!.stream_options).toBeUndefined()
    expect(call.body).toMatchObject({ max_completion_tokens: 4_096 })
    expect(call.body!.max_tokens).toBeUndefined()
  })

  it('an error inside the 200 stream ends the reply, maybe charged', async () => {
    const { key } = await withEndpoint('compat-midstream')
    key.value = 'fake-compat-midstream-0123456789'
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hello there', { chatModel: CHAT, imageModel: IMAGE }))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.charged).toBe('maybe')
  })

  it('maps the endpoint’s errors: key, credit, rate limit (with Retry-After), refusals', () => {
    expect(compatError('S', 401, { error: { message: 'bad key' } })).toMatchObject({
      kind: 'invalid_key'
    })
    expect(compatError('S', 402, { error: 'Insufficient credits' })).toMatchObject({
      kind: 'credit_exhausted',
      message: 'Insufficient credits'
    })
    expect(compatError('S', 429, {}, '3')).toMatchObject({ kind: 'rate_limit', retryAfterMs: 3000 })
    expect(
      compatError('S', 400, { error: { message: 'x', code: 'content_filter' } })
    ).toMatchObject({ kind: 'moderation' })
    expect(compatError('S', 400, { msg: 'Atlas-style' })).toMatchObject({
      kind: 'bad_request',
      message: 'Atlas-style'
    })
    expect(compatError('S', 503, null)).toMatchObject({ kind: 'server', retryable: true })
  })

  it('a refused key isn’t charged, and the key never shows in what the app reports', async () => {
    const { key } = await withEndpoint('compat-401')
    key.value = 'fake-compat-invalid-0123456789'
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hi', { chatModel: CHAT, imageModel: IMAGE }))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.charged).toBe('no')
    expect(JSON.stringify(a)).not.toContain('fake-compat-invalid-0123456789')
  })

  it('a model that doesn’t see images gets their text lines; one that does gets data URIs', async () => {
    const pic: ContextImage = {
      assetId: 'a',
      handle: 'img_1',
      mime: 'image/png',
      load: async () => new Uint8Array([1, 2, 3])
    }
    const items = [{ key: 'u', role: 'user' as const, text: 'Look', images: [pic] }]
    const blind = await toMessages('', items, false, false)
    expect(blind.messages[0]).toEqual({ role: 'user', content: 'Look\n[Image img_1]' })
    const seeing = await toMessages('', items, true, false)
    expect(JSON.stringify(seeing.messages)).toContain('data:image/png;base64,AQID')
    expect(seeing.images).toBe(1)
  })
})

describe('mix and match', () => {
  it('a custom chat model makes an image with GPT-Image through the app’s tool', async () => {
    await withEndpoint('compat-mix-a')
    const s = h!.chat.createSession()
    await h!.chat.send(
      s.id,
      h!.draft('Draw a lighthouse', { chatModel: CHAT, imageModel: OPENAI_IMAGE })
    )
    const a = reply(await h!.idle(s.id))
    expect(tools(a)[0]).toMatchObject({ name: 'create_image', status: 'done', model: OPENAI_IMAGE })
    expect(images(a)[0].status).toBe('done')
    // The call (in fragments), then the answer with the tool's result.
    const calls = chatCalls()
    expect(calls).toHaveLength(2)
    const tools0 = calls[0].body!.tools as { function: Record<string, unknown> }[]
    expect(tools0.map((t) => t.function.name)).toContain('create_image')
    expect(tools0.every((t) => t.function.strict === undefined)).toBe(true)
    const second = calls[1].body!.messages as { role: string }[]
    expect(second.some((m) => m.role === 'tool')).toBe(true)
    const by = h!.db.sessions.get(s.id)?.costByProvider ?? {}
    expect(by[FIXTURE_ENDPOINT_ID]).toBeGreaterThan(0)
    expect(by.openai).toBeGreaterThan(0)
  })

  it('an OpenAI chat makes an image with a custom image model: one image, at your price', async () => {
    await withEndpoint('compat-mix-b')
    const s = h!.chat.createSession()
    await h!.chat.send(
      s.id,
      h!.draft('Draw a sailboat', { chatModel: OPENAI_CHAT, imageModel: IMAGE })
    )
    const a = reply(await h!.idle(s.id))
    expect(tools(a)[0]).toMatchObject({ name: 'create_image', status: 'done', model: IMAGE })
    const im = images(a)[0]
    expect(im.status).toBe('done')
    expect(h!.db.assets.get(im.assetId!)?.imageRef).toEqual(IMAGE)
    const body = fc!.calls.find((c) => c.path === '/v1/images/generations')!.body!
    expect(body).toMatchObject({ model: 'fake-image-1', n: 1, response_format: 'b64_json' })
    const by = h!.db.sessions.get(s.id)?.costByProvider ?? {}
    expect(by[FIXTURE_ENDPOINT_ID]).toBeCloseTo(0.002, 6)
  })

  it('Direct mode: one image per send', async () => {
    await withEndpoint('compat-direct')
    const s = h!.chat.createSession()
    await h!.chat.send(
      s.id,
      h!.draft('A red kite', {
        mode: 'direct',
        imageModel: IMAGE,
        image: {
          size: '1536x1024',
          quality: '',
          background: 'auto',
          count: 3,
          format: 'png',
          partialImages: 0,
          extras: {}
        }
      })
    )
    const a = reply(await h!.idle(s.id))
    expect(images(a)).toHaveLength(1)
    const gens = fc!.calls.filter((c) => c.path === '/v1/images/generations')
    expect(gens).toHaveLength(1)
    expect(gens[0].body).toMatchObject({ n: 1, size: '1536x1024', prompt: 'A red kite' })
  })
})

describe('prices and the gate', () => {
  it('a model with no price entered is a hard stop under the daily cap', async () => {
    await withEndpoint('compat-unknown', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } },
      edit: (e) => ({ models: e.models.map((m) => ({ ...m, inputUsd: null, outputUsd: null })) })
    })
    const s = h!.chat.createSession()
    const m = await h!.chat.send(s.id, h!.draft('Hi', { chatModel: CHAT, imageModel: IMAGE }))
    await until(
      "(await h!.messages(s.id)).find((x) => x.id === m.id)?.status !== 'waiting' → false",
      async () => {
        if ((await h!.messages(s.id)).find((x) => x.id === m.id)?.status !== 'waiting')
          throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    const w = (await h!.chat.waiting(s.id))[0]
    expect(w.confirm).toMatchObject({ reason: 'daily-cap', blocked: true })
    expect(chatCalls()).toHaveLength(0)
  })

  it('estimates count your prices; a missing one is unknown, never $0', async () => {
    const { provider, store } = await withEndpoint('compat-estimate')
    const tables = h!.registry.prices()
    const est = costOf(provider.estimate.chat('fake-chat-mini', 4_000, 1), tables, true)
    expect(est.unknown).toBe(false)
    expect(est.usd).toBeGreaterThan(0)
    await store.update(FIXTURE_ENDPOINT_ID, {
      models: store.get(FIXTURE_ENDPOINT_ID)!.models.map((m) => ({ ...m, outputUsd: null }))
    })
    const again = costOf(
      provider.estimate.chat('fake-chat-mini', 4_000, 1),
      h!.registry.prices(),
      true
    )
    expect(again.unknown).toBe(true)
  })
})

describe('image links', () => {
  const req = (): ImageRequest => ({
    model: 'fake-image-1',
    prompt: 'a cat',
    options: { count: 1, partialImages: 0, extras: {} },
    inputs: []
  })
  const ctx = { signal: new AbortController().signal, onJob: async () => undefined }

  async function client(scenario: string): Promise<{ c: CompatClient; grants: DownloadGrants }> {
    fc = await startFakeCompat()
    const base = checkEndpointBase(fc.base)
    // Outside fixtures mode: loopback is allowed only for the endpoint's own origin.
    const grants = new DownloadGrants(false)
    const guarded = guardFetch(fetch, () => ({ bases: [], userBases: () => [base], grants }))
    return {
      grants,
      c: new CompatClient({
        base,
        name: () => 'S',
        fetcher: createFetcher(guarded),
        getKey: async () => `fake-compat-${scenario}-0123456789`,
        keyOptional: true
      })
    }
  }

  it('a link on the endpoint’s own host is downloaded once, without the key', async () => {
    const { c, grants } = await client('imglink')
    const out = await runImage(c, 'custom-x', grants, req(), ctx)
    expect(out.results[0]).toMatchObject({ kind: 'bytes', image: { mime: 'image/png' } })
    const dl = fc!.calls.filter((x) => x.path.startsWith('/files/'))
    expect(dl).toHaveLength(1)
    expect(dl[0].authorization).toBeNull()
    // The grant is gone after.
    expect(grants.has(`${new URL(c.base).origin}${dl[0].path}`)).toBe(false)
  })

  it('a link on another host is refused (no new download hosts), maybe charged', async () => {
    const { c, grants } = await client('imgother')
    const err = await runImage(c, 'custom-x', grants, req(), ctx).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ProviderError)
    expect((err as ProviderError).charged).toBe('maybe')
    expect((err as ProviderError).info.message).toMatch(/another host \(cdn\.example\.com\)/)
  })

  it('bytes that aren’t an image are refused', async () => {
    const { c, grants } = await client('imgbad')
    await expect(runImage(c, 'custom-x', grants, req(), ctx)).rejects.toThrow(/isn’t a PNG/)
  })
})

describe('polish from the real-data check (2026-12-01)', () => {
  const generalDraft = (text: string, patch: Partial<Parameters<ChatHarness['draft']>[1]> = {}) =>
    h!.draft(text, { mode: 'general', chatModel: CHAT, imageModel: IMAGE, ...patch })

  it('a removed endpoint keeps its models’ labels for old messages; sending to it says it was removed', async () => {
    const { store } = await withEndpoint('compat-removed-send')
    await store.remove(FIXTURE_ENDPOINT_ID)
    const p = h!.registry.catalog().providers.find((x) => x.id === FIXTURE_ENDPOINT_ID)
    expect(p).toMatchObject({
      hasKey: false,
      removed: { labels: { 'fake-chat-mini': 'Fake Chat Mini', 'fake-image-1': 'Fake Image 1' } }
    })
    // An endpoint you have isn't marked.
    expect(h!.registry.catalog().providers.find((x) => x.id === 'openai')?.removed).toBeUndefined()
    const s = h!.chat.createSession()
    await expect(h!.chat.send(s.id, generalDraft('Hi'))).rejects.toThrow(ENDPOINT_REMOVED)
    expect(chatCalls()).toHaveLength(0)
  })

  it('a removed endpoint’s model is unavailable with no models list: Regenerate says so, and runs with the one you pick (1.9.0, round 2: P2 #5)', async () => {
    const { unusableWhy, unusableNote } = await import('../src/shared/model-choice')
    const { store } = await withEndpoint('compat-removed-regen')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('A red fox', { mode: 'direct', imageModel: IMAGE }))
    const made = images(reply(await h!.idle(s.id)))[0]
    expect(made.status).toBe('done')
    const imageCalls = () => fc!.calls.filter((c) => c.path === '/v1/images/generations')
    expect(imageCalls()).toHaveLength(1)
    // A model you took out of an endpoint you still have: its list is yours, so it's gone.
    const cat = h!.registry.catalog()
    expect(unusableWhy(cat, { provider: FIXTURE_ENDPOINT_ID, model: 'not-set-up' }, 'image')).toBe(
      'gone'
    )
    // A provider this app doesn't have at all: gone.
    expect(unusableWhy(cat, { provider: 'no-such-endpoint', model: 'x' }, 'image')).toBe('gone')
    await store.remove(FIXTURE_ENDPOINT_ID)
    // Removed: gone (it has no models list, and no key), named by its saved label.
    expect(unusableNote(h!.registry.catalog(), IMAGE, 'image')).toBe(
      'Fake Image 1 isn’t available: messages with it won’t send until you pick another model.'
    )
    const base = h!.chat.defaults(s.id)
    const action = { kind: 'regenerate' as const, sourceId: made.assetId! }
    expect((await h!.chat.estimateAction(s.id, base, action)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true,
      message: 'Fake Image 1 is hidden or not available: pick another model.'
    })
    await expect(h!.chat.runAction(s.id, base, action)).rejects.toThrow()
    expect(imageCalls()).toHaveLength(1)
    // The one you pick in its dialog is the one used.
    expect(
      (await h!.chat.estimateAction(s.id, base, action, { imageModel: OPENAI_IMAGE })).confirm
        ?.reason
    ).not.toBe('model-unavailable')
    await h!.chat.runAction(s.id, base, action, { imageModel: OPENAI_IMAGE })
    await h!.idle(s.id)
    expect(
      h!.fake.responses.bodies
        .filter((b) => b.path === '/v1/images/edits' || b.path === '/v1/images/generations')
        .map((b) => (b.body as { model: string }).model)
    ).toEqual([OPENAI_IMAGE.model])
    expect(imageCalls()).toHaveLength(1)
  })

  it('Retry of a reply that cost $0 doesn’t ask whether it may charge again; a paid one still does', async () => {
    const free = (e: Endpoint): Partial<Endpoint> => ({
      models: e.models.map((m) => (m.kind === 'chat' ? { ...m, inputUsd: 0, outputUsd: 0 } : m))
    })
    const { key, store } = await withEndpoint('compat-retry-free', { edit: free })
    key.value = 'fake-compat-midstream-0123456789'
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, generalDraft('Hello there'))
    const a = reply(await h!.idle(s.id))
    expect(a).toMatchObject({ status: 'failed', charged: 'maybe' })
    key.value = 'fake-compat-ok-0123456789'
    await h!.chat.retry(s.id, a.id)
    const ms = await h!.idle(s.id)
    expect(ms.find((m) => m.id === a.id)?.confirm).toBeUndefined()
    expect(reply(ms)).toMatchObject({ status: 'done', text: 'Fake heard: Hello there' })
    expect(chatCalls()).toHaveLength(2)

    // With prices, the same Retry asks first and sends nothing until you say so.
    await store.update(FIXTURE_ENDPOINT_ID, {
      models: store
        .get(FIXTURE_ENDPOINT_ID)!
        .models.map((m) => (m.kind === 'chat' ? { ...m, inputUsd: 0.1, outputUsd: 0.4 } : m))
    })
    key.value = 'fake-compat-midstream-0123456789'
    const s2 = h!.chat.createSession()
    await h!.chat.send(s2.id, generalDraft('Hello again'))
    const b = reply(await h!.idle(s2.id))
    expect(b).toMatchObject({ status: 'failed', charged: 'maybe' })
    key.value = 'fake-compat-ok-0123456789'
    await h!.chat.retry(s2.id, b.id)
    expect(reply(await h!.messages(s2.id)).confirm).toMatchObject({ reason: 'may-charge-again' })
    expect(chatCalls()).toHaveLength(3)
  })

  it('an image a model can’t read isn’t sent, and the reply says so; a model that sees images gets no note', async () => {
    const blind = (e: Endpoint): Partial<Endpoint> => ({
      models: e.models.map((m) => (m.kind === 'chat' ? { ...m, vision: false } : m))
    })
    const { store } = await withEndpoint('compat-blind', { edit: blind })
    const pic = (await h!.uploads.add(photo(64, 64), 'dot.png')).asset
    const withPic = { attachments: [{ assetId: pic.id, role: 'reference' as const }] }
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, generalDraft('What is this?', withPic))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices).toContain(IMAGE_NOT_SENT)
    expect(JSON.stringify(chatCalls()[0].body)).not.toContain('image_url')
    // A later message without an image: no note.
    await h!.chat.send(s.id, generalDraft('Thanks'))
    expect(reply(await h!.idle(s.id)).notices ?? []).not.toContain(IMAGE_NOT_SENT)

    await store.update(FIXTURE_ENDPOINT_ID, {
      models: store
        .get(FIXTURE_ENDPOINT_ID)!
        .models.map((m) => (m.kind === 'chat' ? { ...m, vision: true } : m))
    })
    const s2 = h!.chat.createSession()
    await h!.chat.send(s2.id, generalDraft('What is this?', withPic))
    const b = reply(await h!.idle(s2.id))
    expect(b.notices ?? []).not.toContain(IMAGE_NOT_SENT)
    expect(JSON.stringify(chatCalls().at(-1)!.body)).toContain('image_url')
  })

  it('Ollama’s :cloud models are labelled as running on ollama.com', () => {
    expect(elsewhereNote('glm-5.2:cloud')).toBe('Runs on ollama.com, not this PC')
    expect(elsewhereNote('gemma3:4b')).toBeNull()
    expect(elsewhereNote('cloud-model')).toBeNull()
  })
})
