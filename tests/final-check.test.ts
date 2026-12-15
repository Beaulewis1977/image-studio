// The final limits check (1.9.1): the last step before every paid request,
// with nothing awaited between it and the POST. Each test holds the request at
// its key read (the last await before the check), changes a limit there, and
// lets it go: nothing may reach the fake server. With the limits unchanged the
// same request goes (no false refusals). Fake servers only.

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import type { Draft } from '../src/shared/chat'
import { DEFAULT_PROVIDER_SPENDING } from '../src/shared/types'
import { CAP_REACHED, LIMITS_CHANGED, LIMITS_STOPPED } from '../src/main/chat/service'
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
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  keyGate,
  OPENAI_CHAT,
  OPENAI_IMAGE,
  type ChatHarness,
  type KeyHold
} from './chat-harness'
import { photo } from './edit-fixtures'
import { pdf } from './doc-fixtures'
import type { AttachedDoc } from '../src/main/edits/uploads'
import type { Cost } from '../src/shared/providers/types'
import { harnessChanged, until } from './until'

let h: ChatHarness | undefined
let fc: FakeCompat | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
  await fc?.close()
  fc = undefined
})

const CUSTOM_CHAT = { provider: FIXTURE_ENDPOINT_ID, model: 'fake-chat-mini' }
const CUSTOM_IMAGE = { provider: FIXTURE_ENDPOINT_ID, model: 'fake-image-1' }
const PRO = { provider: 'openai', model: 'gpt-5.5-pro' }

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool' && i.name !== 'next_step')
const openaiPosts = (path: string) => (): number =>
  h!.fake.calls.filter((c) => c.method === 'POST' && c.path === path).length
const geminiPosts = (model: string) => (): number =>
  h!.gemini.bodies.filter((b) => b.model === model).length
const customPosts = (path: string) => (): number =>
  fc!.calls.filter((c) => c.method === 'POST' && c.path === path).length

/** A custom endpoint (the fake), its key read held by `gate` (as the app's own setup). */
let customGate: ReturnType<typeof keyGate> | undefined
async function addEndpoint(): Promise<void> {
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
  customGate = gate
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
}

type KeyOf = 'openai' | 'google' | 'custom'
const hold = (k: KeyOf): KeyHold => (k === 'custom' ? customGate!.hold() : h!.holdKey(k))

/** Waits on the harness's own events (never the clock). */
const waitFor = (what: string, ok: () => Promise<boolean> | boolean): Promise<unknown> =>
  until(what, ok, harnessChanged(h!))

/** OK the card a tool call waits on (a video always asks). */
async function okTool(sid: string): Promise<void> {
  let key = ''
  let id = ''
  await waitFor('a tool card to wait for your OK', async () => {
    const a = reply(await h!.messages(sid))
    const t = a ? tools(a).find((x) => x.status === 'waiting') : undefined
    if (t) {
      key = t.key
      id = a.id
    }
    return !!t
  })
  await h!.chat.confirm(sid, id, key, true)
}

/** OK a message the gate stopped for your OK (a Direct video always asks). */
async function okMessage(sid: string, userId: string): Promise<void> {
  await waitFor(
    'the message to wait for your OK',
    async () => (await h!.messages(sid)).find((m) => m.id === userId)?.status === 'waiting'
  )
  await h!.chat.confirm(sid, userId, null, true)
}

interface PaidPath {
  name: string
  /** Whose key the held request reads. */
  key: KeyOf
  /** The paid POSTs on this path so far. */
  posts: () => number
  draft: () => Draft
  /** Before the held send: a custom endpoint, a first image to edit… */
  setup?: (sid: string) => Promise<void>
  /** Key reads to let go before the held one (earlier steps of the same reply). */
  before?: number
  /** OKs it needs on the way (a video's). */
  ok?: 'message' | 'tool'
  /** How a refusal shows: the reply fails, ends after its steps, or its tool card fails. */
  shows: 'reply' | 'later-step' | 'tool'
}

const DIRECT = { mode: 'direct' as const }
const NO_PARTIALS = {
  size: '1024x1024',
  quality: 'medium',
  count: 1,
  format: 'png',
  background: 'auto',
  partialImages: 0,
  extras: { moderation: 'auto' }
}

const PATHS: PaidPath[] = [
  {
    name: 'OpenAI chat, first step (streamed)',
    key: 'openai',
    posts: openaiPosts('/v1/responses'),
    draft: () => h!.draft('Say hello', { mode: 'general' }),
    shows: 'reply'
  },
  {
    name: 'OpenAI chat, a later step (after the app’s create_image ran)',
    key: 'openai',
    posts: openaiPosts('/v1/responses'),
    draft: () => h!.draft('Create an image of a red apple', { imageModel: FAKECO_IMAGE }),
    before: 1,
    shows: 'later-step'
  },
  {
    name: 'OpenAI chat, not streamed (GPT-5.5 Pro)',
    key: 'openai',
    posts: openaiPosts('/v1/responses'),
    draft: () => h!.draft('Say hello', { mode: 'general', chatModel: PRO }),
    shows: 'reply'
  },
  {
    name: 'OpenAI Direct image (generations)',
    key: 'openai',
    posts: openaiPosts('/v1/images/generations'),
    draft: () => h!.draft('a red apple', { ...DIRECT, image: NO_PARTIALS }),
    shows: 'reply'
  },
  {
    name: 'OpenAI Direct image with partial previews (streamed)',
    key: 'openai',
    posts: openaiPosts('/v1/images/generations'),
    draft: () => h!.draft('a red apple', DIRECT),
    shows: 'reply'
  },
  {
    name: 'OpenAI Direct edit',
    key: 'openai',
    posts: openaiPosts('/v1/images/edits'),
    setup: async () => {
      upload = (await h!.uploads.add(photo(64, 48), 'photo.png')).asset.id
    },
    draft: () =>
      h!.draft('make it night', {
        ...DIRECT,
        image: NO_PARTIALS,
        attachments: [{ assetId: upload, role: 'edit' }]
      }),
    shows: 'reply'
  },
  {
    name: 'create_image on an OpenAI image model',
    key: 'openai',
    posts: openaiPosts('/v1/images/generations'),
    draft: () =>
      h!.draft('Create an image of a red apple', {
        chatModel: GEMINI_CHAT,
        imageModel: OPENAI_IMAGE
      }),
    shows: 'tool'
  },
  {
    name: 'edit_image on an OpenAI image model',
    key: 'openai',
    posts: openaiPosts('/v1/images/edits'),
    setup: async (sid) => {
      await h!.chat.send(
        sid,
        h!.draft('Create an image of a red apple', {
          chatModel: GEMINI_CHAT,
          imageModel: OPENAI_IMAGE
        })
      )
      await h!.idle(sid)
    },
    draft: () => h!.draft('Make it darker', { chatModel: GEMINI_CHAT, imageModel: OPENAI_IMAGE }),
    shows: 'tool'
  },
  {
    name: 'Gemini chat (Interactions)',
    key: 'google',
    posts: geminiPosts(GEMINI_CHAT.model),
    draft: () => h!.draft('Say hello', { mode: 'general', chatModel: GEMINI_CHAT }),
    shows: 'reply'
  },
  {
    name: 'Gemini Direct image',
    key: 'google',
    posts: geminiPosts(GEMINI_IMAGE.model),
    draft: () => h!.draft('a red apple', { ...DIRECT, imageModel: GEMINI_IMAGE }),
    shows: 'reply'
  },
  {
    name: 'create_video (Gemini Omni)',
    key: 'google',
    posts: geminiPosts(GEMINI_VIDEO.model),
    draft: () =>
      h!.draft('Make a video of a paper boat', {
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
      }),
    before: 1,
    ok: 'tool',
    shows: 'tool'
  },
  {
    name: 'Direct video (Gemini Omni)',
    key: 'google',
    posts: geminiPosts(GEMINI_VIDEO.model),
    draft: () =>
      h!.draft('a paper boat', {
        ...DIRECT,
        directVideo: true,
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
      }),
    ok: 'message',
    shows: 'tool'
  },
  {
    name: 'custom-endpoint chat',
    key: 'custom',
    posts: customPosts('/v1/chat/completions'),
    setup: addEndpoint,
    draft: () => h!.draft('Say hello', { mode: 'general', chatModel: CUSTOM_CHAT }),
    shows: 'reply'
  },
  {
    name: 'custom-endpoint Direct image',
    key: 'custom',
    posts: customPosts('/v1/images/generations'),
    setup: addEndpoint,
    draft: () => h!.draft('a red apple', { ...DIRECT, imageModel: CUSTOM_IMAGE }),
    shows: 'reply'
  },
  {
    name: 'create_image on a custom endpoint',
    key: 'custom',
    posts: customPosts('/v1/images/generations'),
    setup: addEndpoint,
    draft: () =>
      h!.draft('Create an image of a red apple', {
        chatModel: OPENAI_CHAT,
        imageModel: CUSTOM_IMAGE
      }),
    shows: 'tool'
  }
]
let upload = ''

/** Limit changes made at the key read: each far from anything the gate alone would stop. */
const CHANGES: [string, () => void][] = [
  ['the daily cap turned on', () => (h!.settings.spending.dailyCap = { enabled: true, usd: 100 })],
  ['the ask-above threshold changed', () => (h!.settings.spending.askAboveUsd = 50)],
  [
    'an overall budget with a hard stop set',
    () => (h!.settings.spending.overall = { enabled: true, usd: 1_000, hardStop: true })
  ],
  [
    'a provider budget set',
    () =>
      (h!.settings.spending.providers.openai = {
        ...h!.settings.spending.providers.openai,
        budget: { enabled: true, usd: 1_000, hardStop: false }
      })
  ]
]

/** Sends the path's message and holds its paid request at its key read; returns the held read. */
async function sendHeld(p: PaidPath, sid: string): Promise<KeyHold> {
  let held = hold(p.key)
  const user = await h!.chat.send(sid, p.draft())
  if (p.ok === 'message') await okMessage(sid, user.id)
  // Earlier steps of the same reply go (held, then let go, with the next read held at once).
  for (let i = 0; i < (p.before ?? 0); i++) {
    await held.reached
    const next = hold(p.key)
    held.release()
    held = next
  }
  if (p.ok === 'tool') await okTool(sid)
  await held.reached
  return held
}

describe('the final limits check: every paid POST', () => {
  PATHS.forEach((p, i) => {
    const [what, change] = CHANGES[i % CHANGES.length]
    it(`${p.name}: ${what} at its key read: nothing sent or held, “Your limits changed”`, async () => {
      h = await chatHarness(`fc-${i}`, {
        spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
      })
      const s = h.chat.createSession()
      await p.setup?.(s.id)
      const held = await sendHeld(p, s.id)
      const before = p.posts()
      change()
      held.release()
      const a = reply(await h.idle(s.id))
      expect(p.posts()).toBe(before)
      if (p.shows === 'reply') {
        expect(a.status).toBe('failed')
        expect(a.error?.title).toBe(LIMITS_CHANGED)
        expect(a.charged).toBe('no')
      } else if (p.shows === 'later-step') {
        expect(a.status).toBe('done')
        expect(a.notices).toContain(LIMITS_STOPPED)
      } else {
        const t = tools(a).at(-1)!
        expect(t.status).toBe('failed')
        expect(t.error?.title).toBe(LIMITS_CHANGED)
      }
      expect(h.spend.today().reserved).toBeCloseTo(0, 9)
      expect(h.spend.todayVideo().reserved).toBeCloseTo(0, 9)
      expect(h.jobs.forMessage(a.id).filter((j) => j.maybeCharged)).toHaveLength(0)
    })

    it(`${p.name}: limits unchanged: it goes`, async () => {
      h = await chatHarness(`fc-same-${i}`, {
        spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
      })
      const s = h.chat.createSession()
      await p.setup?.(s.id)
      const held = await sendHeld(p, s.id)
      const before = p.posts()
      held.release()
      const a = reply(await h.idle(s.id))
      expect(p.posts()).toBe(before + 1)
      expect(a.status).toBe('done')
      expect(a.notices ?? []).not.toContain(LIMITS_STOPPED)
    })
  })
})

describe('the final limits check: around it', () => {
  it('a later step’s limits are its own gate’s: a Next step card OK’d after a change goes', async () => {
    // Every request asks (a tiny ask-above), so the second step shows a Next step card.
    h = await chatHarness('fc-next-step', {
      spending: { askAboveUsd: 0.000_000_1, dailyCap: { enabled: false, usd: 5 } }
    })
    const s = h.chat.createSession()
    const user = await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { imageModel: FAKECO_IMAGE })
    )
    await okMessage(s.id, user.id)
    await okTool(s.id)
    // The Next step card waits: a limit changes, then you OK it.
    let key = ''
    let id = ''
    await waitFor('the Next step card', async () => {
      const a = reply(await h!.messages(s.id))
      const t = (a?.items ?? []).find(
        (x): x is ReplyTool => x.type === 'tool' && x.name === 'next_step' && x.status === 'waiting'
      )
      if (t) {
        key = t.key
        id = a.id
      }
      return !!t
    })
    h.settings.spending.overall = { enabled: true, usd: 1_000, hardStop: true }
    await h.chat.confirm(s.id, id, key, true)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices ?? []).not.toContain(LIMITS_STOPPED)
    expect(openaiPosts('/v1/responses')()).toBe(2)
  })

  for (const p of [PATHS[0], PATHS[3], PATHS[12]]) {
    it(`${p.name}: Stop while its key is read: nothing sent, not charged`, async () => {
      h = await chatHarness(`fc-stop-${p.key}`)
      const s = h.chat.createSession()
      await p.setup?.(s.id)
      const held = await sendHeld(p, s.id)
      const before = p.posts()
      const stopping = h.chat.stop(s.id)
      held.release()
      await stopping
      const a = reply(await h.idle(s.id))
      expect(p.posts()).toBe(before)
      expect(a.charged).not.toBe('maybe')
      expect(h.jobs.forMessage(a.id).filter((j) => j.maybeCharged)).toHaveLength(0)
      expect(h.spend.today().reserved).toBeCloseTo(0, 9)
    })
  }

  it('OpenAI’s cancel is never stopped by it: Stop after a limit changed still cancels', async () => {
    h = await chatHarness('fc-cancel', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.key.value = 'sk-fake-slow_usage-chattestchat2'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('hello there, tell me about kites please', { mode: 'general' }))
    await waitFor('the reply’s response id', () =>
      h!.jobs.all().some((j) => j.op === 'chat' && !!j.handle)
    )
    h.settings.spending.dailyCap = { enabled: true, usd: 100 }
    await h.chat.stop(s.id)
    await h.idle(s.id)
    expect(
      h.fake.calls.filter(
        (c) => c.method === 'POST' && /^\/v1\/responses\/resp_\w+\/cancel$/.test(c.path)
      ).length
    ).toBe(1)
  })
})

describe('round 1 of the review: the limits are those of the gate decision, carried', () => {
  /** Runs `fn` once, right after the next estimate (its gate decision) is worked out. */
  function afterNextEstimate(fn: () => void): void {
    const svc = h!.chat as unknown as { estimateNow: (...a: unknown[]) => Promise<unknown> }
    const orig = svc.estimateNow.bind(h!.chat)
    svc.estimateNow = async (...a: unknown[]) => {
      const e = await orig(...a)
      delete (svc as { estimateNow?: unknown }).estimateNow
      fn()
      return e
    }
  }
  const lowered = (): void => {
    h!.settings.spending.askAboveUsd = 0
  }

  for (const [what, draft, posts] of [
    ['a chat', () => h!.draft('Say hello', { mode: 'general' }), openaiPosts('/v1/responses')],
    [
      'a Direct image',
      () => h!.draft('a red apple', { mode: 'direct', image: NO_PARTIALS }),
      openaiPosts('/v1/images/generations')
    ]
  ] as const) {
    it(`${what}: ask-above lowered right after its estimate: nothing sent, and it asks again`, async () => {
      h = await chatHarness('fc-carried', {
        spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
      })
      const s = h.chat.createSession()
      afterNextEstimate(lowered)
      await h.chat.send(s.id, draft())
      const a = reply(await h.idle(s.id))
      expect(posts()).toBe(0)
      expect(a.status).toBe('failed')
      expect(a.error?.title).toBe(LIMITS_CHANGED)
      expect(a.charged).toBe('no')
      // Asked again: Retry now needs your OK under the new limit.
      await h.chat.retry(s.id, a.id)
      expect(reply(await h.messages(s.id)).confirm).toMatchObject({ reason: 'over-limit' })
      expect(posts()).toBe(0)
    })
  }

  it('a Direct video: a limit lowered right after its estimate (after your OK): nothing sent', async () => {
    h = await chatHarness('fc-carried-video', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    const s = h.chat.createSession()
    const p = PATHS.find((x) => x.name === 'Direct video (Gemini Omni)')!
    const user = await h.chat.send(s.id, p.draft())
    await waitFor(
      'the clip to wait for your OK',
      async () => (await h!.messages(s.id)).find((m) => m.id === user.id)?.status === 'waiting'
    )
    afterNextEstimate(lowered)
    await h.chat.confirm(s.id, user.id, null, true)
    const a = reply(await h.idle(s.id))
    expect(p.posts()).toBe(0)
    const t = tools(a).at(-1)!
    expect(t.status).toBe('failed')
    expect(t.error?.title).toBe(LIMITS_CHANGED)
    expect(h.spend.todayVideo().reserved).toBeCloseTo(0, 9)
  })
})

describe('round 3 of the review: a later step the daily cap blocks ends the reply (never shortened)', () => {
  const nextStepCard = (m: Message): ReplyTool | undefined =>
    (m.items ?? []).find((x): x is ReplyTool => x.type === 'tool' && x.name === 'next_step')

  /**
   * A PDF chat (a later step is estimated at its whole allowed reply, so the
   * cap's room can be below it and still fit a shorter one) whose model wants
   * to go on after create_image. `atStep` runs as that step's gate starts,
   * with its estimate and the output part of it.
   */
  async function pdfChat(
    name: string,
    atStep: (est: Cost, out: number) => void
  ): Promise<{ sid: string }> {
    h = await chatHarness(name, {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1_000 } }
    })
    const s = h.chat.createSession()
    const doc = ((await h.uploads.add(pdf(1), 'Report.pdf')) as AttachedDoc).asset.id
    const svc = h.chat as unknown as { nextStep: (...a: unknown[]) => Promise<unknown> }
    const orig = svc.nextStep.bind(h.chat)
    svc.nextStep = async (...a: unknown[]) => {
      delete (svc as { nextStep?: unknown }).nextStep
      const est = a[4] as Cost
      atStep(
        est,
        est.lines.filter((l) => l.unit === 'output_token').reduce((x, l) => x + (l.usd ?? 0), 0)
      )
      return orig(...a)
    }
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { imageModel: FAKECO_IMAGE, files: [doc] })
    )
    return { sid: s.id }
  }

  /** Room under the cap for half the step's output: a shorter step would fit. */
  const roomForHalf = (est: Cost, out: number): void => {
    const t = h!.spend.today()
    h!.settings.spending.dailyCap = { enabled: true, usd: t.spent + t.reserved + est.usd - out / 2 }
  }

  /** Nothing was held, written down, counted or sent for the step the cap blocked. */
  function nothingForTheStep(a: Message): void {
    expect(openaiPosts('/v1/responses')()).toBe(1)
    const jobs = h!.jobs.forMessage(a.id)
    expect(jobs.filter((j) => j.op === 'chat')).toHaveLength(1)
    expect(jobs.every((j) => j.state === 'done')).toBe(true)
    expect(jobs.some((j) => j.maybeCharged)).toBe(false)
    const rows = h!.spend.rowsIn({ start: 0, end: Number.POSITIVE_INFINITY })
    const ids = new Set(jobs.map((j) => j.id))
    expect(rows.filter((r) => r.messageId === a.id).every((r) => ids.has(r.jobId ?? ''))).toBe(true)
    expect(a.charged).not.toBe('maybe')
    expect(h!.spend.today().reserved).toBeCloseTo(0, 9)
  }

  it('over the cap (a shorter step would fit): the reply ends, nothing held, written down or sent', async () => {
    const c = await pdfChat('fc-cap-ends', roomForHalf)
    const a = reply(await h!.idle(c.sid))
    expect(a.status).toBe('done')
    expect(a.notices?.some((n) => n.startsWith(CAP_REACHED))).toBe(true)
    // Blocked before any card: nothing to OK.
    expect(nextStepCard(a)).toBeUndefined()
    nothingForTheStep(a)
  })

  it('a blocked result never sends, even when another reason would ask (the per-request limit)', async () => {
    const c = await pdfChat('fc-cap-no-ask', (est, out) => {
      roomForHalf(est, out)
      h!.settings.spending.askAboveUsd = 0.000_000_1
    })
    const a = reply(await h!.idle(c.sid))
    expect(a.status).toBe('done')
    expect(a.notices?.some((n) => n.startsWith(CAP_REACHED))).toBe(true)
    expect(nextStepCard(a)).toBeUndefined()
    nothingForTheStep(a)
  })

  it('the cap’s room shrinks below the step while its card waits: on OK the reply ends, nothing sent', async () => {
    const OTHER = 'another-chat'
    // Room for the whole step, and it asks (the per-request limit).
    let room = 0
    const c = await pdfChat('fc-cap-shrinks', (est) => {
      const t = h!.spend.today()
      h!.settings.spending.dailyCap = { enabled: true, usd: t.spent + t.reserved + est.usd + 0.01 }
      h!.settings.spending.askAboveUsd = 0.000_000_1
      room = est.usd + 0.01
    })
    let key = ''
    let id = ''
    await waitFor('the Next step card', async () => {
      const a = reply(await h!.messages(c.sid))
      const t = a ? nextStepCard(a) : undefined
      if (t?.status === 'waiting') {
        key = t.key
        id = a.id
      }
      return !!key || a?.status === 'done'
    })
    expect(key).not.toBe('')
    // Another chat holds 2 cents: the step no longer fits (a shorter one would).
    h!.spend.reserve(OTHER, 0.02, { openai: 0.02 })
    expect(room).toBeGreaterThan(0.02)
    await h!.chat.confirm(c.sid, id, key, true)
    const a = reply(await h!.idle(c.sid))
    expect(a.status).toBe('done')
    expect(a.notices?.some((n) => n.startsWith(CAP_REACHED))).toBe(true)
    const card = nextStepCard(a)!
    expect(card.status).toBe('refused')
    expect(card.note).toMatch(/daily cap was reached/)
    h!.spend.release(OTHER)
    nothingForTheStep(a)
  })
})

describe('round 3 of the review: a reply that ends after its tools sends each call back with its result', () => {
  type Step = Record<string, unknown>
  const images = (m: Message): ReplyImage[] =>
    (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
  const draft = (text: string): Draft =>
    h!.draft(text, { chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE })
  /** The last Gemini chat request's input (the fake refuses a function_call without its function_result). */
  const lastInput = (): Step[] =>
    h!.gemini.bodies.filter((b) => b.model === GEMINI_CHAT.model).at(-1)!.input as Step[]
  const unpaired = (input: Step[]): string[] => {
    const done = new Set(input.filter((x) => x.type === 'function_result').map((x) => x.call_id))
    return input
      .filter((x) => x.type === 'function_call' && !done.has(x.id))
      .map((x) => String(x.id))
  }
  /** `fn` runs as the step after create_image starts its gate. */
  function atNextStep(fn: () => void): void {
    const svc = h!.chat as unknown as { nextStep: (...a: unknown[]) => Promise<unknown> }
    const orig = svc.nextStep.bind(h!.chat)
    svc.nextStep = async (...a: unknown[]) => {
      delete (svc as { nextStep?: unknown }).nextStep
      fn()
      return orig(...a)
    }
  }
  /** A new message in the same chat after the reply ended: sent and accepted. */
  async function nextMessageGoes(sid: string, first: Message): Promise<void> {
    expect(images(first).filter((i) => i.status === 'done')).toHaveLength(1)
    await h!.chat.send(sid, draft('thanks, that is all'))
    const next = reply(await h!.idle(sid))
    expect(next.id).not.toBe(first.id)
    expect(next.error).toBeUndefined()
    expect(next.status).toBe('done')
    const input = lastInput()
    expect(input.some((x) => x.type === 'function_call')).toBe(true)
    expect(unpaired(input)).toEqual([])
  }

  it('the daily cap blocks the next step', async () => {
    h = await chatHarness('fc-close-cap')
    const s = h.chat.createSession()
    atNextStep(() => {
      const t = h!.spend.today()
      // No room left today: the step after create_image is blocked.
      h!.settings.spending.dailyCap = { enabled: true, usd: t.spent + t.reserved }
    })
    await h.chat.send(s.id, draft('make a picture of a red apple'))
    const first = reply(await h.idle(s.id))
    expect(first.notices?.some((n) => n.startsWith(CAP_REACHED))).toBe(true)
    h.settings.spending.dailyCap = { enabled: false, usd: 5 }
    await nextMessageGoes(s.id, first)
  })

  it('Skip on the Next step card', async () => {
    h = await chatHarness('fc-close-skip')
    const s = h.chat.createSession()
    atNextStep(() => {
      h!.settings.spending.askAboveUsd = 0.000_000_1
    })
    await h.chat.send(s.id, draft('make a picture of a red apple'))
    let key = ''
    let id = ''
    await waitFor('the Next step card', async () => {
      const a = reply(await h!.messages(s.id))
      const t = (a?.items ?? []).find(
        (x): x is ReplyTool => x.type === 'tool' && x.name === 'next_step' && x.status === 'waiting'
      )
      if (t) {
        key = t.key
        id = a.id
      }
      return !!t || a?.status === 'done'
    })
    expect(key).not.toBe('')
    await h.chat.confirm(s.id, id, key, false)
    const first = reply(await h.idle(s.id))
    h.settings.spending.askAboveUsd = 100
    await nextMessageGoes(s.id, first)
  })
})
