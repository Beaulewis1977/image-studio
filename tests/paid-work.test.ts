// The money code's own rules (paid-work.ts, the spend ledger) found in PR #6's
// review: an unreadable spending record stops every capped chat request, and
// a hold for work that may have been charged counts on its own day only.

import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '../src/shared/types'
import type { Cost } from '../src/shared/providers/types'
import { PaidWork } from '../src/main/chat/paid-work'
import { SpendLedger } from '../src/main/chat/spend'
import { localDay } from '../src/shared/dates'
import { makeTemp, removeTemp } from './helpers'

let dir: string | undefined
afterEach(async () => {
  if (dir) await removeTemp(dir)
  dir = undefined
})

const capped = (usd: number): AppSettings => ({
  ...structuredClone(DEFAULT_SETTINGS),
  spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd } }
})

/** A chat request's estimate with an output-token line (what claimChat bounds). */
const chatCost: Cost = {
  lines: [
    {
      category: 'chat',
      unit: 'output_token',
      quantity: 1000,
      usd: 0.01
    } as Cost['lines'][number]
  ],
  usd: 0.012,
  estimated: true
} as Cost

describe('paid work', () => {
  it('an unreadable spending record stops a capped chat request (no output-token room is worked out)', async () => {
    dir = await makeTemp('paid-unreadable')
    const spend = new SpendLedger(SpendLedger.pathIn(dir), () => [dir!])
    spend.unreadable = true
    const settings = capped(5)
    const paid = new PaidWork(
      { settings: () => settings, spend, jobs: {} as never, db: {} as never },
      {
        patch: () => undefined,
        saveSession: () => undefined,
        now: () => Date.now()
      }
    )
    const r = paid.claimChat('k', chatCost, chatCost, 100_000)
    expect(r.block).toMatchObject({ reason: 'daily-cap', blocked: true })
    expect(r.block!.message).toMatch(/couldn’t be read/)
    expect(spend.today().reserved).toBe(0)
    // With the cap off, the record doesn't stop anything (as before).
    settings.spending = { ...settings.spending, dailyCap: { enabled: false, usd: 5 } }
    expect(paid.claimChat('k', chatCost, null, 100_000).block).toBeUndefined()
  })

  it('a hold for work that may have been charged counts on its own day only', async () => {
    dir = await makeTemp('paid-day-hold')
    let now = new Date(2026, 10, 19, 12).getTime()
    const spend = new SpendLedger(
      SpendLedger.pathIn(dir),
      () => [dir!],
      () => now
    )
    spend.holdForDay('maybe:j1', localDay(now), 0.4)
    spend.reserve('live', 0.1)
    expect(spend.today().reserved).toBeCloseTo(0.5, 9)
    now = new Date(2026, 10, 20, 9).getTime()
    expect(spend.today().reserved).toBeCloseTo(0.1, 9)
    spend.release('maybe:j1')
    now = new Date(2026, 10, 19, 13).getTime()
    expect(spend.today().reserved).toBeCloseTo(0.1, 9)
  })
})
