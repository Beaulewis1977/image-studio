// What the app has spent, per local calendar day (db/spend.ndjson), for the
// daily cap (Phase 2; Phase 5 adds monthly budgets and credits on top). Every
// finished request adds a row with its cost; requests under way reserve their
// estimate, so several sessions running at once can't go past the cap together.

import { join } from 'node:path'
import { localDay } from '@shared/dates'
import type { Cost } from '@shared/providers/types'
import { log } from '../core/logger'
import { appendNdjson, readNdjson } from '../core/ndjson'

export interface SpendRow {
  at: number
  day: string
  usd: number
  byProvider: Record<string, number>
  sessionId: string
  messageId: string
  /** The request (journal id): each one counts once, even when it's picked up again. */
  jobId?: string
  estimated?: boolean
}

export class SpendLedger {
  private byDay = new Map<string, number>()
  private reserved = new Map<string, number>()
  private counted = new Set<string>()
  /** Requests counted today but not on disk yet (their write failed): written when they're settled again. */
  private unsaved = new Map<string, SpendRow>()
  /** Writes under way, by request: a second add for the same request waits and counts nothing. */
  private inflight = new Map<string, Promise<boolean>>()

  constructor(
    readonly path: string,
    private readonly roots: () => readonly string[],
    private readonly now: () => number = Date.now
  ) {}

  static pathIn(dataDir: string): string {
    return join(dataDir, 'db', 'spend.ndjson')
  }

  /** The file is there but couldn't be read: today's spend isn't known. */
  unreadable = false

  async load(): Promise<void> {
    const { rows, unreadable } = await readNdjson<SpendRow>(this.path)
    this.unreadable = !!unreadable
    for (const r of rows)
      if (r && typeof r.day === 'string' && typeof r.usd === 'number' && Number.isFinite(r.usd)) {
        if (typeof r.jobId === 'string') {
          if (this.counted.has(r.jobId)) continue
          this.counted.add(r.jobId)
        }
        this.byDay.set(r.day, (this.byDay.get(r.day) ?? 0) + r.usd)
      }
  }

  /**
   * Held for one day only (local calendar day): paid work that may have been
   * charged, closed after a restart. It counts as reserved on that day.
   */
  private dayHolds = new Map<string, { day: string; usd: number }>()

  /** Spent today (known prices), plus what requests under way (and work that may have been charged) hold. */
  today(): { spent: number; reserved: number } {
    const day = localDay(this.now())
    let reserved = 0
    for (const v of this.reserved.values()) reserved += v
    for (const h of this.dayHolds.values()) if (h.day === day) reserved += h.usd
    return { spent: this.byDay.get(day) ?? 0, reserved }
  }

  reserve(key: string, usd: number): void {
    if (usd > 0) this.reserved.set(key, usd)
  }

  /** Hold `usd` against one day's cap (work that may have been charged that day). */
  holdForDay(key: string, day: string, usd: number): void {
    if (usd > 0) this.dayHolds.set(key, { day, usd })
  }

  release(key: string): void {
    this.reserved.delete(key)
    this.dayHolds.delete(key)
  }

  /**
   * A request finished: its cost counts for today (synced). False when that
   * request (by its journal id) was already counted: nothing is added again.
   * Throws when it can't be written: it still counts today (it was spent), and
   * the caller keeps the request open so it's written when it's settled again.
   */
  async add(
    cost: Cost,
    by: Record<string, number>,
    sessionId: string,
    messageId: string,
    jobId?: string,
    /** When it completed (a charge put right later still counts on that day). */
    at?: number
  ): Promise<boolean> {
    if (jobId && this.counted.has(jobId)) return false
    const busy = jobId ? this.inflight.get(jobId) : undefined
    if (busy) {
      await busy.catch(() => undefined)
      return false
    }
    if (!jobId) return this.addRow(cost, by, sessionId, messageId, undefined, at)
    const run = this.addRow(cost, by, sessionId, messageId, jobId, at)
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
    when?: number
  ): Promise<boolean> {
    const again = jobId ? this.unsaved.get(jobId) : undefined
    if (again) return this.write(again, jobId)
    if (!(cost.usd > 0)) return true
    const at = when ?? this.now()
    const row: SpendRow = {
      at,
      day: localDay(at),
      usd: cost.usd,
      byProvider: by,
      sessionId,
      messageId,
      ...(jobId ? { jobId } : {}),
      ...(cost.estimated ? { estimated: true } : {})
    }
    this.byDay.set(row.day, (this.byDay.get(row.day) ?? 0) + row.usd)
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
