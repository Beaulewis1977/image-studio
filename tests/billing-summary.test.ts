// The Billing page's numbers (Phase 5) from the app's own record: this month
// by day (in your time zone), the 12 months, per provider and per kind
// (older rows "not split"), and the projects and chats that spent most, a
// moved chat counted under its current project.

import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startOfDay } from '../src/shared/billing'
import type { Cost } from '../src/shared/providers/types'
import { DEFAULT_SETTINGS, type SpendingSettings } from '../src/shared/types'
import { SpendLedger } from '../src/main/chat/spend'
import { billingSummary } from '../src/main/billing-summary'
import { makeTemp, removeTemp } from './helpers'

const CHI = 'America/Chicago'
let dir = ''
afterEach(async () => {
  if (dir) await removeTemp(dir)
  dir = ''
})

const cost = (usd: number, category: 'chat' | 'image' = 'image'): Cost => ({
  lines: [{ category, model: { provider: 'openai', model: 'm' }, unit: 'image', quantity: 1, usd }],
  usd,
  unknown: false
})

describe('the Billing summary', () => {
  it('this month by day, per kind, top chats and projects (by their current project)', async () => {
    dir = await makeTemp('bsum')
    const now = startOfDay(2026, 11, 20, CHI) + 12 * 3_600_000
    const spending: SpendingSettings = { ...DEFAULT_SETTINGS.spending, timeZone: CHI }
    const path = SpendLedger.pathIn(dir)
    // A row written before 0.5.0 (no split by kind), on Nov 2 local time.
    await mkdir(dirname(path), { recursive: true })
    const old = startOfDay(2026, 11, 2, CHI) + 3_600_000
    await appendFile(
      path,
      `${JSON.stringify({ at: old, day: '2026-11-02', usd: 0.5, byProvider: { openai: 0.5 }, sessionId: 's2', messageId: 'm0' })}\n`
    )
    const ledger = new SpendLedger(
      path,
      () => [dir],
      () => now,
      () => spending
    )
    await ledger.load()
    await ledger.add(cost(2), { openai: 2 }, 's1', 'm1', 'j1', now - 3_600_000)
    await ledger.add(cost(0.25, 'chat'), { openai: 0.25 }, 's2', 'm2', 'j2', now)
    // Last month: not in this month's totals, in the 12 months.
    await ledger.add(cost(9), { openai: 9 }, 's1', 'm3', 'j3', startOfDay(2026, 10, 15, CHI))
    const sum = billingSummary({
      ledger,
      spending,
      sessions: [
        { id: 's1', title: 'Mascot', projectId: 'p1', createdAt: 0, updatedAt: 0, messageCount: 1 },
        { id: 's2', title: 'Moved', projectId: 'p2', createdAt: 0, updatedAt: 0, messageCount: 1 }
      ],
      projects: [
        { id: 'p1', name: 'Brand', order: 0, createdAt: 0, updatedAt: 0 },
        { id: 'p2', name: 'Book', order: 1, createdAt: 0, updatedAt: 0 }
      ],
      costs: null,
      now
    })
    expect(sum.timeZone).toBe(CHI)
    expect(sum.totals.month).toBeCloseTo(2.75, 9)
    expect(sum.totals.today).toBeCloseTo(2.25, 9)
    expect(sum.totals.byCategory).toEqual({ chat: 0.25, image: 2, video: 0, unsplit: 0.5 })
    expect(sum.days).toHaveLength(20)
    expect(sum.days[1]).toEqual({ day: '2026-11-02', usd: 0.5 })
    expect(sum.days[19].usd).toBeCloseTo(2.25, 9)
    expect(sum.months).toHaveLength(12)
    expect(sum.months.at(-1)).toMatchObject({ month: '2026-11' })
    expect(sum.months.at(-2)).toEqual({ month: '2026-10', usd: 9 })
    expect(sum.topSessions.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(sum.topProjects).toEqual([
      { id: 'p1', name: 'Brand', usd: 2 },
      { id: 'p2', name: 'Book', usd: 0.75 }
    ])
    expect(sum.credits).toEqual([])
    // Only the video and batch budgets, which are on by default (Phases 9b and 15).
    expect(sum.budgets.map((b) => b.scope)).toEqual(['video', 'batch'])
  })
  it('a batch job’s spend shows as “Batch: <job name>”, never as a chat in the Trash', async () => {
    dir = await makeTemp('bsum')
    const now = startOfDay(2026, 11, 20, CHI) + 12 * 3_600_000
    const spending: SpendingSettings = { ...DEFAULT_SETTINGS.spending, timeZone: CHI }
    const ledger = new SpendLedger(
      SpendLedger.pathIn(dir),
      () => [dir],
      () => now,
      () => spending
    )
    await ledger.load()
    await ledger.add(cost(3), { openai: 3 }, 'batch:job-1', 'c1', 'batch:c1', now, true)
    await ledger.add(cost(1), { openai: 1 }, 'batch:job-2', 'c2', 'batch:c2', now, true)
    const sum = billingSummary({
      ledger,
      spending,
      sessions: [],
      projects: [],
      costs: null,
      now,
      batchJobs: [{ id: 'job-1', name: 'Recipe test A' }]
    })
    expect(sum.topSessions).toEqual([
      { id: 'batch:job-1', title: 'Batch: Recipe test A', projectId: null, usd: 3, gone: true },
      { id: 'batch:job-2', title: 'Batch: a job that’s gone', projectId: null, usd: 1, gone: true }
    ])
  })

  it('Image Studio’s OpenAI project: the credit period (no OpenAI budget needed) and the app’s own number for it', async () => {
    dir = await makeTemp('bsum-proj')
    const now = startOfDay(2026, 11, 20, CHI) + 12 * 3_600_000
    const spending: SpendingSettings = {
      ...DEFAULT_SETTINGS.spending,
      timeZone: CHI,
      overall: { enabled: true, usd: 100, hardStop: false },
      providers: {
        openai: {
          ...DEFAULT_SETTINGS.spending.providers.openai,
          credit: {
            ...DEFAULT_SETTINGS.spending.providers.openai.credit,
            enabled: true,
            renewalDay: 15
          },
          costsProjectId: 'proj_studio'
        }
      }
    }
    const ledger = new SpendLedger(
      SpendLedger.pathIn(dir),
      () => [dir],
      () => now,
      () => spending
    )
    await ledger.load()
    await ledger.add(cost(3), { openai: 3 }, 's1', 'm1', 'j1', startOfDay(2026, 11, 16, CHI))
    await ledger.add(cost(9), { openai: 9 }, 's1', 'm2', 'j2', startOfDay(2026, 11, 10, CHI)) // last period
    const DAY = 86_400_000
    const day = (t: number) => Math.floor(t / DAY) * DAY
    const bucket = (t: number, usd: number) => ({ start: day(t), end: day(t) + DAY, usd })
    const status = {
      available: true,
      org: null,
      project: {
        fetchedAt: now,
        from: 0,
        projectId: 'proj_studio',
        buckets: [
          bucket(startOfDay(2026, 11, 10, CHI), 9),
          bucket(startOfDay(2026, 11, 16, CHI), 3.2)
        ]
      },
      error: null,
      refreshing: false
    }
    const sum = billingSummary({
      ledger,
      spending,
      sessions: [],
      projects: [],
      costs: { status: () => status, refresh: async () => status, reportedForDay: () => undefined },
      now
    })
    expect(sum.budgets.map((b) => b.scope)).toEqual(['overall', 'video', 'batch'])
    expect(sum.projectSince).toBe(day(startOfDay(2026, 11, 15, CHI)))
    expect(sum.projectReported).toBeCloseTo(3.2, 9)
    expect(sum.projectLocal).toBe(3)
  })
})
