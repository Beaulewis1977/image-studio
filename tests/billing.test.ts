// Billing math (Phase 5): days, months and credit periods in a time zone
// (America/Chicago, with its clock changes on Mar 8 and Nov 1, 2026; UTC;
// Asia/Tokyo; a zone that skips midnight), renewal days 1–31 across short
// months and leap years, the prorated first period then $100 a month with no
// rollover, burn rate and "lasts until renewal", and budget warnings.

import { describe, expect, it } from 'vitest'
import {
  calendarDays,
  creditPeriod,
  creditState,
  dayKey,
  dayRange,
  monthRange,
  renewalsBetween,
  validGrants,
  startOfDay,
  warnLevel,
  wallClock
} from '../src/shared/billing'

const CHI = 'America/Chicago'
const iso = (t: number): string => new Date(t).toISOString()
const H = 3_600_000
const D = 24 * H

describe('days and months in a time zone', () => {
  it('local midnight in Chicago is 06:00 UTC in winter and 05:00 UTC in summer', () => {
    expect(iso(startOfDay(2026, 1, 15, CHI))).toBe('2026-01-15T06:00:00.000Z')
    expect(iso(startOfDay(2026, 7, 15, CHI))).toBe('2026-07-15T05:00:00.000Z')
    expect(iso(startOfDay(2026, 1, 15, 'UTC'))).toBe('2026-01-15T00:00:00.000Z')
    expect(iso(startOfDay(2026, 1, 15, 'Asia/Tokyo'))).toBe('2026-01-14T15:00:00.000Z')
  })
  it('the clock-change days are 23 and 25 hours long, and each counts as one day', () => {
    const spring = dayRange(Date.parse('2026-03-08T18:00:00Z'), CHI)
    expect((spring.end - spring.start) / H).toBe(23)
    expect(calendarDays(spring, CHI)).toBe(1)
    const fall = dayRange(Date.parse('2026-11-01T18:00:00Z'), CHI)
    expect((fall.end - fall.start) / H).toBe(25)
    expect(calendarDays(fall, CHI)).toBe(1)
  })
  it('an instant just before and after local midnight falls on different days', () => {
    const mid = startOfDay(2026, 11, 20, CHI)
    expect(dayKey(mid - 1, CHI)).toBe('2026-11-19')
    expect(dayKey(mid, CHI)).toBe('2026-11-20')
    // 23:30 local on Nov 19 is already Nov 20 in UTC.
    expect(dayKey(mid - 30 * 60_000, CHI)).toBe('2026-11-19')
    expect(dayKey(mid - 30 * 60_000, 'UTC')).toBe('2026-11-20')
  })
  it('a zone that skips midnight starts its day at 01:00 (Santiago, Sep 6, 2026)', () => {
    const tz = 'America/Santiago'
    const t = startOfDay(2026, 9, 6, tz)
    expect(dayKey(t, tz)).toBe('2026-09-06')
    expect(dayKey(t - 1, tz)).toBe('2026-09-05')
    expect(wallClock(t, tz).hh).toBe(1)
  })
  it('months: February in a leap year and not, December into January', () => {
    const feb = monthRange(Date.parse('2028-02-10T12:00:00Z'), CHI)
    expect(calendarDays(feb, CHI)).toBe(29)
    expect(calendarDays(monthRange(Date.parse('2026-02-10T12:00:00Z'), CHI), CHI)).toBe(28)
    const dec = monthRange(Date.parse('2026-12-31T12:00:00Z'), CHI)
    expect(iso(dec.end)).toBe('2027-01-01T06:00:00.000Z')
    // 2026-12-31 23:00 Chicago is in December, though it's January in UTC.
    expect(dayKey(Date.parse('2027-01-01T05:00:00Z'), CHI)).toBe('2026-12-31')
  })
})

describe('credit periods', () => {
  const at = (s: string): number => Date.parse(s)
  it('renewal day 15: the period runs from the 15th to the 15th, at local midnight', () => {
    const p = creditPeriod(at('2026-11-20T12:00:00Z'), 15, CHI)
    expect(iso(p.start)).toBe('2026-11-15T06:00:00.000Z')
    expect(iso(p.end)).toBe('2026-12-15T06:00:00.000Z')
    // Before the renewal day: the period that started last month.
    const q = creditPeriod(at('2026-11-10T12:00:00Z'), 15, CHI)
    expect(iso(q.start)).toBe('2026-10-15T05:00:00.000Z') // still daylight time in October
  })
  it('renewal days 29, 30 and 31 move to the last day of short months; leap years too', () => {
    expect(iso(creditPeriod(at('2026-02-20T12:00:00Z'), 31, CHI).end)).toBe(
      '2026-02-28T06:00:00.000Z'
    )
    expect(iso(creditPeriod(at('2028-02-20T12:00:00Z'), 31, CHI).end)).toBe(
      '2028-02-29T06:00:00.000Z'
    )
    expect(iso(creditPeriod(at('2026-02-28T12:00:00Z'), 30, CHI).start)).toBe(
      '2026-02-28T06:00:00.000Z'
    )
    const april = creditPeriod(at('2026-04-30T12:00:00Z'), 31, CHI)
    expect(iso(april.start)).toBe('2026-04-30T05:00:00.000Z')
    expect(iso(april.end)).toBe('2026-05-31T05:00:00.000Z')
    expect(iso(creditPeriod(at('2026-03-29T12:00:00Z'), 29, CHI).start)).toBe(
      '2026-03-29T05:00:00.000Z'
    )
  })
  it('renewal day 1 across the year end; a renewal on a clock-change day', () => {
    const p = creditPeriod(at('2026-12-31T23:00:00Z'), 1, CHI)
    expect(iso(p.start)).toBe('2026-12-01T06:00:00.000Z')
    expect(iso(p.end)).toBe('2027-01-01T06:00:00.000Z')
    const dst = creditPeriod(at('2026-03-10T12:00:00Z'), 8, CHI)
    expect(iso(dst.start)).toBe('2026-03-08T06:00:00.000Z') // midnight was still standard time
    expect(calendarDays(dst, CHI)).toBe(31)
    const fall = creditPeriod(at('2026-11-02T12:00:00Z'), 1, CHI)
    expect(iso(fall.start)).toBe('2026-11-01T05:00:00.000Z')
  })
  it('an instant exactly at the renewal is in the new period', () => {
    const start = startOfDay(2026, 12, 15, CHI)
    expect(creditPeriod(start, 15, CHI).start).toBe(start)
    expect(creditPeriod(start - 1, 15, CHI).end).toBe(start)
  })
})

describe('credit state', () => {
  // Renews on the 25th; today is Nov 20, 2026 (the period began Oct 25).
  const now = Date.parse('2026-11-20T18:00:00Z')
  const credit = { monthlyUsd: 100, renewalDay: 25, balance: null }
  const log = (rows: [number, number][]) => (from: number) =>
    rows.filter(([t]) => t >= from && t < now).reduce((s, [, u]) => s + u, 0)

  it('the prorated first period: the balance you entered is the start, spend comes off it', () => {
    const entered = Date.parse('2026-11-19T15:00:00Z')
    const rows: [number, number][] = [
      [Date.parse('2026-11-18T12:00:00Z'), 3], // before you entered it: already in the balance
      [Date.parse('2026-11-19T20:00:00Z'), 1.5],
      [Date.parse('2026-11-20T12:00:00Z'), 0.41]
    ]
    const s = creditState({ ...credit, balance: { usd: 34.91, at: entered } }, now, CHI, log(rows))
    expect(s.fromBalance).toBe(true)
    expect(s.remaining).toBeCloseTo(33.0, 6)
    expect(s.spent).toBeCloseTo(4.91, 6)
    expect(s.startedWith).toBeCloseTo(37.91, 6)
  })
  it('after the renewal: $100 again, nothing rolls over, the old balance is ignored', () => {
    const later = Date.parse('2026-11-26T18:00:00Z') // the period renewed on Nov 25
    const s = creditState(
      { ...credit, balance: { usd: 34.91, at: Date.parse('2026-11-19T15:00:00Z') } },
      later,
      CHI,
      (from) => (from >= startOfDay(2026, 11, 25, CHI) ? 2 : 50)
    )
    expect(s.fromBalance).toBe(false)
    expect(s.startedWith).toBe(100)
    expect(s.remaining).toBe(98)
    expect(iso(s.period.start)).toBe('2026-11-25T06:00:00.000Z')
  })
  it('burn rate, projection and the day it runs out', () => {
    // 26 days in (Oct 25 → Nov 20 noon), $78 spent: $3/day; 5 days left → $93 projected.
    const s = creditState(credit, now, CHI, () => 78)
    expect(s.burnPerDay).toBeCloseTo(78 / 26.5, 1)
    expect(s.lasts).toBe(true)
    const t = creditState(credit, now, CHI, () => 95)
    expect(t.lasts).toBe(false)
    expect(t.runsOutAt).toBeGreaterThan(now)
    expect(t.runsOutAt).toBeLessThan(t.period.end)
    expect(Math.round((t.runsOutAt! - now) / D)).toBe(Math.round(5 / t.burnPerDay))
  })
  it('over the credit: remaining below zero, runs out now; the first hour counts as a day', () => {
    const s = creditState(credit, now, CHI, () => 120)
    expect(s.remaining).toBe(-20)
    expect(s.runsOutAt).toBe(now)
    const start = startOfDay(2026, 11, 25, CHI)
    const early = creditState(credit, start + H, CHI, () => 2)
    expect(early.burnPerDay).toBe(2) // not $48/day
  })
})

describe('a credit that carries over (Google, Phase 9a)', () => {
  // $10 a month, renewing on the 5th; each grant lasts 12 months, so what's
  // left carries over (aistudio.google.com/docs/google-ai-plans, 2026-11-24).
  const google = { monthlyUsd: 10, renewalDay: 5, rollsOver: true }
  const entered = Date.parse('2026-11-20T15:00:00Z') // you copied $14.50 from AI Studio
  const spentFrom = (rows: [number, number][], now: number) => (from: number) =>
    rows.filter(([t]) => t >= from && t < now).reduce((s, [, u]) => s + u, 0)

  it('within the period: the balance you entered, less what was spent since', () => {
    const now = Date.parse('2026-11-28T18:00:00Z')
    const rows: [number, number][] = [
      [Date.parse('2026-11-19T12:00:00Z'), 3], // before the balance: already in it
      [Date.parse('2026-11-22T12:00:00Z'), 1.25]
    ]
    const s = creditState(
      { ...google, balance: { usd: 14.5, at: entered } },
      now,
      CHI,
      spentFrom(rows, now)
    )
    expect(s.fromBalance).toBe(true)
    expect(s.remaining).toBeCloseTo(13.25, 6)
  })

  it('after renewals: each one adds the month’s grant to what was left (nothing is lost)', () => {
    const now = Date.parse('2027-01-10T18:00:00Z') // renewed Dec 5 and Jan 5
    const rows: [number, number][] = [
      [Date.parse('2026-11-22T12:00:00Z'), 1.25],
      [Date.parse('2026-12-20T12:00:00Z'), 4],
      [Date.parse('2027-01-08T12:00:00Z'), 0.75]
    ]
    const s = creditState(
      { ...google, balance: { usd: 14.5, at: entered } },
      now,
      CHI,
      spentFrom(rows, now)
    )
    // The entered $14.50 counts only until the next renewal (its grants' ages
    // aren't known); the two grants since count: 2 × 10 − (1.25 + 4 + 0.75) = 14.
    expect(s.remaining).toBeCloseTo(14, 6)
    expect(s.spent).toBeCloseTo(0.75, 6) // this period's (from Jan 5)
    expect(iso(s.period.start)).toBe('2027-01-05T06:00:00.000Z')
  })

  it('the same balance on a credit that doesn’t carry over is forgotten at renewal (OpenAI)', () => {
    const now = Date.parse('2027-01-10T18:00:00Z')
    const s = creditState(
      { ...google, rollsOver: false, balance: { usd: 14.5, at: entered } },
      now,
      CHI,
      () => 0.75
    )
    expect(s.remaining).toBeCloseTo(9.25, 6)
    expect(s.fromBalance).toBe(false)
  })

  it('no balance entered: the month’s grant less what was spent this period', () => {
    const now = Date.parse('2026-11-28T18:00:00Z')
    const s = creditState({ ...google, balance: null }, now, CHI, () => 2)
    expect(s.remaining).toBe(8)
  })

  it('a grant stops counting 12 months after it arrived (review fix: never more than Google accepts)', () => {
    // $10 entered on Jan 20, 2026: taken as the grant of Jan 5, 2026 (expires Jan 5, 2027).
    const at = Date.parse('2026-01-20T15:00:00Z')
    const credit = { ...google, balance: { usd: 10, at } }
    const before = creditState(credit, Date.parse('2027-01-04T18:00:00Z'), CHI, () => 0)
    // The entered $10 stopped counting at the next renewal; the 11 grants since (Feb 5 … Dec 5) count.
    expect(before.remaining).toBeCloseTo(110, 6)
    const after = creditState(credit, Date.parse('2027-01-06T18:00:00Z'), CHI, () => 0)
    // Jan 5, 2027: the entered grant expired, and that day's new grant arrived.
    expect(after.remaining).toBeCloseTo(120, 6)
    const later = creditState(credit, Date.parse('2027-02-06T18:00:00Z'), CHI, () => 0)
    // Feb 5, 2027: Feb 2026's grant expired too, and Feb 2027's arrived: still 12 live grants.
    expect(later.remaining).toBeCloseTo(120, 6)
    // A balance bigger than one grant is taken as the latest grants: the oldest part goes first.
    const big = creditState(
      { ...google, balance: { usd: 25, at } },
      Date.parse('2026-12-10T18:00:00Z'),
      CHI,
      () => 0
    )
    // The entered $25 counted only until Feb 5, 2026; then the 11 grants since (Feb … Dec 2026).
    expect(big.remaining).toBeCloseTo(110, 6)
    expect(validGrants(25, at, Date.parse('2026-01-21T00:00:00Z'), 10, 5, CHI)).toBeCloseTo(25, 6)
  })

  it('counts renewals across a short month and a year end', () => {
    // Renewal day 31: Nov 30, Dec 31, Jan 31, Feb 28 (2027).
    const from = Date.parse('2026-11-15T12:00:00Z')
    const to = Date.parse('2027-03-01T12:00:00Z')
    expect(renewalsBetween(from, to, 31, CHI)).toBe(4)
    expect(renewalsBetween(from, from + H, 31, CHI)).toBe(0)
  })
})

describe('budget warnings', () => {
  it('the highest threshold passed', () => {
    expect(warnLevel(0.74, [75, 90])).toBe(0)
    expect(warnLevel(0.75, [75, 90])).toBe(75)
    expect(warnLevel(0.95, [75, 90])).toBe(90)
    expect(warnLevel(2, [90, 75])).toBe(90)
  })
})
