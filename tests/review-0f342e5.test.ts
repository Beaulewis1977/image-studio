// Review of 0f342e5: two Retries at once send once; an unreadable spending
// record blocks under the cap (it doesn't reset it); "Send now" survives the
// window → main boundary; option refusals work with previews off; a reply with
// paid requests isn't called uncharged; a chain is continued only from a
// stored response. Fake servers only.

import { mkdir } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { checkDraft } from '../src/main/chat/validate'
import { SpendLedger } from '../src/main/chat/spend'
import { chatHarness, OPENAI_IMAGE, type ChatHarness } from './chat-harness'
import { harnessChanged, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const imagePosts = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images/')).length
const responseBodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)

describe('review of 0f342e5', () => {
  it('two Retries at once generate (and charge) once', async () => {
    h = await chatHarness('r6-two-retries')
    h.key.value = 'sk-fake-servererror-retryretry01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    h.key.value = 'sk-fake-ok-retryretryretry02'
    const before = imagePosts(h)
    // Retry pressed twice at once (1.10.2: "Retry anyway" needs a Retry card showing).
    await Promise.allSettled([h.chat.retry(s.id, a.id), h.chat.retry(s.id, a.id)])
    await h.idle(s.id)
    expect(imagePosts(h) - before).toBe(1)
  })

  it('“Stop and send now” from the composer sends the new message at once, even with others queued', async () => {
    h = await chatHarness('r6-stop-send')
    h.key.value = 'sk-fake-slow_stream-stopsendstop01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Tell me about kites'))
    await until(
      "reply(await h!.messages(s.id))?.status !== 'streaming' → false",
      async () => {
        if (reply(await h!.messages(s.id))?.status !== 'streaming') throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    await h.chat.send(s.id, h.draft('later'))
    // What the composer does: queue it, then stop the reply and send it now.
    const m = await h.chat.send(s.id, h.draft('urgent'))
    await h.chat.stopAndSendNow(s.id, m.id)
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const urgent = (await h!.messages(s.id)).find((x) => x.id === m.id)
        if (urgent?.status !== 'done') throw new Error('not yet')
      },
      { timeout: 20_000 }
    )
    const ms = await h.messages(s.id)
    expect(ms.find((x) => x.role === 'assistant')?.status).toBe('stopped')
  })

  it('a spending record that can’t be read blocks under the cap (it doesn’t reset it)', async () => {
    h = await chatHarness('r6-ledger-unreadable', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    // Something at its path that can't be read as the record.
    await mkdir(SpendLedger.pathIn(h.dataDir), { recursive: true })
    await h.restart()
    expect(h.spend.unreadable).toBe(true)
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Hello'))
    await until(
      "(await h!.messages(s.id)).find((x) => x.id === m.id)?.status !== 'waiting' → false",
      async () => {
        if ((await h!.messages(s.id)).find((x) => x.id === m.id)?.status !== 'waiting')
          throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    expect((await h.chat.waiting(s.id))[0].confirm).toMatchObject({ blocked: true })
    expect(responseBodies(h)).toHaveLength(0)
  })

  it('“Send now” survives the check at the main process boundary', () => {
    const d = { ...DRAFT, steer: true }
    expect(checkDraft(d).steer).toBe(true)
    expect(checkDraft(DRAFT).steer).toBeUndefined()
  })

  it('with previews off, an option refusal is still “not charged” and remembered', async () => {
    h = await chatHarness('r6-no-previews')
    h.key.value = 'sk-fake-option_refuse-nopreviews001'
    const s = h.chat.createSession()
    const image = {
      ...h.draft('').image,
      partialImages: 0,
      extras: { moderation: 'auto', complexity: 'low' }
    }
    await h.chat.send(
      s.id,
      h.draft('a red bicycle', { mode: 'direct', imageModel: OPENAI_IMAGE, image, stream: false })
    )
    const a = reply(await h.idle(s.id))
    expect(a).toMatchObject({ status: 'failed', charged: 'no' })
    expect(a.error?.title).toBe('Option not accepted')
    expect(h.openai.optionStatus()).toHaveLength(1)
  })

  it('a tool refusal after a paid chat request doesn’t call the reply uncharged', async () => {
    h = await chatHarness('r6-paid-refusal', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    h.key.value = 'sk-fake-option_refuse-paidrefusal001'
    const s = h.chat.createSession()
    const image = { ...h.draft('').image, extras: { moderation: 'auto', complexity: 'low' } }
    await h.chat.send(s.id, h.draft('make an image of a red bicycle', { image }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.cost?.usd).toBeGreaterThan(0)
    expect(a.charged).toBe('maybe')
  })

  it('a chain isn’t continued from a response that wasn’t stored (resumable turned on later)', async () => {
    h = await chatHarness('r6-unstored-chain')
    h.settings.advanced.resumableChats = false
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hello'))
    await h.idle(s.id)
    h.settings.advanced.resumableChats = true
    await h.chat.send(s.id, h.draft('Hello again'))
    await h.idle(s.id)
    const [first, second] = responseBodies(h)
    expect(first.store).toBe(false)
    expect(second.previous_response_id).toBeUndefined()
  })
})

const DRAFT = {
  text: 'hi',
  mode: 'chat',
  chatModel: { provider: 'openai', model: 'gpt-6.2-sol' },
  imageModel: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
  videoModel: null,
  image: {
    size: '1024x1024',
    quality: 'medium',
    count: 1,
    format: 'png',
    background: 'auto',
    partialImages: 1,
    extras: {}
  },
  reasoningEffort: 'default',
  stream: true
}
