// What the app has spent (db/spend.ndjson): the daily cap (Phase 2), and
// monthly budgets and credits (Phase 5). Every finished request adds a row
// with its cost (per provider and per kind: chat, image, video); requests
// under way reserve their estimate, so several sessions running at once
// can't go past a cap or a budget together. Days, months and credit periods
// follow your time zone (Settings → Billing & budget; the PC's by default).
//
// Video (Phase 9b, approved 2026-11-28) isn't counted or held against the
// daily cap: it has its own monthly budget (spending.video), on top of the
// overall and provider budgets, which count it as usual.
//
// Batch (Phase 15, approved 2026-12-04) is the same: never counted or held
// against the daily cap, its own monthly budget (spending.batch), and the
// OpenAI and overall budgets count it. Its rows are marked `batch`.

import { join } from 'node:path'
import {
  budgetLine,
  budgetRange,
  cardCheck,
  creditState,
  dayKey,
  dayRange,
  monthRange,
  systemTimeZone,
  type BudgetLine,
  type CardCheck,
  type CreditState,
  type Range
} from '@shared/billing'
import { byCategory, byProvider, byProviderCategory } from '@shared/pricing'
import type { Cost } from '@shared/providers/types'
import { providerSpending, type CreditSettings, type SpendingSettings } from '@shared/types'
import { log } from '../core/logger'
import { appendNdjson, readNdjson } from '../core/ndjson'

/** Money held for a request under way. */
interface Held {
  usd: number
  /** Split by provider (absent: it counts against every provider). */
  by?: Record<string, number>
  /** A video's hold: not against the daily cap (the video budget has it). */
  video?: boolean
  /** A batch chunk's hold (Phase 15): not against the daily cap (the batch budget has it). */
  batch?: boolean
}

/** The kinds of spend a credit covers. */
export function coveredKinds(c: Pick<CreditSettings, 'covers'>): ('chat' | 'image' | 'video')[] {
  return (['chat', 'image', 'video'] as const).filter((k) => c.covers[k])
}

export interface SpendRow {
  at: number
  /** The calendar day it was written for (the PC's zone then; days are worked out from `at`). */
  day: string
  usd: number
  byProvider: Record<string, number>
  /** Per kind of spend (rows since Phase 5; older rows have none). */
  byCategory?: Record<'chat' | 'image' | 'video', number>
  /** Per provider and kind (what a credit covers is counted from it; older rows have none). */
  split?: Record<string, Partial<Record<'chat' | 'image' | 'video', number>>>
  sessionId: string
  messageId: string
  /** The request (journal id): each one counts once, even when it's picked up again. */
  jobId?: string
  /** Batch spending (Phase 15): its own budget, never the daily cap. */
  batch?: true
  estimated?: boolean
  /**
   * Providers some of whose usage had no price set (1.9.0): shown on the
   * Billing page only ("requests with no price set"), never counted in any
   * total or budget (`usd` is the known part, $0 when none). Older rows have
   * none.
   */
  unpriced?: string[]
}

/** Spend counted from somewhere else for a provider (OpenAI's Costs API): spent since `from`. */
export type OutsideSpend = (provider: string, from: number) => number | null

/** What the gate needs about spending, for one request. */
export interface SpendSnapshot {
  /** Spent today, and reserved by requests under way. */
  today: { spent: number; reserved: number }
  /** The budgets that are on (overall, and the providers this request uses). */
  budgets: BudgetLine[]
  /** Part of it billed to your card, and notes about credits. */
  card: CardCheck
}

export class SpendLedger {
  /** Every row (deduplicated by request), for days, months and credit periods. */
  private rows: SpendRow[] = []
  /** Held by requests under way, split by provider when known (else it counts for every provider). */
  private reserved = new Map<string, Held>()
  private counted = new Set<string>()
  /** Requests counted but not on disk yet (their write failed): written when they're settled again. */
  private unsaved = new Map<string, SpendRow>()
  /** Writes under way, by request: a second add for the same request waits and counts nothing. */
  private inflight = new Map<string, Promise<boolean>>()
  /** Spend from outside the app (OpenAI's Costs API) for credits (Phase 5). */
  outside: OutsideSpend | null = null
  /** Of the last outside number: what may be from before the period (the renewal's UTC day). */
  outsideUncertain: (() => number) | null = null

  constructor(
    readonly path: string,
    private readonly roots: () => readonly string[],
    private readonly now: () => number = Date.now,
    /** Budgets and credits (absent: the daily cap only, as in tests of it alone). */
    private readonly spending?: () => SpendingSettings
  ) {}

  static pathIn(dataDir: string): string {
    return join(dataDir, 'db', 'spend.ndjson')
  }

  /** The file is there but couldn't be read: today's spend isn't known. */
  unreadable = false

  /** The time zone days and months follow. */
  timeZone(): string {
    return this.spending?.().timeZone ?? systemTimeZone()
  }

  /** The calendar day (YYYY-MM-DD) of a time, in the billing time zone. */
  dayOf(t: number): string {
    return dayKey(t, this.timeZone())
  }

  async load(): Promise<void> {
    const { rows, unreadable } = await readNdjson<SpendRow>(this.path)
    this.unreadable = !!unreadable
    for (const r of rows)
      if (
        r &&
        typeof r.at === 'number' &&
        typeof r.usd === 'number' &&
        Number.isFinite(r.usd) &&
        Number.isFinite(r.at)
      ) {
        if (typeof r.jobId === 'string') {
          if (this.counted.has(r.jobId)) continue
          this.counted.add(r.jobId)
        }
        this.rows.push(r)
      }
  }

  /**
   * Held for one day only (a calendar day): paid work that may have been
   * charged, closed after a restart. It counts as reserved on that day.
   */
  private dayHolds = new Map<string, Held & { day: string; until?: number }>()

  /**
   * What's held right now (requests under way, and today's holds), in all or
   * for one provider. `kind`: only video holds, only batch holds, or neither
   * (`not-video`: what the daily cap counts).
   */
  heldNow(provider?: string, kind?: 'video' | 'batch' | 'not-video'): number {
    const day = this.dayOf(this.now())
    const part = (h: Held): number => {
      if (kind === 'video' && !h.video) return 0
      if (kind === 'batch' && !h.batch) return 0
      if (kind === 'not-video' && (h.video || h.batch)) return 0
      return provider === undefined ? h.usd : h.by ? (h.by[provider] ?? 0) : h.usd
    }
    let reserved = 0
    for (const v of this.reserved.values()) reserved += part(v)
    const now = this.now()
    for (const h of this.dayHolds.values())
      if (h.until !== undefined ? now < h.until : h.day === day) reserved += part(h)
    return reserved
  }

  /**
   * Today against the daily cap: spent (known prices) and held by requests
   * under way (and work that may have been charged), video and batch left
   * out (each has its own budget: approved 2026-11-28 and 2026-12-04).
   */
  today(): { spent: number; reserved: number } {
    const range = dayRange(this.now(), this.timeZone())
    return {
      spent:
        this.spentIn(range) - this.spentIn(range, undefined, ['video']) - this.batchSpentIn(range),
      reserved: this.heldNow(undefined, 'not-video')
    }
  }

  /** Batch spending in a range (Phase 15; its rows are whole batch chunks). */
  batchSpentIn(r: Range): number {
    let sum = 0
    for (const row of this.rows)
      if (row.batch && row.at >= r.start && row.at < r.end) sum += row.usd
    return sum
  }

  /** Today's video (its own line on the Billing page): spent, and held by clips under way. */
  todayVideo(): { spent: number; reserved: number } {
    return {
      spent: this.spentIn(dayRange(this.now(), this.timeZone()), undefined, ['video']),
      reserved: this.heldNow(undefined, 'video')
    }
  }

  /**
   * Spent in a range (all providers, or one; with `kinds`, only those kinds of
   * spend: rows from before the split count whole, as covered).
   */
  spentIn(r: Range, provider?: string, kinds?: readonly ('chat' | 'image' | 'video')[]): number {
    let sum = 0
    for (const row of this.rows) {
      if (row.at < r.start || row.at >= r.end) continue
      if (!provider) {
        // Only some kinds across providers: from the row's kinds (older rows had no video).
        if (kinds) for (const k of kinds) sum += row.byCategory?.[k] ?? 0
        else sum += row.usd
      } else if (kinds && row.split) {
        const p = row.split[provider]
        for (const k of kinds) sum += p?.[k] ?? 0
      } else sum += row.byProvider?.[provider] ?? 0
    }
    return sum
  }

  /**
   * Requests with usage that had no price set in a range, per provider
   * (1.9.0; the Billing page's line, display only).
   */
  unpricedIn(r: Range): Record<string, number> {
    const out: Record<string, number> = {}
    for (const row of this.rows)
      if (row.at >= r.start && row.at < r.end && Array.isArray(row.unpriced))
        for (const p of row.unpriced) if (typeof p === 'string') out[p] = (out[p] ?? 0) + 1
    return out
  }

  /** The rows in a range (the Billing page's breakdowns). */
  rowsIn(r: Range): SpendRow[] {
    return this.rows.filter((row) => row.at >= r.start && row.at < r.end)
  }

  /**
   * Hold `usd` for a request under way (`by`: its split by provider; `video`:
   * a video's, not against the daily cap).
   */
  reserve(
    key: string,
    usd: number,
    by?: Record<string, number>,
    video?: boolean,
    /** A batch chunk's (Phase 15): not against the daily cap. */
    batch?: boolean
  ): void {
    if (usd > 0)
      this.reserved.set(key, {
        usd,
        ...(by ? { by } : {}),
        ...(video ? { video } : {}),
        ...(batch ? { batch } : {})
      })
  }

  /** Hold `usd` against one day (work that may have been charged that day). */
  holdForDay(key: string, day: string, usd: number, by?: Record<string, number>): void {
    if (usd > 0) this.dayHolds.set(key, { day, usd, ...(by ? { by } : {}) })
  }

  /**
   * Hold `usd` until the end of the calendar month `at` is in (a video that
   * may have been charged, or is gone at Google: Phase 9b). It counts against
   * the month's budgets (never the daily cap) until then.
   */
  holdForMonth(key: string, at: number, usd: number, by?: Record<string, number>): void {
    if (usd > 0)
      this.dayHolds.set(key, {
        day: '',
        until: monthRange(at, this.timeZone()).end,
        usd,
        video: true,
        ...(by ? { by } : {})
      })
  }

  release(key: string): void {
    this.reserved.delete(key)
    this.dayHolds.delete(key)
  }

  // ─── Budgets and credits (Phase 5) ────────────────────────────────

  /**
   * A provider's credit now, or null when it isn't set up. Remaining credit
   * uses OpenAI's own (org-wide) number when there is one, since the credit
   * is shared by all your apps; otherwise the app's own record.
   */
  credit(
    provider: string
  ): (CreditState & { source: 'app' | 'outside'; uncertainUsd?: number }) | null {
    const s = this.spending?.()
    if (!s) return null
    const c = providerSpending(s, provider).credit
    if (!c.enabled) return null
    const now = this.now()
    const outside = this.outside
    // 'outside' when OpenAI's number was what the remaining credit came from.
    let fromOutside = false
    // Only what the credit covers comes off it (spend it doesn't cover is billed elsewhere).
    const kinds = coveredKinds(c)
    const spentSince = (from: number): number => {
      const o = outside?.(provider, from)
      if (o !== null && o !== undefined) {
        fromOutside = true
        return o
      }
      return this.spentIn({ start: from, end: now + 1 }, provider, kinds)
    }
    const state = creditState(c, now, this.timeZone(), spentSince)
    const uncertain = fromOutside ? (this.outsideUncertain?.() ?? 0) : 0
    return {
      ...state,
      source: fromOutside ? 'outside' : 'app',
      ...(uncertain > 0 ? { uncertainUsd: uncertain } : {})
    }
  }

  /** The budgets that are on, now: overall (calendar month), then each provider's. */
  budgets(providers?: readonly string[]): BudgetLine[] {
    const s = this.spending?.()
    if (!s) return []
    const now = this.now()
    const tz = this.timeZone()
    const held = this.heldNow()
    const out: BudgetLine[] = []
    const month = monthRange(now, tz)
    const overall = budgetLine(
      s.overall,
      'overall',
      'All providers',
      month,
      this.spentIn(month),
      held
    )
    if (overall) out.push(overall)
    for (const [id, ps] of Object.entries(s.providers)) {
      if (providers && !providers.includes(id)) continue
      const range = budgetRange(ps.credit, now, tz)
      const line = budgetLine(
        ps.budget,
        id,
        providerLabel(id),
        range,
        this.spentIn(range, id),
        this.heldNow(id)
      )
      if (line) out.push(line)
    }
    // Video from every provider, per calendar month (Phase 9b), after the others.
    const video = s.video
      ? budgetLine(
          s.video,
          'video',
          'Video',
          month,
          this.spentIn(month, undefined, ['video']),
          this.heldNow(undefined, 'video')
        )
      : null
    if (video) out.push(video)
    // Batch (Phase 15), per calendar month, last. Always on, always a hard
    // stop (only its amount changes; an older settings file's switch is ignored).
    const batch = s.batch
      ? budgetLine(
          { ...s.batch, enabled: true, hardStop: true },
          'batch',
          'Batch',
          month,
          this.batchSpentIn(month),
          this.heldNow(undefined, 'batch')
        )
      : null
    if (batch) out.push(batch)
    return out
  }

  /** What the gate needs for a request with this estimate. */
  snapshot(estimate: Cost): SpendSnapshot {
    const s = this.spending?.()
    const today = this.today()
    if (!s) return { today, budgets: [], card: { cardUsd: 0, notes: [] } }
    const providers = Object.keys(byProvider(estimate))
    const remaining: Record<string, number | undefined> = {}
    // The credit left now, less what requests under way for that provider hold
    // (two at once can't each count on the same credit).
    for (const p of providers) {
      const c = this.credit(p)
      remaining[p] = c ? c.remaining - this.heldNow(p) : undefined
    }
    return {
      today,
      budgets: this.budgets(providers),
      card: cardCheck(estimate, s, remaining, providerLabel)
    }
  }

  /**
   * A request finished: its cost counts (synced). False when that request
   * (by its journal id) was already counted: nothing is added again.
   * Throws when it can't be written: it still counts (it was spent), and
   * the caller keeps the request open so it's written when it's settled again.
   */
  /** This request's cost is in the record already. */
  hasCounted(jobId: string): boolean {
    return this.counted.has(jobId)
  }

  async add(
    cost: Cost,
    by: Record<string, number>,
    sessionId: string,
    messageId: string,
    jobId?: string,
    /** When it completed (a charge put right later still counts on that day). */
    at?: number,
    /** A batch chunk's (Phase 15): its own budget, never the daily cap. */
    batch?: boolean
  ): Promise<boolean> {
    if (jobId && this.counted.has(jobId)) return false
    const busy = jobId ? this.inflight.get(jobId) : undefined
    if (busy) {
      await busy.catch(() => undefined)
      return false
    }
    if (!jobId) return this.addRow(cost, by, sessionId, messageId, undefined, at)
    const run = this.addRow(cost, by, sessionId, messageId, jobId, at, batch)
    this.inflight.set(jobId, run)
    try {
      return await run
    } finally {
      this.inflight.delete(jobId)
    }
  }

  private async addRow(
    cost: Cost,
    by: Record<string, number>,
    sessionId: string,
    messageId: string,
    jobId?: string,
    when?: number,
    batch?: boolean
  ): Promise<boolean> {
    const again = jobId ? this.unsaved.get(jobId) : undefined
    if (again) return this.write(again, jobId)
    // Usage with no price set (1.9.0) is written down too, at its known part
    // ($0 when none), so the Billing page can say so: it changes no total.
    const unpriced = [
      ...new Set((cost.lines ?? []).filter((l) => l.usd === null).map((l) => l.model.provider))
    ]
    if (!(cost.usd > 0) && !unpriced.length) return true
    const at = when ?? this.now()
    const row: SpendRow = {
      at,
      day: this.dayOf(at),
      usd: cost.usd,
      byProvider: by,
      byCategory: byCategory(cost),
      split: byProviderCategory(cost),
      sessionId,
      messageId,
      ...(jobId ? { jobId } : {}),
      ...(cost.estimated ? { estimated: true } : {}),
      ...(batch ? { batch: true as const } : {}),
      ...(unpriced.length ? { unpriced } : {})
    }
    this.rows.push(row)
    return this.write(row, jobId)
  }

  private async write(row: SpendRow, jobId: string | undefined): Promise<boolean> {
    try {
      await appendNdjson(this.path, [row], this.roots(), true)
    } catch (err) {
      if (jobId) this.unsaved.set(jobId, row)
      log.warn(`Couldn’t record spending: ${(err as Error).message}`)
      throw err
    }
    if (jobId) {
      this.unsaved.delete(jobId)
      this.counted.add(jobId)
    }
    return true
  }
}

const LABELS: Record<string, string> = {
  openai: 'OpenAI',
  google: 'Google Gemini',
  anthropic: 'Anthropic',
  fakeco: 'Fakeco'
}

/** Names the built-in list doesn't have (custom endpoints, Phase 10a): set at startup. */
let moreLabels: (id: string) => string | undefined = () => undefined

export function setProviderLabels(fn: (id: string) => string | undefined): void {
  moreLabels = fn
}

/** A provider's name for messages ("OpenAI", "Google Gemini", a custom endpoint's name). */
export function providerLabel(id: string): string {
  return LABELS[id] ?? moreLabels(id) ?? id
}
