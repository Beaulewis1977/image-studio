// A custom endpoint that sends tool calls without ids (1.9.2, item 3's second
// commit): the app makes its own, unique in the reply. Before, every step's
// first call was `call_0`, so a later step's call was taken for one that had
// already run ("Already done earlier in this reply") and never made. Fake
// servers only: no real API is ever called and nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type { Message } from '../src/shared/chat'
import { DEFAULT_PROVIDER_SPENDING } from '../src/shared/types'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { guardFetch } from '../src/main/core/net-guard'
import { CompatClient } from '../src/main/providers/compat/client'
import { CompatProvider } from '../src/main/providers/compat/provider'
import { EndpointStore } from '../src/main/services/endpoints'
import { fixtureEndpoint, FIXTURE_ENDPOINT_ID } from '../src/main/fixtures/endpoint'
import { startFakeCompat, type FakeCompat } from '../tools/fake-compat/server'
import { chatHarness, GEMINI_IMAGE, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
let fc: FakeCompat | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
  await fc?.close()
  fc = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!

describe('tool calls that come without ids (1.9.2)', () => {
  it('a second step’s call is run, not taken for the first one', async () => {
    h = await chatHarness('compat-call-ids', {
      spending: {
        askAboveUsd: 100,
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
    const guarded = guardFetch(fetch, () => h!.policy)
    h.policy.userBases = () => store.bases()
    h.registry.add(
      new CompatProvider({
        endpoint: () => store.get(FIXTURE_ENDPOINT_ID)!,
        client: new CompatClient({
          base: store.get(FIXTURE_ENDPOINT_ID)!.base,
          name: () => store.get(FIXTURE_ENDPOINT_ID)!.name,
          fetcher: createFetcher(guarded),
          streamFetcher: createStreamFetcher(guarded),
          // The `noids` scenario: tool calls come without ids.
          getKey: async () => 'fake-compat-noids-0123456789',
          keyOptional: true
        }),
        keySaved: () => true,
        live: () => store.live(FIXTURE_ENDPOINT_ID),
        grants: h.grants
      })
    )
    const custom = { provider: FIXTURE_ENDPOINT_ID, model: 'fake-chat-mini' }
    const s = h.chat.createSession()
    // "again": the fake model asks for a second picture in its next step.
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple, then again', {
        chatModel: custom,
        imageModel: GEMINI_IMAGE
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const made = (a.items ?? []).filter((i) => i.type === 'image' && i.status === 'done')
    expect(made).toHaveLength(2)
    expect(h.gemini.bodies.filter((b) => b.model === GEMINI_IMAGE.model)).toHaveLength(2)
    // Each call went back with its own id, and every call has its result.
    const messages = fc.calls.filter((c) => c.path === '/v1/chat/completions').at(-1)!.body!
      .messages as { role: string; tool_calls?: { id: string }[]; tool_call_id?: string }[]
    const calls = messages.flatMap((m) => m.tool_calls ?? []).map((c) => c.id)
    expect(calls).toHaveLength(2)
    expect(new Set(calls).size).toBe(2)
    const answered = new Set(messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id))
    expect(calls.filter((id) => !answered.has(id))).toEqual([])
  })
})
