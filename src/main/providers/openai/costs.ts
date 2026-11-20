// OpenAI's Costs API (Phase 5), read-only with your optional Admin key:
// GET https://api.openai.com/v1/organization/costs (day buckets, UTC days in
// the docs' example; `amount.value` in USD; paged with `next_page`).
// Reference, checked 2026-11-20:
// https://developers.openai.com/api/reference/resources/admin.md ("Costs").
//
//  - Org-wide spend for your credit: the credit is shared by every app and
//    key in the linked organization, so remaining credit uses OpenAI's number
//    when there is one (plus what this app spent after it was fetched).
//  - Optionally Image Studio's own project (`project_ids`), shown next to the
//    app's own record on the Billing page. Budgets use the app's own record.
//  - The docs don't say how soon spend shows up, or whether credits are taken
//    off `amount`: the Billing page says when it was fetched.
//  - The client sends the Admin key to this one GET path only (client.ts).

import type { CostBucket, CostsFetch, CostsStatus } from '@shared/api'
import type { ErrorInfo } from '@shared/providers/types'
import { creditPeriod, monthRange, systemTimeZone } from '@shared/billing'
import { toErrorInfo } from '@shared/errors'
import { providerSpending, type SpendingSettings } from '@shared/types'
import { JsonStore } from '../../core/json-store'
import { log } from '../../core/logger'
import { coveredKinds, type SpendLedger } from '../../chat/spend'
import type { OpenAIClient } from './client'

interface CacheFile {
  org: CostsFetch | null
  project: CostsFetch | null
}

const DAY = 86_400_000
export const utcDayStart = (t: number): number => Math.floor(t / DAY) * DAY

interface ApiBucket {
  start_time?: number
  end_time?: number
  results?: { amount?: { value?: number; currency?: string } }[]
}
interface ApiPage {
  data?: ApiBucket[]
  has_more?: boolean
  next_page?: string | null
}

/** Day buckets from `from` (a UTC midnight) to now, every page (at most 10). */
export async function fetchCostBuckets(
  client: OpenAIClient,
  from: number,
  to: number,
  projectId: string | null,
  signal?: AbortSignal
): Promise<CostBucket[]> {
  const out: CostBucket[] = []
  let page: string | null | undefined
  for (let i = 0; i < 10; i++) {
    const query: [string, string][] = [
      ['start_time', String(Math.floor(from / 1000))],
      ['end_time', String(Math.ceil(to / 1000))],
      ['bucket_width', '1d'],
      ['limit', '180']
    ]
    if (projectId) query.push(['project_ids', projectId])
    if (page) query.push(['page', page])
    const res = await client.request<ApiPage>('GET', '/organization/costs', {
      key: 'admin',
      query,
      ...(signal ? { signal } : {})
    })
    for (const b of res.data ?? []) {
      if (typeof b.start_time !== 'number') continue
      let usd = 0
      for (const r of b.results ?? []) {
        const v = r.amount?.value
        if (typeof v === 'number' && Number.isFinite(v) && (r.amount?.currency ?? 'usd') === 'usd')
          usd += v
      }
      out.push({
        start: b.start_time * 1000,
        end: (b.end_time ?? b.start_time + 86_400) * 1000,
        usd
      })
    }
    if (!res.has_more || !res.next_page) break
    page = res.next_page
  }
  return out.sort((a, b) => a.start - b.start)
}

export class CostsService {
  private readonly store: JsonStore<CacheFile>
  private error: ErrorInfo | null = null
  private refreshing: Promise<CostsStatus> | null = null
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly o: {
      path: string
      roots: readonly string[]
      client: () => OpenAIClient
      hasAdminKey: () => boolean
      ledger: SpendLedger
      spending: () => SpendingSettings
      now?: () => number
    }
  ) {
    this.store = new JsonStore<CacheFile>(o.path, o.roots, () => ({ org: null, project: null }))
  }

  private now(): number {
    return this.o.now?.() ?? Date.now()
  }

  async load(): Promise<void> {
    await this.store.load()
    this.o.ledger.outside = (provider, from) => this.spentSince(provider, from)
    this.o.ledger.outsideUncertain = () => this.uncertain
  }

  /** Read at start, then once an hour, while a credit or a budget is on (and an Admin key is saved). */
  start(): void {
    this.stop()
    const tick = (): void => {
      const s = this.o.spending()
      const on = providerSpending(s, 'openai').credit.enabled || s.overall.enabled
      if (on && this.o.hasAdminKey()) void this.refresh().catch(() => undefined)
    }
    tick()
    this.timer = setInterval(tick, 3_600_000)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  status(): CostsStatus {
    const v = this.store.value
    return {
      available: this.o.hasAdminKey(),
      org: v.org,
      project: v.project,
      error: this.error,
      refreshing: !!this.refreshing
    }
  }

  /** What OpenAI says the org spent this credit period (or this month), and Image Studio's project. */
  refresh(): Promise<CostsStatus> {
    if (this.refreshing) return this.refreshing
    const run = (async (): Promise<CostsStatus> => {
      if (!this.o.hasAdminKey()) return this.status()
      const s = this.o.spending()
      const tz = s.timeZone ?? systemTimeZone()
      const now = this.now()
      const openai = providerSpending(s, 'openai')
      const range = openai.credit.enabled
        ? creditPeriod(now, openai.credit.renewalDay, tz)
        : monthRange(now, tz)
      const from = utcDayStart(Math.min(range.start, openai.credit.balance?.at ?? range.start))
      try {
        const org: CostsFetch = {
          fetchedAt: now,
          from,
          projectId: null,
          buckets: await fetchCostBuckets(this.o.client(), from, now, null)
        }
        const project: CostsFetch | null = openai.costsProjectId
          ? {
              fetchedAt: now,
              from,
              projectId: openai.costsProjectId,
              buckets: await fetchCostBuckets(this.o.client(), from, now, openai.costsProjectId)
            }
          : null
        this.store.set({ org, project })
        this.error = null
      } catch (err) {
        this.error = toErrorInfo(err, 'Couldn’t read OpenAI’s costs')
        log.warn(`Costs API: ${this.error.title}`)
      }
      return this.status()
    })()
    this.refreshing = run
    return run.finally(() => {
      this.refreshing = null
    })
  }

  /**
   * Of the last credit worked out from OpenAI's numbers: other apps' spend on
   * the renewal's UTC day, which may be from before the renewal (counted in).
   */
  uncertain = 0

  /** What OpenAI reported for one UTC day (today's, for "Match my balance"). */
  reportedForDay(t: number): number | undefined {
    const org = this.store.value.org
    if (!org) return undefined
    const day = utcDayStart(t)
    return org.buckets.filter((b) => utcDayStart(b.start) === day).reduce((s, b) => s + b.usd, 0)
  }

  /**
   * What came off the credit since `from` (null when OpenAI's numbers haven't
   * been read for that time): this app's own spend from its record (exact,
   * only the kinds the credit covers), plus other apps' spend from OpenAI's
   * numbers (othersSince).
   */
  spentSince(provider: string, from: number): number | null {
    if (provider !== 'openai') return null
    const org = this.store.value.org
    if (!org || from < org.from) return null
    const balance = providerSpending(this.o.spending(), 'openai').credit.balance
    const anchored = !!balance && balance.at === from && balance.openaiDayUsd !== undefined
    // After OpenAI's number was read, and not a balance matched against it: the app's record.
    if (from > org.fetchedAt && !anchored) return null
    const credit = providerSpending(this.o.spending(), 'openai').credit
    const kinds = coveredKinds(credit)
    const now = this.now()
    // This app's own spend is known exactly (its record): only what the credit
    // covers, from `from` to now, reported by OpenAI yet or not.
    const own = this.o.ledger.spentIn({ start: from, end: now + 1 }, 'openai', kinds)
    return own + this.othersSince(from, anchored ? balance.openaiDayUsd! : undefined)
  }

  /**
   * Other apps' and keys' spend in the organization since `from`, from
   * OpenAI's day buckets (counted as covered by the credit: their kinds
   * aren't known):
   *  - with Image Studio's own project read: each day's org total less the
   *    project's (exact);
   *  - otherwise, for days OpenAI may not have caught up on (the read's UTC
   *    day and the one before), the whole org total (this app's own spend
   *    may be in it too: counted twice until it's a day old, the safe side);
   *    for older days, the org total less this app's own spend that day;
   *  - the UTC day `from` falls in: after a balance you matched, only what
   *    was reported since; after a renewal (local midnight is mid-UTC-day),
   *    all of it, with that amount kept in `uncertain` for the Billing page.
   */
  private othersSince(from: number, matchedDayUsd: number | undefined): number {
    this.uncertain = 0
    const v = this.store.value
    const org = v.org!
    const projectId = providerSpending(this.o.spending(), 'openai').costsProjectId
    const project = v.project && v.project.projectId === projectId && projectId ? v.project : null
    const day0 = utcDayStart(from)
    const recent = utcDayStart(org.fetchedAt) - DAY
    const ownDay = (d: number): number =>
      this.o.ledger.spentIn({ start: d, end: d + DAY }, 'openai')
    let sum = 0
    for (const b of org.buckets) {
      if (b.start < day0) continue
      let others: number
      if (project) {
        const mine = project.buckets
          .filter((p) => p.start === b.start)
          .reduce((s, p) => s + p.usd, 0)
        others = Math.max(0, b.usd - mine)
      } else if (b.start >= recent) others = b.usd
      else others = Math.max(0, b.usd - ownDay(b.start))
      if (b.start === day0 && (matchedDayUsd !== undefined || from > day0)) {
        // This app's own spend that day before `from` (before the renewal, or
        // before you matched your balance) is known exactly: it never comes off.
        const ownBefore = this.o.ledger.spentIn({ start: day0, end: from }, 'openai')
        // This app's own spend that day since `from`: counted exactly already.
        const ownAfter = this.o.ledger.spentIn({ start: from, end: day0 + DAY }, 'openai')
        if (matchedDayUsd !== undefined) {
          // The day you matched your balance: what OpenAI had reported then is
          // in the balance. What it reported since is new, except this app's
          // own charges from before the match that it reported late (at least
          // what it hadn't reported then).
          const lateOwn = Math.max(0, ownBefore - matchedDayUsd)
          others = Math.max(0, b.usd - matchedDayUsd - lateOwn)
        } else others = Math.max(0, b.usd - ownBefore)
        // Settled: this app's own spend since `from` is in the report (counted already).
        if (b.start < recent) others = Math.max(0, others - ownAfter)
        // Other apps' part of that day: OpenAI's day buckets can't say if it
        // was before or after the renewal or the match (an old charge can be
        // reported late). It counts (the safe side), and the Billing page says
        // how much may be from before; Match my balance makes it exact.
        this.uncertain = others
      }
      sum += others
    }
    return sum
  }

  async flush(): Promise<void> {
    await this.store.flush()
  }
}
