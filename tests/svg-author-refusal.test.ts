// The SVG author is never remembered as refused (1.9.2, item 8). Before, after
// OpenAI refused `svg.model` once (an account without SVG model selection),
// the author was marked unavailable for a week: the saved author was then
// left out of what was sent (OpenAI's Default made the SVG), skipped by the
// 1.9.0 availability check, and priced as an unknown. Now the saved author
// always goes, priced as itself; OpenAI refuses it each time (not charged)
// until you pick Default. Fake servers only: no real API is ever called and
// nothing is charged.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { refusedOption } from '../src/main/providers/openai/effort-memory'
import { chatHarness, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const FLARE = { provider: 'openai', model: 'gpt-image-2.6-flare' }
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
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
const draft = (x: ChatHarness) =>
  x.draft('a bakery logo', {
    mode: 'direct',
    imageModel: FLARE,
    image: svgImage(x, 'gpt-6.2-sol')
  })

describe('the SVG author is never remembered as refused (1.9.2)', () => {
  it('refused each time (not charged), the saved author sent every time and priced as itself', async () => {
    h = await chatHarness('svg-author-refused', CAP_OFF)
    h.key.value = 'sk-fake-svg_no_selection-svgsvg0001'
    const s = h.chat.createSession()
    await h.chat.send(s.id, draft(h))
    const a = reply(await h.idle(s.id))
    expect(a).toMatchObject({ status: 'failed', charged: 'no' })
    expect(a.error?.message).toMatch(/Pick Default as the SVG author/)
    // Nothing remembered: the next estimate prices the author, and it goes again.
    const est = await h.chat.estimate(s.id, draft(h))
    expect(est.cost.unknown).toBe(false)
    expect(est.cost.lines.some((l) => l.model.model === 'gpt-6.2-sol')).toBe(true)
    await h.chat.send(s.id, draft(h))
    await h.idle(s.id)
    expect(imageBodies(h).map((b) => b.svg)).toEqual([
      { model: 'gpt-6.2-sol' },
      { model: 'gpt-6.2-sol' }
    ])
    expect(h.openai.optionStatus()).toEqual([])
  })

  it('a refusal remembered before 1.9.2 (on disk) is ignored: the author goes, and Settings doesn’t list it', async () => {
    h = await chatHarness('svg-author-old-memory', CAP_OFF)
    const file = join(h.dataDir, 'openai-options.json')
    await h.restart({
      before: () =>
        writeFile(
          file,
          JSON.stringify({
            version: 1,
            models: { 'gpt-image-2.6-flare': { svgModel: Date.now() } }
          })
        )
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, draft(h))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(imageBodies(h)[0]).toMatchObject({ svg: { model: 'gpt-6.2-sol' } })
    expect(h.openai.optionStatus()).toEqual([])
  })

  it('with Default as the author, a refusal that says “svg” isn’t taken for the author', () => {
    const info = { kind: 'bad_request', status: 400, message: 'SVG output is not supported here.' }
    expect(refusedOption(info, { svgModel: 'default' })).toBeNull()
    expect(refusedOption(info, { svgModel: 'gpt-6.2-sol' })).toBe('svgModel')
  })

  it('nor one that names the svg field itself (round 1, P3 14)', () => {
    const info = { kind: 'bad_request', status: 400, param: 'svg', message: 'Invalid value.' }
    expect(refusedOption(info, { svgModel: 'default' })).toBeNull()
    expect(refusedOption(info, { svgModel: 'gpt-6.2-sol' })).toBe('svgModel')
  })
})
