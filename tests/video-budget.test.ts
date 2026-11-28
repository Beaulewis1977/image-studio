// The video budget (Phase 9b, approved 2026-11-28): video from every
// provider, per calendar month, on by default ($5, hard stop), on top of the
// overall and provider budgets; video isn't counted or blocked by the daily
// cap, and every video asks first (the phone can't OK it). Pure functions and
// the spend ledger in a temp folder: no network.

import { afterEach, describe, expect, it } from 'vitest'
import { capPart, gate, gateAll, spendWarnings, videoPart } from '../src/shared/gate'
import type { Cost } from '../src/shared/providers/types'
import { loadSettings } from '../src/shared/settings-schema'
import { SpendLedger } from '../src/main/chat/spend'
import { DEFAULT_SETTINGS, type SpendingSettings } from '../src/shared/types'
import { makeTemp, removeTemp } from './helpers'

const cost = (parts: ['chat' | 'image' | 'video', number][]): Cost => ({
  lines: parts.map(([category, usd]) => ({
    category,
    model: { provider: 'google', model: 'm' },
    unit: 'output_token',
    quantity: 1,
    usd
  })),
  usd: parts.reduce((s, [, u]) => s + u, 0),
  unknown: false
})

const spending = (o: Partial<SpendingSettings> = {}): SpendingSettings => ({
  ...DEFAULT_SETTINGS.spending,
  askAboveUsd: 100,
  ...o
})

let dir: string | undefined
afterEach(async () => {
  await removeTemp(dir)
  dir = undefined
})

describe('the defaults', () => {
  it('on, $5 a month, hard stop; a settings file from before 9b gets them (and 5 s, 720p, 16:9)', () => {
    expect(DEFAULT_SETTINGS.spending.video).toEqual({ enabled: true, usd: 5, hardStop: true })
    const old = structuredClone(DEFAULT_SETTINGS) as unknown as Record<
      string,
      Record<string, unknown>
    >
    delete old.spending.video
    delete old.generation.video
    const s = loadSettings(old)
    expect(s.spending.video).toEqual({ enabled: true, usd: 5, hardStop: true })
    expect(s.generation.video).toEqual({ duration: 5, resolution: '720p', aspectRatio: '16:9' })
  })
})

describe('the gate', () => {
  const budget = (spent: number, limit = 5) => ({
    scope: 'video',
    label: 'Video',
    range: { start: 0, end: 1 },
    limitUsd: limit,
    spentUsd: spent,
    reservedUsd: 0,
    hardStop: true
  })

  it('every video asks, even far under every limit, with the most it can cost', () => {
    const need = gate({
      estimate: cost([['video', 0.07]]),
      spending: spending(),
      today: { spent: 0, reserved: 0 },
      video: true,
      videoBoundUsd: 0.66
    })
    expect(need?.reason).toBe('video')
    expect(need?.message).toMatch(/about \$0\.070, at most \$0\.66/)
  })

  it('the daily cap doesn’t count or block video (chat and images still are)', () => {
    const capped = spending({ dailyCap: { enabled: true, usd: 1 } })
    const v = gateAll({
      estimate: cost([['video', 0.9]]),
      spending: capped,
      today: { spent: 0.95, reserved: 0 },
      video: true
    })
    expect(v.some((n) => n.reason === 'daily-cap')).toBe(false)
    const img = gate({
      estimate: cost([['image', 0.1]]),
      spending: capped,
      today: { spent: 0.95, reserved: 0 }
    })
    expect(img).toMatchObject({ reason: 'daily-cap', blocked: true })
    // A video whose price isn't known isn't a cap stop either (the video budget asks).
    expect(capPart({ lines: [], usd: 0, unknown: true }, true)).toEqual({ usd: 0, unknown: false })
    expect(
      videoPart(
        cost([
          ['video', 0.3],
          ['chat', 0.01]
        ])
      )
    ).toBeCloseTo(0.3)
  })

  it('the video budget’s hard stop counts the bound, and only video; the phone can’t OK it', () => {
    const over = gateAll({
      estimate: cost([['video', 0.35]]),
      spending: spending(),
      today: { spent: 0, reserved: 0 },
      budgets: [budget(4.5)],
      video: true,
      videoBoundUsd: 0.94
    })
    expect(over.find((n) => n.reason === 'budget')).toMatchObject({ item: 'budget:video' })
    // Under the budget at its estimate, but not at its bound: still stopped.
    expect(
      gateAll({
        estimate: cost([['video', 0.35]]),
        spending: spending(),
        today: { spent: 0, reserved: 0 },
        budgets: [budget(4.5)],
        video: true,
        videoBoundUsd: 0.6
      }).some((n) => n.reason === 'budget')
    ).toBe(true)
    // An image doesn't touch the video budget.
    expect(
      gateAll({
        estimate: cost([['image', 3]]),
        spending: spending(),
        today: { spent: 0, reserved: 0 },
        budgets: [budget(4.9)]
      }).some((n) => n.reason === 'budget')
    ).toBe(false)
    const phone = gate({
      estimate: cost([['video', 0.35]]),
      spending: spending(),
      today: { spent: 0, reserved: 0 },
      video: true,
      origin: 'phone',
      phone: { confirmOnPc: false }
    })
    expect(phone?.pcOnly).toBe(true)
  })

  it('warns at 75% and 90% of the video budget', () => {
    const w = spendWarnings(cost([['video', 0.5]]), [budget(3.4)], undefined, [75, 90])
    expect(w[0].message).toMatch(/^Video budget: 78% of \$5\.00/)
  })
})

describe('the spend ledger', () => {
  it('Today against the cap leaves video out; video has its own line and its own month', async () => {
    dir = await makeTemp('video-budget')
    const now = Date.parse('2026-11-28T18:00:00Z')
    const s = spending({ timeZone: 'America/Chicago' })
    const ledger = new SpendLedger(
      SpendLedger.pathIn(dir),
      () => [dir!],
      () => now,
      () => s
    )
    await ledger.load()
    await ledger.add(
      cost([
        ['video', 0.35],
        ['chat', 0.01]
      ]),
      { google: 0.36 },
      's',
      'm',
      'j1'
    )
    await ledger.add(cost([['image', 0.04]]), { google: 0.04 }, 's', 'm', 'j2')
    // A clip under way holds its bound: as video, not against the cap.
    ledger.reserve('clip', 0.66, { google: 0.66 }, true)
    ledger.reserve('img', 0.05, { google: 0.05 })
    expect(ledger.today().spent).toBeCloseTo(0.05)
    expect(ledger.today().reserved).toBeCloseTo(0.05)
    expect(ledger.todayVideo()).toEqual({ spent: 0.35, reserved: 0.66 })
    const video = ledger.budgets().find((b) => b.scope === 'video')!
    expect(video).toMatchObject({ label: 'Video', limitUsd: 5, hardStop: true })
    expect(video.spentUsd).toBeCloseTo(0.35)
    expect(video.reservedUsd).toBeCloseTo(0.66)
    // The overall budget counts video as usual (when it's on).
    s.overall = { enabled: true, usd: 50, hardStop: false }
    const overall = ledger.budgets().find((b) => b.scope === 'overall')!
    expect(overall.spentUsd).toBeCloseTo(0.4)
    expect(overall.reservedUsd).toBeCloseTo(0.71)
    // Off: no line.
    s.video = { ...s.video, enabled: false }
    expect(ledger.budgets().some((b) => b.scope === 'video')).toBe(false)
  })
})
