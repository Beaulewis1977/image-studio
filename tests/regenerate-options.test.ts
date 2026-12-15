// Regenerate keeps every option the image was made with (1.9.2, item 7): the
// SVG author too (before, it took the chat's current author, and the GIF
// frames, moderation… likewise). An author that can't be used is refused, and
// the dialog's message says where to pick another. Fake servers only: no real
// API is ever called and nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import { REGENERATE_AUTHOR } from '../src/main/chat/service'
import { chatHarness, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const FLARE = { provider: 'openai', model: 'gpt-image-2.6-flare' }
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const imageBodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images/')).map((b) => b.body)
const svgImage = (x: ChatHarness, author: string) => ({
  ...x.draft('').image,
  size: '1024x1024',
  quality: 'low',
  format: 'svg',
  count: 1,
  extras: { moderation: 'auto', svgModel: author }
})
const CAP_OFF = { spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 1 } } }

/** An SVG made in Direct mode with this author; returns the chat and the image. */
async function svgMadeWith(author: string): Promise<{ sid: string; assetId: string }> {
  const s = h!.chat.createSession()
  await h!.chat.send(
    s.id,
    h!.draft('a bakery logo', { mode: 'direct', imageModel: FLARE, image: svgImage(h!, author) })
  )
  const a = reply(await h!.idle(s.id))
  expect(a.status).toBe('done')
  return { sid: s.id, assetId: images(a)[0].assetId! }
}

describe('Regenerate keeps the image’s options (1.9.2)', () => {
  it('the SVG author it was made with goes, priced as itself, whatever the chat has now', async () => {
    h = await chatHarness('regen-svg-author', CAP_OFF)
    const { sid, assetId } = await svgMadeWith('gpt-6.2-sol')
    // The chat's own author is Default now.
    const base = { ...h.chat.defaults(sid), image: svgImage(h, 'default') }
    const action = { kind: 'regenerate' as const, sourceId: assetId }
    const est = await h.chat.estimateAction(sid, base, action)
    expect(est.cost.unknown).toBe(false)
    expect(est.cost.lines.some((l) => l.model.model === 'gpt-6.2-sol')).toBe(true)
    await h.chat.runAction(sid, base, action)
    await h.idle(sid)
    expect(imageBodies(h)).toHaveLength(2)
    expect(imageBodies(h)[1]).toMatchObject({ output_format: 'svg', svg: { model: 'gpt-6.2-sol' } })
  })

  it('an author that’s hidden now: refused (never swapped), and it says where to pick another', async () => {
    h = await chatHarness('regen-svg-hidden', CAP_OFF)
    const { sid, assetId } = await svgMadeWith('gpt-6.2-sol')
    h.settings.models.hidden = ['openai:gpt-6.2-sol']
    const base = { ...h.chat.defaults(sid), image: svgImage(h, 'default') }
    const est = await h.chat.estimateAction(sid, base, { kind: 'regenerate', sourceId: assetId })
    expect(est.confirm).toMatchObject({ reason: 'model-unavailable', blocked: true })
    expect(est.confirm?.message).toMatch(/GPT-6\.2 Sol is hidden or not available/)
    expect(est.confirm?.message).toContain(REGENERATE_AUTHOR)
    await expect(
      h.chat.runAction(sid, base, { kind: 'regenerate', sourceId: assetId })
    ).rejects.toThrow(/hidden or not available/)
    expect(imageBodies(h)).toHaveLength(1)
  })

  it('an image model that’s hidden: the usual message (its dialog offers a picker), no SVG author hint', async () => {
    h = await chatHarness('regen-model-hidden', CAP_OFF)
    const { sid, assetId } = await svgMadeWith('gpt-6.2-sol')
    h.settings.models.hidden = ['openai:gpt-image-2.6-flare']
    const base = { ...h.chat.defaults(sid), image: svgImage(h, 'default') }
    const est = await h.chat.estimateAction(sid, base, { kind: 'regenerate', sourceId: assetId })
    expect(est.confirm?.reason).toBe('model-unavailable')
    expect(est.confirm?.message).not.toContain(REGENERATE_AUTHOR)
  })

  it('its previews as it was made: none if it had none, whatever the chat has now (round 1, P2 13)', async () => {
    h = await chatHarness('regen-previews', CAP_OFF)
    const s = h.chat.createSession()
    const png = { ...h.draft('').image, format: 'png', partialImages: 0 }
    await h.chat.send(
      s.id,
      h.draft('a red apple', { mode: 'direct', imageModel: FLARE, image: png, stream: false })
    )
    const a = reply(await h.idle(s.id))
    const assetId = images(a)[0].assetId!
    // The chat streams 3 previews now.
    const base = {
      ...h.chat.defaults(s.id),
      image: { ...png, partialImages: 3 },
      stream: true
    }
    await h.chat.runAction(s.id, base, { kind: 'regenerate', sourceId: assetId })
    await h.idle(s.id)
    expect(imageBodies(h)).toHaveLength(2)
    expect(imageBodies(h)[1].partial_images).toBeUndefined()
    expect(imageBodies(h)[1].stream).toBeFalsy()
  })
})
