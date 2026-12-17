// 1.10.2: what a waiting message's or a Retry's card binds (its fingerprint)
// and what an OK covers. The fingerprint is the same for the same request
// however its keys are ordered, and changes with every part it binds: the
// message (text, attachments, files), its models and options as fitted to
// them (a Direct clip's length and resolution), every price table, the
// app's version. Pure functions: nothing is sent.

import { describe, expect, it } from 'vitest'
import type { ConfirmNeed, Draft } from '../src/shared/chat'
import type { PriceTables } from '../src/shared/pricing'
import type { ImageOptions, VideoOptions } from '../src/main/providers/types'
import {
  CARD_CHANGED,
  checkCard,
  okCovers,
  requestBinds,
  showCard,
  type BoundRequest
} from '../src/main/chat/card'
import {
  approve,
  approvedFor,
  covering,
  takeApproval,
  type Runtime
} from '../src/main/chat/runtime'

const draft = {
  mode: 'direct',
  chatModel: { provider: 'openai', model: 'gpt-6.2-sol' },
  imageModel: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
  videoModel: { provider: 'google', model: 'gemini-omni-1.2-flash' },
  image: { size: '1024x1024', quality: 'high', count: 1 },
  directVideo: true,
  video: { duration: 15, resolution: '1080p', aspectRatio: '16:9' },
  reasoningEffort: 'medium',
  stream: true,
  text: 'A paper boat',
  attachments: [{ assetId: 'img-1', role: 'reference', use: 'style', note: 'soft light' }],
  files: ['file-1']
} as unknown as Draft
const image = { size: '1024x1024', quality: 'high', count: 1 } as unknown as ImageOptions
const video = {
  duration: 12,
  resolution: '1080p',
  aspectRatio: '16:9',
  extras: {}
} as unknown as VideoOptions
const prices = {
  google: { provider: 'google', checked: '2026-12-16', sources: [], entries: [] }
} as unknown as PriceTables
const base: BoundRequest = { version: '1.10.2', draft, image, video, prices }

/** The same value with every object's keys in reverse order. */
function reversed<T>(v: T): T {
  if (Array.isArray(v)) return v.map(reversed) as T
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .reverse()
        .map(([k, x]) => [k, reversed(x)])
    ) as T
  return v
}

describe('the fingerprint (binds)', () => {
  it('is a hash, the same for the same request whatever the order of its keys', () => {
    const b = requestBinds(base)
    expect(b).toMatch(/^[0-9a-f]{64}$/)
    expect(requestBinds(reversed(base))).toBe(b)
    expect(requestBinds(structuredClone(base))).toBe(b)
  })

  const changes: [string, BoundRequest][] = [
    ['the text', { ...base, draft: { ...draft, text: 'A paper boat at dusk' } }],
    [
      'an attachment’s note',
      { ...base, draft: { ...draft, attachments: [{ ...draft.attachments![0], note: 'hard' }] } }
    ],
    ['the files', { ...base, draft: { ...draft, files: ['file-1', 'file-2'] } }],
    [
      'the image model',
      {
        ...base,
        draft: { ...draft, imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' } }
      }
    ],
    ['the image options as fitted', { ...base, image: { ...image, quality: 'low' } }],
    ['a clip’s fitted length', { ...base, video: { ...video, duration: 4 } }],
    ['a clip’s fitted resolution', { ...base, video: { ...video, resolution: '4k' } }],
    ['no clip', { ...base, video: null }],
    [
      'a price table',
      {
        ...base,
        prices: {
          google: { ...prices.google!, entries: [{ model: 'x', unit: 'image', usd: 1 }] }
        } as unknown as PriceTables
      }
    ],
    ['the app’s version', { ...base, version: '1.10.3' }]
  ]
  for (const [what, changed] of changes)
    it(`changes with ${what}`, () => {
      expect(requestBinds(changed)).not.toBe(requestBinds(base))
    })
})

describe('a card and its OK', () => {
  const need: ConfirmNeed = { reason: 'video', estimateUsd: 0.5, message: 'Video is expensive.' }

  it('each card shown has an id of its own, and keeps what it binds', () => {
    const a = showCard(need, 'b1')
    const b = showCard(need, 'b1')
    expect(a.card).toBeTruthy()
    expect(a.card).not.toBe(b.card)
    expect(a.binds).toBe('b1')
    expect(showCard(need).binds).toBeUndefined()
  })

  it('an OK counts only when it names the card showing; a card with no id is the caller’s', () => {
    const a = showCard(need)
    expect(() => checkCard(a, a.card)).not.toThrow()
    expect(() => checkCard(a, 'another')).toThrow(CARD_CHANGED)
    expect(() => checkCard(a, undefined)).toThrow(CARD_CHANGED)
    expect(() => checkCard(need, undefined)).not.toThrow()
    expect(() => checkCard(undefined, 'x')).not.toThrow()
  })

  it('an OK covers only the request its card bound', () => {
    const rt = { confirmed: new Map() } as Pick<Runtime, 'confirmed'>
    approve(rt, 'm', { ...need, items: ['video', 'over-limit'], binds: 'b1' })
    expect([...approvedFor(rt, 'm', 'b1')]).toEqual(['video', 'over-limit'])
    expect([...approvedFor(rt, 'm', 'b2')]).toEqual([])
    expect([...approvedFor(rt, 'm', undefined)]).toEqual([])
    // OKs for the same request add up; one for another request replaces them.
    approve(rt, 'm', { ...need, items: ['budget:overall'], binds: 'b1' })
    expect([...approvedFor(rt, 'm', 'b1')].sort()).toEqual([
      'budget:overall',
      'over-limit',
      'video'
    ])
    approve(rt, 'm', { ...need, binds: 'b2' })
    expect([...approvedFor(rt, 'm', 'b1')]).toEqual([])
    expect([...approvedFor(rt, 'm', 'b2')]).toEqual(['video'])
    // A card that bound nothing covers nothing.
    approve(rt, 'n', need)
    expect([...approvedFor(rt, 'n', undefined)]).toEqual([])
    // Taken once.
    const taken = takeApproval(rt, 'm')
    expect([...covering(taken, 'b2')]).toEqual(['video'])
    expect(takeApproval(rt, 'm')).toBeUndefined()
  })
})

describe('the Direct backstop (item 3)', () => {
  const rt = { confirmed: new Map() } as Pick<Runtime, 'confirmed'>
  approve(rt, 'clip', {
    reason: 'video',
    items: ['video'],
    estimateUsd: 0.6,
    message: 'Video is expensive.',
    binds: 'b1'
  })
  const ok = () => rt.confirmed.get('clip')

  it('a Direct image or clip: covered while it holds no more than its card showed', () => {
    expect([...okCovers(ok(), 'b1', { usd: 0.6, direct: true })]).toEqual(['video'])
    expect([...okCovers(ok(), 'b1', { usd: 0.5, direct: true })]).toEqual(['video'])
  })

  it('a Direct image or clip that would hold more than its card showed: not covered', () => {
    expect([...okCovers(ok(), 'b1', { usd: 0.6001, direct: true })]).toEqual([])
  })

  it('Chat and General mode: its context may grow under the same OK (not Direct)', () => {
    expect([...okCovers(ok(), 'b1', { usd: 0.9, direct: false })]).toEqual(['video'])
  })

  it('another request: not covered, whatever the amount', () => {
    expect([...okCovers(ok(), 'b2', { usd: 0.1, direct: true })]).toEqual([])
    expect([...okCovers(undefined, 'b1', { usd: 0.1, direct: true })]).toEqual([])
  })
})
