// Release 1.8.3 keeps the image save path exactly as it was: a single-image
// reply from OpenAI, Google (a model other than Nano Banana 3) or a custom
// endpoint is saved, priced and, when its save fails, marked failed the same
// way as before (no other fallback). These tests pass on main too: they
// describe main's behaviour. Fake servers only: no real API is ever called
// and nothing is charged.

import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import { DEFAULT_PROVIDER_SPENDING } from '../src/shared/types'
import { guardFetch } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { CompatClient } from '../src/main/providers/compat/client'
import { CompatProvider } from '../src/main/providers/compat/provider'
import { EndpointStore } from '../src/main/services/endpoints'
import { fixtureEndpoint, FIXTURE_ENDPOINT_ID } from '../src/main/fixtures/endpoint'
import { startFakeCompat, type FakeCompat } from '../tools/fake-compat/server'
import { chatHarness, OPENAI_CHAT, OPENAI_IMAGE, type ChatHarness } from './chat-harness'

const GEMINI_21 = { provider: 'google', model: 'gemini-nano-banana-2.1' }
const CUSTOM = { provider: FIXTURE_ENDPOINT_ID, model: 'fake-image-1' }

let h: ChatHarness | undefined
let fc: FakeCompat | undefined
afterEach(async () => {
  await h?.close()
  await fc?.close()
  h = undefined
  fc = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')

/** The chat harness, with the fixture custom endpoint on the fake compatible server for that case. */
async function harness(name: string, which: 'openai' | 'google' | 'custom'): Promise<void> {
  h = await chatHarness(
    name,
    which === 'custom'
      ? {
          spending: {
            providers: {
              [FIXTURE_ENDPOINT_ID]: {
                ...DEFAULT_PROVIDER_SPENDING,
                credit: {
                  ...DEFAULT_PROVIDER_SPENDING.credit,
                  enabled: true,
                  monthlyUsd: 1_000_000
                }
              }
            }
          }
        }
      : {}
  )
  if (which !== 'custom') return
  fc = await startFakeCompat()
  const store = new EndpointStore(join(h.dataDir, 'endpoints.json'), [h.dataDir], true)
  await store.load()
  await store.seedFixture(fixtureEndpoint(fc.base))
  const guarded = guardFetch(fetch, () => h!.policy)
  h.policy.userBases = () => store.bases()
  const e = store.get(FIXTURE_ENDPOINT_ID)!
  h.registry.add(
    new CompatProvider({
      endpoint: () => store.get(FIXTURE_ENDPOINT_ID)!,
      client: new CompatClient({
        base: e.base,
        name: () => store.get(FIXTURE_ENDPOINT_ID)!.name,
        fetcher: createFetcher(guarded),
        streamFetcher: createStreamFetcher(guarded),
        getKey: async () => 'fake-compat-ok-0123456789',
        keyOptional: true
      }),
      keySaved: () => true,
      live: () => store.live(FIXTURE_ENDPOINT_ID),
      grants: h.grants
    })
  )
}

const MODELS = {
  openai: OPENAI_IMAGE,
  google: GEMINI_21,
  custom: CUSTOM
} as const

describe('a single image in Direct mode is saved as before (OpenAI, Google, custom endpoint)', () => {
  for (const which of ['openai', 'google', 'custom'] as const) {
    it(`${which}: one save, the whole cost on the image, nothing left held`, async () => {
      await harness(`save-same-${which}`, which)
      const save = vi.spyOn(h!.images, 'save')
      const s = h!.chat.createSession()
      await h!.chat.send(
        s.id,
        h!.draft('a red kite', { mode: 'direct', imageModel: MODELS[which] })
      )
      const a = reply(await h!.idle(s.id))
      expect(a.status).toBe('done')
      expect(images(a).map((i) => [i.key, i.status])).toEqual([['direct#0', 'done']])
      expect(save).toHaveBeenCalledTimes(1)
      const asset = h!.db.assets.get(images(a)[0].assetId!)!
      expect(asset.pending).toBeFalsy()
      expect(h!.spend.today().spent).toBeGreaterThan(0)
      expect(asset.costUsd).toBeCloseTo(h!.spend.today().spent, 12)
      expect(h!.spend.today().reserved).toBeCloseTo(0, 9)
    })

    it(`${which}: a save that fails is marked failed (no other fallback), its cost still counted`, async () => {
      await harness(`save-fails-${which}`, which)
      vi.spyOn(h!.images, 'save').mockRejectedValue(new Error('disk busy'))
      const s = h!.chat.createSession()
      await h!.chat.send(
        s.id,
        h!.draft('a red kite', { mode: 'direct', imageModel: MODELS[which] })
      )
      const a = reply(await h!.idle(s.id))
      expect(images(a).map((i) => [i.key, i.status])).toEqual([['direct#0', 'failed']])
      expect(images(a)[0].assetId).toBeUndefined()
      expect(images(a)[0].error?.message).toMatch(/disk busy/)
      expect(h!.db.assets.list().filter((x) => x.messageId === a.id)).toHaveLength(0)
      expect(h!.db.assets.list().filter((x) => x.pending)).toHaveLength(0)
      // It was paid for: what the provider reported is counted.
      expect(h!.spend.today().spent).toBeGreaterThan(0)
      expect(h!.spend.today().reserved).toBeCloseTo(0, 9)
    })
  }
})

describe('an image from OpenAI’s built-in tool in Chat mode is saved as before', () => {
  it('a save that fails is marked failed (no other fallback)', async () => {
    await harness('save-fails-native', 'openai')
    vi.spyOn(h!.images, 'save').mockRejectedValue(new Error('disk busy'))
    const s = h!.chat.createSession()
    await h!.chat.send(
      s.id,
      h!.draft('Create an image of a red kite', {
        chatModel: OPENAI_CHAT,
        imageModel: OPENAI_IMAGE
      })
    )
    const a = reply(await h!.idle(s.id))
    const got = images(a)
    expect(got.length).toBeGreaterThan(0)
    expect(got.every((i) => i.status === 'failed' && !i.assetId)).toBe(true)
    expect(h!.db.assets.list().filter((x) => x.pending)).toHaveLength(0)
  })
})
