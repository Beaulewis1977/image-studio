// Money and date math for budgets and credits (Phase 5). Pure functions:
// every one takes the time zone (IANA, e.g. America/Chicago) and "now", so
// month ends, short months, leap years and daylight-saving changes are tested
// without the PC's clock or zone.
//
//  - Days and months are calendar days in your time zone: a day starts at
//    local midnight (a 23- or 25-hour day when the clocks change still counts
//    as one day).
//  - A credit renews at local midnight on its renewal day; a renewal day past
//    the end of a short month (29–31) renews on that month's last day.
//  - Credits never roll over: a new period starts from the monthly amount.
//    The balance you enter (the first, prorated period, or "Match my
//    balance") is the starting point for the rest of its period.

import type { Cost } from './providers/types'
import {
  providerSpending,
  type BudgetLimit,
  type CreditSettings,
  type SpendingSettings
} from './types'

export interface Range {
  /** Inclusive (ms). */
  start: number
  /** Exclusive (ms). */
  end: number
}

const fmt = new Map<string, Intl.DateTimeFormat>()

function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmt.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    })
    fmt.set(tz, f)
  }
  return f
}

/** The PC's time zone (IANA). */
export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

interface Wall {
  y: number
  m: number
  d: number
  hh: number
  mm: number
  ss: number
}

/** The wall-clock date and time of an instant in a time zone. */
export function wallClock(t: number, tz: string): Wall {
  const parts = formatter(tz).formatToParts(new Date(t))
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return {
    y: n('year'),
    m: n('month'),
    d: n('day'),
    hh: n('hour') % 24,
    mm: n('minute'),
    ss: n('second')
  }
}

/** How far the zone is ahead of UTC at an instant (ms). */
function offsetAt(t: number, tz: string): number {
  const w = wallClock(t, tz)
  const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss)
  return asUtc - Math.floor(t / 1000) * 1000
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** YYYY-MM-DD of an instant in a time zone. */
export function dayKey(t: number, tz: string): string {
  const w = wallClock(t, tz)
  return `${w.y}-${pad(w.m)}-${pad(w.d)}`
}

/** YYYY-MM of an instant in a time zone. */
export function monthKey(t: number, tz: string): string {
  const w = wallClock(t, tz)
  return `${w.y}-${pad(w.m)}`
}

/**
 * The first instant of a calendar day (local midnight) in a time zone. Where
 * the clocks skip midnight (a few zones change at 00:00), the day starts when
 * it really starts (01:00).
 */
export function startOfDay(y: number, m: number, d: number, tz: string): number {
  // Normalize (e.g. day 32 → the next month).
  const n = new Date(Date.UTC(y, m - 1, d))
  const target = `${n.getUTCFullYear()}-${pad(n.getUTCMonth() + 1)}-${pad(n.getUTCDate())}`
  const utc = n.getTime()
  let t = utc - offsetAt(utc, tz)
  t = utc - offsetAt(t, tz)
  // Not that day yet (midnight was skipped): step on to its first instant.
  for (let i = 0; i < 16 && dayKey(t, tz) < target; i++) t += 15 * 60_000
  // Still the day before an hour back? (a zone whose offset changed at midnight)
  while (dayKey(t - 15 * 60_000, tz) === target) t -= 15 * 60_000
  return t
}

/** The calendar day an instant is in. */
export function dayRange(t: number, tz: string): Range {
  const w = wallClock(t, tz)
  return { start: startOfDay(w.y, w.m, w.d, tz), end: startOfDay(w.y, w.m, w.d + 1, tz) }
}

/** The calendar month an instant is in. */
export function monthRange(t: number, tz: string): Range {
  const w = wallClock(t, tz)
  return { start: startOfDay(w.y, w.m, 1, tz), end: startOfDay(w.y, w.m + 1, 1, tz) }
}

/** The renewal of a month: its renewal day, or its last day when the month is shorter. */
function renewalIn(y: number, m: number, day: number, tz: string): number {
  // Normalize the month first (m may be 0 or 13).
  const n = new Date(Date.UTC(y, m - 1, 1))
  const yy = n.getUTCFullYear()
  const mm = n.getUTCMonth() + 1
  return startOfDay(yy, mm, Math.min(day, daysInMonth(yy, mm)), tz)
}

/** The credit period an instant is in (renewal to renewal). */
export function creditPeriod(t: number, renewalDay: number, tz: string): Range {
  const day = Math.min(31, Math.max(1, Math.round(renewalDay)))
  const w = wallClock(t, tz)
  const here = renewalIn(w.y, w.m, day, tz)
  return t >= here
    ? { start: here, end: renewalIn(w.y, w.m + 1, day, tz) }
    : { start: renewalIn(w.y, w.m - 1, day, tz), end: here }
}

/** Calendar days in a range (whole days; a clock-change day counts as one). */
export function calendarDays(r: Range, tz: string): number {
  const a = wallClock(r.start, tz)
  const b = wallClock(r.end, tz)
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000)
}

/** Days gone in a range at `now` (in calendar days, by its share of the range's real time). */
export function daysGone(r: Range, now: number, tz: string): number {
  const share = Math.min(1, Math.max(0, (now - r.start) / (r.end - r.start)))
  return share * calendarDays(r, tz)
}

// ─── Credits ─────────────────────────────────────────────────────────

/** Spend in [from, now): your choice of counter (the app's log, or OpenAI's Costs). */
export type SpentSince = (from: number) => number

export interface CreditState {
  period: Range
  /** What this period started with (the monthly amount, or what your entered balance implies). */
  startedWith: number
  /** Spent this period. */
  spent: number
  /** Left now (below 0: over by that much). */
  remaining: number
  /** Average spend per day this period (at least one day counted). */
  burnPerDay: number
  /** Spend by renewal at this rate. */
  projected: number
  /** It lasts until the renewal at this rate. */
  lasts: boolean
  /** When it runs out at this rate (null: it lasts). */
  runsOutAt: number | null
  /** The balance you entered is the starting point (else the monthly amount). */
  fromBalance: boolean
}

/** How many renewals there were after `from`, up to `now` (a credit period starts at each). */
export function renewalsBetween(from: number, now: number, renewalDay: number, tz: string): number {
  let n = 0
  let p = creditPeriod(from, renewalDay, tz)
  // Ten years of monthly periods at most (a balance entered long ago).
  while (p.end <= now && n < 120) {
    n++
    p = creditPeriod(p.end, renewalDay, tz)
  }
  return n
}

/** A grant lasts this many credit periods (Google: "Each monthly grant lasts 12 months"). */
export const GRANT_PERIODS = 12

/** The start of the period `n` periods after (or, negative, before) the one `t` is in. */
function periodStartFrom(t: number, n: number, renewalDay: number, tz: string): number {
  let p = creditPeriod(t, renewalDay, tz)
  for (let i = 0; i < Math.abs(n); i++)
    p = creditPeriod(n > 0 ? p.end : p.start - 1, renewalDay, tz)
  return p.start
}

/**
 * The credit still valid at `now` from grants that each expire GRANT_PERIODS
 * renewals after they arrive. The balance you entered (`balance` at
 * `enteredAt`) has no ages: any part of it may be a grant that arrived 11
 * renewals earlier, so all of it is certain only until the next renewal, and
 * it counts until then. Each grant since counts for its whole 12 periods. A
 * new balance (Match my balance) after each renewal brings the rest back.
 * Spend is all taken off what's left, so it never counts more than Google
 * still accepts.
 */
export function validGrants(
  balance: number,
  enteredAt: number,
  now: number,
  monthlyUsd: number,
  renewalDay: number,
  tz: string
): number {
  const live = (grantedAt: number): boolean =>
    periodStartFrom(grantedAt, GRANT_PERIODS, renewalDay, tz) > now
  let valid = now < creditPeriod(enteredAt, renewalDay, tz).end ? Math.max(0, balance) : 0
  const n = renewalsBetween(enteredAt, now, renewalDay, tz)
  for (let i = 1; i <= n; i++)
    if (live(periodStartFrom(enteredAt, i, renewalDay, tz))) valid += monthlyUsd
  return valid
}

/** The balance you entered is from before the last renewal: it no longer counts (enter it again). */
export function balanceStale(
  credit: Pick<CreditSettings, 'balance' | 'renewalDay' | 'rollsOver'>,
  now: number,
  tz: string
): boolean {
  return (
    !!credit.rollsOver &&
    !!credit.balance &&
    credit.balance.at < creditPeriod(now, credit.renewalDay, tz).start
  )
}

export function creditState(
  credit: Pick<CreditSettings, 'monthlyUsd' | 'renewalDay' | 'balance'> &
    Partial<Pick<CreditSettings, 'rollsOver'>>,
  now: number,
  tz: string,
  spentSince: SpentSince
): CreditState {
  const period = creditPeriod(now, credit.renewalDay, tz)
  const b = credit.balance
  const spent = Math.max(0, spentSince(period.start))
  // A credit that carries over (Google's monthly grants last 12 months): the
  // balance you entered, plus each renewal's grant since, less what was spent
  // since. A balance from an earlier period still counts.
  if (credit.rollsOver && b && b.at <= now) {
    const valid = validGrants(b.usd, b.at, now, credit.monthlyUsd, credit.renewalDay, tz)
    const remaining = valid - Math.max(0, spentSince(b.at))
    return creditOutcome(period, now, tz, remaining, remaining + spent, spent, true)
  }
  const anchored = !!b && b.at >= period.start && b.at < period.end && b.at <= now
  const remaining = anchored ? b!.usd - Math.max(0, spentSince(b!.at)) : credit.monthlyUsd - spent
  const startedWith = anchored ? remaining + spent : credit.monthlyUsd
  return creditOutcome(period, now, tz, remaining, startedWith, spent, anchored)
}

function creditOutcome(
  period: Range,
  now: number,
  tz: string,
  remaining: number,
  startedWith: number,
  spent: number,
  anchored: boolean
): CreditState {
  const gone = Math.max(1, daysGone(period, now, tz))
  const left = Math.max(0, calendarDays(period, tz) - daysGone(period, now, tz))
  const burnPerDay = spent / gone
  const projected = spent + burnPerDay * left
  const lasts = remaining - burnPerDay * left >= -1e-9
  const runsOutAt = lasts
    ? null
    : remaining <= 0 || burnPerDay <= 0
      ? now
      : Math.min(period.end, now + (remaining / burnPerDay) * 86_400_000)
  return {
    period,
    startedWith,
    spent,
    remaining,
    burnPerDay,
    projected,
    lasts,
    runsOutAt,
    fromBalance: anchored
  }
}

// ─── Budgets ─────────────────────────────────────────────────────────

/** One budget's state for the gate and the Billing page. */
export interface BudgetLine {
  /** 'overall', or a provider id. */
  scope: string
  /** "All providers", "OpenAI"… */
  label: string
  range: Range
  limitUsd: number
  /** Spent in the range (known prices). */
  spentUsd: number
  /** Held by requests under way. */
  reservedUsd: number
  hardStop: boolean
}

/** The warning level a share has reached (the highest of warnAt passed, or 0). */
export function warnLevel(share: number, warnAt: readonly number[]): number {
  let level = 0
  for (const w of warnAt) if (share * 100 >= w && w > level) level = w
  return level
}

/** A budget's line, or null when it's off. */
export function budgetLine(
  b: BudgetLimit,
  scope: string,
  label: string,
  range: Range,
  spentUsd: number,
  reservedUsd: number
): BudgetLine | null {
  if (!b.enabled) return null
  return { scope, label, range, limitUsd: b.usd, spentUsd, reservedUsd, hardStop: b.hardStop }
}

/** The range a provider's budget counts over: its credit's period when the credit is on, else the month. */
export function budgetRange(
  credit: Pick<CreditSettings, 'enabled' | 'renewalDay'> | undefined,
  now: number,
  tz: string
): Range {
  return credit?.enabled ? creditPeriod(now, credit.renewalDay, tz) : monthRange(now, tz)
}

// ─── What a credit covers, and what's billed to your card ────────────────

export interface CardCheck {
  /** The part of the estimate that would be billed to your card (USD). */
  cardUsd: number
  /** Why (for the confirm), and notes that don't ask (a credit about to run out). */
  notes: string[]
}

/**
 * The part of a request billed to your card, per provider:
 *  - a provider with its credit on: what the credit doesn't cover (by kind of
 *    spend), and what goes past the credit left, but only when you've said you
 *    have paid credits or auto-recharge (otherwise the provider refuses the
 *    request once the credit is used up: a note, not a charge);
 *  - a provider with no credit set up: all of it, except OpenAI, whose credit
 *    you may simply not have entered yet (nothing is assumed).
 */
export function cardCheck(
  estimate: Cost,
  spending: SpendingSettings,
  /** Credit left per provider (undefined: no credit set up). */
  remaining: Record<string, number | undefined>,
  label: (provider: string) => string = (p) => p
): CardCheck {
  const notes: string[] = []
  let cardUsd = 0
  const per = new Map<string, { usd: number; uncovered: number }>()
  for (const l of estimate.lines) {
    const p = l.model.provider
    const e = per.get(p) ?? { usd: 0, uncovered: 0 }
    const usd = l.usd ?? 0
    e.usd += usd
    const c = providerSpending(spending, p).credit
    if (c.enabled && !c.covers[l.category]) e.uncovered += usd
    per.set(p, e)
  }
  for (const [p, e] of per) {
    if (!(e.usd > 0)) continue
    const c = providerSpending(spending, p).credit
    const name = label(p)
    if (!c.enabled) {
      if (p === 'openai') continue
      cardUsd += e.usd
      notes.push(`${name} has no credit set up, so it’s billed to your card.`)
      continue
    }
    const left = Math.max(0, remaining[p] ?? c.monthlyUsd)
    const past = Math.max(0, e.usd - e.uncovered - left)
    if (c.paidFallback) {
      if (e.uncovered > 0) {
        cardUsd += e.uncovered
        notes.push(`Part of it isn’t covered by your ${name} credit: billed to your card.`)
      }
      if (past > 0) {
        cardUsd += past
        notes.push(
          `It goes past your ${name} credit (about $${left.toFixed(2)} left): the rest is billed to your card.`
        )
      }
    } else if (e.uncovered > 0 || past > 0)
      notes.push(
        e.uncovered > 0
          ? `Part of it isn’t covered by your ${name} credit; with no paid credits, ${name} may refuse it.`
          : `Your ${name} credit is about used up (about $${left.toFixed(2)} left); ${name} refuses requests once it’s gone.`
      )
  }
  return { cardUsd, notes }
}
