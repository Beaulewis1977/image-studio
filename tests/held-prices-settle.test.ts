// Rule 2 of 1.9.1 end to end, with the fake servers only: a request settles at
// the prices it was held with, not at the prices in Settings when it finishes.
// Each test changes a price after the request is held and written down (at its
// key read, or while the provider has it), then checks what it settled at
// (its journal entry's settlement, written before anything is counted).

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import { DEFAULT_PROVIDER_SPENDING } from '../src/shared/types'
import { NEW_MODEL_DEFAULTS } from '../src/shared/new-models'
import { costOf, familyOf, type PriceTables } from '../src/shared/pricing'
import type { JobRecord } from '../src/main/chat/jobs'
import { messagesPath } from '../src/main/chat/session-log'
import { CompatClient } from '../src/main/providers/compat/client'
import { CompatProvider } from '../src/main/providers/compat/provider'
import { EndpointStore } from '../src/main/services/endpoints'
import { fixtureEndpoint, FIXTURE_ENDPOINT_ID } from '../src/main/fixtures/endpoint'
import { guardFetch } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { startFakeCompat, type FakeCompat } from '../tools/fake-compat/server'
import {
  chatHarness,
  FAKECO_IMAGE,
  FAKECO_LITE,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  keyGate,
  OPENAI_CHAT,
  OPENAI_IMAGE,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, pushed, until, untilJob } from './until'

let h: ChatHarness | undefined
let fc: FakeCompat | undefined
afterEach(async () => {
  h?.gemini.release()
  h?.gemini.releaseVideo()
  await h?.close()
  h = undefined
  await fc?.close()
  fc = undefined
})

const CAP_OFF = { spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } } }
const FLARE = { provider: 'openai', model: 'gpt-image-2.6-flare' }
const STAND_IN = 'gpt-image-2.5-sunburst'
const NOVA = { provider: 'openai', model: 'gpt-7-nova' }
const NO_PARTIALS = {
  size: '1024x1024',
  quality: 'medium',
  count: 1,
  format: 'png',
  background: 'auto',
  partialImages: 0,
  extras: { moderation: 'auto' }
}

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const jobsOf = (a: Message, op: JobRecord['op']): JobRecord[] =>
  h!.jobs.forMessage(a.id).filter((j) => j.op === op)

/** Your own price for every unit of a model, `times` today's (yours count only when higher). */
function raise(provider: string, model: string, times = 10): void {
  const own = (h!.registry.prices()[provider]?.entries ?? []).filter(
    (e) => familyOf(e.model) === familyOf(model) && e.usd !== undefined
  )
  expect(own.length).toBeGreaterThan(0)
  const p = h!.settings.spending.providers[provider] ?? DEFAULT_PROVIDER_SPENDING
  h!.settings.spending.providers[provider] = {
    ...p,
    priceOverrides: [
      ...(p.priceOverrides ?? []),
      ...own.map((e) => ({ model: e.model, unit: e.unit, usd: e.usd! * times })),
      ...own
        .filter((e) => e.longContext)
        .map((e) => ({ model: e.model, unit: e.unit, long: true, usd: e.longContext!.usd * times }))
    ]
  }
}

const waitFor = (what: string, ok: () => Promise<boolean> | boolean): Promise<unknown> =>
  until(what, ok, harnessChanged(h!))

/** It settled at the prices it was held with (`held`), and today's would differ. */
function settledAsHeld(job: JobRecord | undefined, held: PriceTables): void {
  const c = h!.jobs.get(job!.id)!.settle!.cost
  expect(c.usd).toBeGreaterThan(0)
  expect(c.usd).toBeCloseTo(costOf(c.lines, held).usd, 12)
  expect(costOf(c.lines, h!.registry.prices()).usd).toBeGreaterThan(c.usd * 2)
}

/** The fake custom endpoint, its key read held by `gate` (as the app sets one up). */
async function addEndpoint(): Promise<{ store: EndpointStore; gate: ReturnType<typeof keyGate> }> {
  fc = await startFakeCompat()
  const store = new EndpointStore(join(h!.dataDir, 'endpoints.json'), [h!.dataDir], true)
  await store.load()
  await store.seedFixture(fixtureEndpoint(fc.base))
  h!.settings.spending.providers[FIXTURE_ENDPOINT_ID] = {
    ...DEFAULT_PROVIDER_SPENDING,
    credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, monthlyUsd: 1_000_000 }
  }
  const guarded = guardFetch(fetch, () => h!.policy)
  h!.policy.userBases = () => store.bases()
  const gate = keyGate()
  h!.registry.add(
    new CompatProvider({
      endpoint: () => store.get(FIXTURE_ENDPOINT_ID)!,
      client: new CompatClient({
        base: store.get(FIXTURE_ENDPOINT_ID)!.base,
        name: () => store.get(FIXTURE_ENDPOINT_ID)!.name,
        fetcher: createFetcher(guarded),
        streamFetcher: createStreamFetcher(guarded),
        getKey: async () => {
          await gate.wait()
          return 'fake-compat-ok-0123456789'
        },
        keyOptional: true
      }),
      keySaved: () => true,
      live: () => store.live(FIXTURE_ENDPOINT_ID),
      grants: h!.grants
    })
  )
  return { store, gate }
}

/** A custom endpoint model's prices changed (as in Settings). */
async function setEndpointPrice(
  store: EndpointStore,
  model: string,
  p: { imageUsd?: number; inputUsd?: number; outputUsd?: number }
): Promise<void> {
  const e = store.get(FIXTURE_ENDPOINT_ID)!
  await store.update(FIXTURE_ENDPOINT_ID, {
    models: e.models.map((m) => (m.id === model ? { ...m, ...p } : m))
  })
}

/** The card a reply waits on (a tool's, or its Next step's), and the reply. */
async function waitingCard(sid: string, name?: string): Promise<{ a: Message; t: ReplyTool }> {
  let found: { a: Message; t: ReplyTool } | undefined
  await waitFor('a card to wait for your OK', async () => {
    const a = reply(await h!.messages(sid))
    const t = (a?.items ?? []).find(
      (x): x is ReplyTool =>
        x.type === 'tool' && x.status === 'waiting' && (!name || x.name === name)
    )
    if (t) found = { a, t }
    return !!t
  })
  return found!
}

/** OK a message the gate stopped for your OK. */
async function okMessage(sid: string, userId: string): Promise<void> {
  await waitFor(
    'the message to wait for your OK',
    async () => (await h!.messages(sid)).find((m) => m.id === userId)?.status === 'waiting'
  )
  await h!.chat.confirm(sid, userId, null, true)
}

describe('a request settles at the prices it was held with (1.9.1)', () => {
  it('an OpenAI chat step', async () => {
    h = await chatHarness('hp-chat', CAP_OFF)
    const s = h.chat.createSession()
    const held = h.holdKey('openai')
    await h.chat.send(s.id, h.draft('Say hello', { mode: 'general' }))
    await held.reached
    const before = h.registry.prices()
    raise('openai', OPENAI_CHAT.model)
    held.release()
    const a = reply(await h.idle(s.id))
    const [job] = jobsOf(a, 'chat')
    expect(job.prices?.models).toContain('openai:gpt-6.2-sol')
    settledAsHeld(job, before)
    // The reply's cost and the spending record agree with it.
    expect(a.cost?.usd).toBeCloseTo(h.jobs.get(job.id)!.settle!.cost.usd, 12)
    expect(h.spend.today().spent).toBeCloseTo(a.cost!.usd, 12)
  })

  it('an OpenAI Direct image', async () => {
    h = await chatHarness('hp-direct', CAP_OFF)
    const s = h.chat.createSession()
    const held = h.holdKey('openai')
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', image: NO_PARTIALS }))
    await held.reached
    const before = h.registry.prices()
    raise('openai', OPENAI_IMAGE.model)
    held.release()
    const a = reply(await h.idle(s.id))
    settledAsHeld(jobsOf(a, 'image')[0], before)
    expect(h.spend.today().spent).toBeCloseTo(a.cost!.usd, 12)
  })

  it('create_image on Gemini, its price raised while Google has the request', async () => {
    h = await chatHarness('hp-tool', CAP_OFF)
    const s = h.chat.createSession()
    h.gemini.hold()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', {
        chatModel: OPENAI_CHAT,
        imageModel: GEMINI_IMAGE
      })
    )
    // The fake records the call as it arrives (it reads the body once released).
    await until(
      'Google has the image request',
      () => h!.gemini.calls.some((c) => c.method === 'POST' && c.path === '/v1beta/interactions'),
      pushed(h.gemini.calls)
    )
    const before = h.registry.prices()
    raise('google', GEMINI_IMAGE.model)
    h.gemini.release()
    const a = reply(await h.idle(s.id))
    settledAsHeld(jobsOf(a, 'image')[0], before)
  })

  it('a Direct video (Gemini Omni)', async () => {
    h = await chatHarness('hp-video', CAP_OFF)
    const s = h.chat.createSession()
    const held = h.holdKey('google')
    const user = await h.chat.send(
      s.id,
      h.draft('a paper boat', {
        mode: 'direct',
        directVideo: true,
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
      })
    )
    await waitFor(
      'the clip to wait for your OK',
      async () => (await h!.messages(s.id)).find((m) => m.id === user.id)?.status === 'waiting'
    )
    await h.chat.confirm(s.id, user.id, null, true)
    await held.reached
    const before = h.registry.prices()
    raise('google', GEMINI_VIDEO.model)
    held.release()
    await waitFor(
      'the clip to settle',
      async () => !!h!.jobs.all().find((j) => j.op === 'video' && j.settle)
    )
    settledAsHeld(
      h.jobs.all().find((j) => j.op === 'video'),
      before
    )
  })

  it('a custom endpoint’s chat, its prices changed in Settings meanwhile', async () => {
    h = await chatHarness('hp-custom', CAP_OFF)
    const { store, gate } = await addEndpoint()
    const s = h.chat.createSession()
    const held = gate.hold()
    await h.chat.send(
      s.id,
      h.draft('Say hello', {
        mode: 'general',
        chatModel: { provider: FIXTURE_ENDPOINT_ID, model: 'fake-chat-mini' }
      })
    )
    await held.reached
    const before = h.registry.prices()
    const e = store.get(FIXTURE_ENDPOINT_ID)!
    await store.update(FIXTURE_ENDPOINT_ID, {
      models: e.models.map((m) =>
        m.id === 'fake-chat-mini' ? { ...m, inputUsd: 10, outputUsd: 40 } : m
      )
    })
    held.release()
    const a = reply(await h.idle(s.id))
    settledAsHeld(jobsOf(a, 'chat')[0], before)
  })

  it('a new model with no price when it was held stays unpriced after you price it', async () => {
    h = await chatHarness('hp-unpriced', CAP_OFF)
    const s = h.chat.createSession()
    const held = h.holdKey('openai')
    const user = await h.chat.send(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    await waitFor(
      'the unpriced request to wait for your OK',
      async () => (await h!.messages(s.id)).find((m) => m.id === user.id)?.status === 'waiting'
    )
    await h.chat.confirm(s.id, user.id, null, true)
    await held.reached
    h.settings.models.added['openai:gpt-7-nova'] = {
      ...NEW_MODEL_DEFAULTS,
      inputUsd: 8,
      outputUsd: 40
    }
    held.release()
    const a = reply(await h.idle(s.id))
    const job = h.jobs.get(jobsOf(a, 'chat')[0].id)!
    expect(job.prices?.models).toContain('openai:gpt-7-nova')
    expect(job.settle?.cost.unknown).toBe(true)
    expect(a.cost?.unknown).toBe(true)
    expect(h.spend.today().spent).toBe(0)
    // Priced now, it would have counted.
    expect(costOf(job.settle!.cost.lines, h.registry.prices()).unknown).toBe(false)
  })

  it('the image tool’s remembered 2.6 → 2.5 stand-in', async () => {
    h = await chatHarness('hp-stand-in', CAP_OFF)
    h.fallback.record(OPENAI_IMAGE.model, 'rejected')
    const s = h.chat.createSession()
    const held = h.holdKey('openai')
    await h.chat.send(s.id, h.draft('Draw a kite'))
    await held.reached
    const before = h.registry.prices()
    raise('openai', STAND_IN)
    held.release()
    const a = reply(await h.idle(s.id))
    const [job] = jobsOf(a, 'chat')
    expect(job.prices?.models).toContain(`openai:${STAND_IN}`)
    const lines = h.jobs.get(job.id)!.settle!.cost.lines
    expect(lines.some((l) => l.model.model === STAND_IN)).toBe(true)
    settledAsHeld(job, before)
  })

  it('a stand-in the image tool may switch to within the request is recorded, remembered or not', async () => {
    h = await chatHarness('hp-stand-in-probe', CAP_OFF)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a kite'))
    const a = reply(await h.idle(s.id))
    expect(jobsOf(a, 'chat')[0].prices?.models).toEqual(
      expect.arrayContaining(['openai:gpt-image-2.6-sunburst', `openai:${STAND_IN}`])
    )
  })

  it('an SVG’s author (its own chat model)', async () => {
    h = await chatHarness('hp-svg', CAP_OFF)
    const s = h.chat.createSession()
    const held = h.holdKey('openai')
    await h.chat.send(
      s.id,
      h.draft('a bakery logo', {
        mode: 'direct',
        imageModel: FLARE,
        image: {
          size: '1024x1024',
          quality: 'medium',
          count: 1,
          format: 'svg',
          background: 'auto',
          partialImages: 0,
          extras: { moderation: 'auto', svgModel: OPENAI_CHAT.model }
        }
      })
    )
    await held.reached
    const before = h.registry.prices()
    raise('openai', OPENAI_CHAT.model)
    held.release()
    const a = reply(await h.idle(s.id))
    const [job] = jobsOf(a, 'image')
    expect(job.prices?.models).toContain('openai:gpt-6.2-sol')
    const lines = h.jobs.get(job.id)!.settle!.cost.lines
    expect(lines.some((l) => l.model.model === OPENAI_CHAT.model)).toBe(true)
    settledAsHeld(job, before)
  })
})

describe('after a restart', () => {
  const FAST = { stopIdWaitMs: 2_000, closeWaitMs: 2_000, cancelRetryMs: [0, 10, 10] }

  /** A resumable OpenAI reply sent, its id on its way; Sol's prices raised; the app quits. */
  async function sendAndQuit(name: string, before?: (jobsPath: string) => Promise<void>) {
    h = await chatHarness(name, CAP_OFF, { timing: FAST })
    h.key.value = 'sk-fake-slow_id-chattestchat2'
    const s = h.chat.createSession()
    const user = await h.chat.send(
      s.id,
      h.draft('hello there, tell me about kites please', { mode: 'general' })
    )
    await waitFor('the request to reach OpenAI', () =>
      h!.fake.calls.some((c) => c.method === 'POST' && c.path === '/v1/responses')
    )
    const held = h.registry.prices()
    raise('openai', OPENAI_CHAT.model)
    const jobsPath = h.jobs.path
    await h.restart({ kill: true, ...(before ? { before: () => before(jobsPath) } : {}) })
    await h.chat.recover()
    await waitFor(
      'the reply to finish',
      async () => (await h!.messages(s.id)).find((m) => m.replyTo === user.id)?.status === 'done'
    )
    const a = (await h.idle(s.id)).find((m) => m.replyTo === user.id)!
    return { a, held, job: jobsOf(a, 'chat')[0] }
  }

  it('a resumable OpenAI reply picked up after a restart settles at its held prices', async () => {
    const { a, held, job } = await sendAndQuit('hp-restart')
    expect(job.prices).toBeDefined()
    settledAsHeld(job, held)
    expect(a.cost?.usd).toBeCloseTo(h!.jobs.get(job.id)!.settle!.cost.usd, 12)
  })

  it('a job recorded before 1.9.1 (no prices) settles at today’s, as before', async () => {
    const { a, job } = await sendAndQuit('hp-restart-old', async (jobsPath) => {
      const rows = (await readFile(jobsPath, 'utf8')).split('\n').filter(Boolean)
      await writeFile(
        jobsPath,
        rows
          .map((r) => {
            const row = JSON.parse(r) as { t: string; j?: Partial<JobRecord> }
            if (row.j) delete row.j.prices
            return JSON.stringify(row)
          })
          .join('\n') + '\n'
      )
    })
    expect(job.prices).toBeUndefined()
    const c = h!.jobs.get(job.id)!.settle!.cost
    // Today's prices, to the last bit (the message's cost too).
    expect(c.usd).toBe(costOf(c.lines, h!.registry.prices()).usd)
    expect(a.cost?.usd).toBe(costOf(c.lines, h!.registry.prices()).usd)
  })

  it('a Direct image job picked up after a restart settles at its held prices', async () => {
    h = await chatHarness('hp-restart-direct', CAP_OFF)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('A boat', { mode: 'direct', imageModel: FAKECO_LITE }))
    const a = reply(await h.idle(s.id))
    const job = jobsOf(a, 'image')[0]
    expect(job.handle).toBeDefined()
    const held = h.registry.prices()
    const user = (await h.messages(s.id)).find((m) => m.id === a.replyTo)!
    // As if the app had closed while the job ran: open in the journal, nothing counted yet.
    await h.chat.flush()
    await h.restart({
      before: async () => {
        await writeFile(
          h!.jobs.path,
          JSON.stringify({ t: 'job', j: { ...job, state: 'running', settle: undefined } }) + '\n'
        )
        await writeFile(join(h!.dataDir, 'db', 'spend.ndjson'), '')
        const onDisk: Message = { ...a, status: 'streaming', costJobs: undefined, cost: undefined }
        await writeFile(
          messagesPath(h!.dataDir, s.id),
          [user, onDisk].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
        )
      }
    })
    raise('fakeco', FAKECO_LITE.model)
    await h.chat.recover()
    await untilJob(h.jobs, job.id, (j) => j?.state === 'done')
    settledAsHeld(job, held)
    expect(h.spend.today().spent).toBeCloseTo(h.jobs.get(job.id)!.settle!.cost.usd, 12)
  })
})

describe('round 1 of the review: a job reads its prices once, with its estimate', () => {
  it('create_image on a custom endpoint at $1, changed to $5 while its card waits: held $1, settled $1', async () => {
    h = await chatHarness('hp-card-tool', {
      spending: { askAboveUsd: 0.5, dailyCap: { enabled: false, usd: 5 } }
    })
    const { store } = await addEndpoint()
    await setEndpointPrice(store, 'fake-image-1', { imageUsd: 1 })
    const s = h.chat.createSession()
    const user = await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', {
        chatModel: OPENAI_CHAT,
        imageModel: { provider: FIXTURE_ENDPOINT_ID, model: 'fake-image-1' }
      })
    )
    await okMessage(s.id, user.id)
    const { a, t } = await waitingCard(s.id, 'create_image')
    expect(t.estimate?.usd).toBeCloseTo(1, 12)
    await setEndpointPrice(store, 'fake-image-1', { imageUsd: 5 })
    await h.chat.confirm(s.id, a.id, t.key, true)
    await h.idle(s.id)
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    expect(job.hold).toBeCloseTo(1, 12)
    expect(h.jobs.get(job.id)!.settle!.cost.usd).toBeCloseTo(1, 12)
  })

  it('a later chat step (cap off), its price raised while its Next step card waits: held and settled at the first', async () => {
    // Every request asks (a tiny ask-above), so the second step shows a Next step card.
    h = await chatHarness('hp-card-step', {
      spending: { askAboveUsd: 0.000_000_1, dailyCap: { enabled: false, usd: 5 } }
    })
    const s = h.chat.createSession()
    const user = await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { imageModel: FAKECO_IMAGE })
    )
    await okMessage(s.id, user.id)
    const tool = await waitingCard(s.id, 'create_image')
    await h.chat.confirm(s.id, tool.a.id, tool.t.key, true)
    const { a, t } = await waitingCard(s.id, 'next_step')
    const before = h.registry.prices()
    raise('openai', OPENAI_CHAT.model)
    await h.chat.confirm(s.id, a.id, t.key, true)
    await h.idle(s.id)
    const step = jobsOf(a, 'chat').sort((x, y) => x.createdAt - y.createdAt)[1]
    expect(step.hold).toBeCloseTo(t.estimate!.usd, 12)
    settledAsHeld(step, before)
  })
})

describe('round 1 of the review: an SVG author the provider picks', () => {
  it('Default author: the reported author (gpt-5.5), its price raised 10x meanwhile, settles at the held price', async () => {
    h = await chatHarness('hp-svg-default', CAP_OFF)
    const s = h.chat.createSession()
    const held = h.holdKey('openai')
    const user = await h.chat.send(
      s.id,
      h.draft('a bakery logo', {
        mode: 'direct',
        imageModel: FLARE,
        image: {
          size: '1024x1024',
          quality: 'medium',
          count: 1,
          format: 'svg',
          background: 'auto',
          partialImages: 0,
          extras: { moderation: 'auto', svgModel: 'default' }
        }
      })
    )
    // OpenAI's own author has no price of its own in the estimate: you OK it first.
    await okMessage(s.id, user.id)
    await held.reached
    const before = h.registry.prices()
    raise('openai', 'gpt-5.5')
    held.release()
    const a = reply(await h.idle(s.id))
    const [job] = jobsOf(a, 'image')
    const lines = h.jobs.get(job.id)!.settle!.cost.lines
    expect(lines.some((l) => l.model.model === 'gpt-5.5')).toBe(true)
    settledAsHeld(job, before)
    expect(job.prices?.models).toContain('openai:gpt-5.5')
  })
})
