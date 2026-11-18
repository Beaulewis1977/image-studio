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
  estimated?: boolean
}

export class SpendLedger {
  private byDay = new Map<string, number>()
  private reserved = new Map<string, number>()

  constructor(
    readonly path: string,
    private readonly roots: () => readonly string[],
    private readonly now: () => number = Date.now
  ) {}

  static pathIn(dataDir: string): string {
    return join(dataDir, 'db', 'spend.ndjson')
  }

  async load(): Promise<void> {
    const { rows } = await readNdjson<SpendRow>(this.path)
    for (const r of rows)
      if (r && typeof r.day === 'string' && typeof r.usd === 'number' && Number.isFinite(r.usd))
        this.byDay.set(r.day, (this.byDay.get(r.day) ?? 0) + r.usd)
  }

  /** Spent today (known prices), plus what requests under way have reserved. */
  today(): { spent: number; reserved: number } {
    const day = localDay(this.now())
    let reserved = 0
    for (const v of this.reserved.values()) reserved += v
    return { spent: this.byDay.get(day) ?? 0, reserved }
  }

  reserve(key: string, usd: number): void {
    if (usd > 0) this.reserved.set(key, usd)
  }

  release(key: string): void {
    this.reserved.delete(key)
  }

  /** A request finished: its cost counts for today (synced). */
  async add(
    cost: Cost,
    by: Record<string, number>,
    sessionId: string,
    messageId: string
  ): Promise<void> {
    if (!(cost.usd > 0)) return
    const at = this.now()
    const row: SpendRow = {
      at,
      day: localDay(at),
      usd: cost.usd,
      byProvider: by,
      sessionId,
      messageId,
      ...(cost.estimated ? { estimated: true } : {})
    }
    this.byDay.set(row.day, (this.byDay.get(row.day) ?? 0) + row.usd)
    await appendNdjson(this.path, [row], this.roots(), true).catch((err: unknown) =>
      log.warn(`Couldn’t record spending: ${(err as Error).message}`)
    )
  }
}
