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
  it('batch spend is listed per job, every job (never cut to 8), never among the chats; amounts unchanged (1.8.1)', async () => {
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
    // Ten chats that spent more than any batch job, and twelve small jobs.
    for (let i = 0; i < 10; i++)
      await ledger.add(cost(5 + i), { openai: 5 + i }, `s${i}`, `m${i}`, `j${i}`, now)
    const jobs: { id: string; name: string; trashed?: unknown; removed?: unknown }[] = []
    for (let i = 0; i < 12; i++) {
      const usd = 0.001 * (i + 1)
      await ledger.add(
        cost(usd),
        { openai: usd },
        `batch:job-${i}`,
        `c${i}`,
        `batch:c${i}`,
        now,
        true
      )
      jobs.push({
        id: `job-${i}`,
        name: `Job ${i}`,
        ...(i === 1 ? { trashed: { at: now, item: 't' } } : {}),
        ...(i === 2 ? { removed: { at: now } } : {})
      })
    }
    // One job with no record at all (it never happens since 1.8.1 keeps them; still named).
    await ledger.add(cost(0.5), { openai: 0.5 }, 'batch:lost', 'cx', 'batch:cx', now, true)
    const sessions = Array.from({ length: 10 }, (_, i) => ({
      id: `s${i}`,
      title: `Chat ${i}`,
      projectId: null,
      createdAt: 1,
      updatedAt: 1,
      messageCount: 1
    }))
    const sum = billingSummary({
      ledger,
      spending,
      sessions,
      projects: [],
      costs: null,
      now,
      batchJobs: jobs
    })
    // Chats only, the 8 that spent most.
    expect(sum.topSessions.map((t) => t.id)).toEqual([9, 8, 7, 6, 5, 4, 3, 2].map((i) => `s${i}`))
    // Every job with spend, most first, with its state.
    expect(sum.batchJobs).toHaveLength(13)
    expect(sum.batchJobs[0]).toEqual({
      id: 'lost',
      name: 'A job that’s gone',
      usd: 0.5,
      state: 'gone'
    })
    expect(sum.batchJobs.find((j) => j.id === 'job-1')).toEqual({
      id: 'job-1',
      name: 'Job 1',
      usd: 0.002,
      state: 'trashed'
    })
    expect(sum.batchJobs.find((j) => j.id === 'job-2')?.state).toBe('removed')
    expect(sum.batchJobs.find((j) => j.id === 'job-0')).toEqual({
      id: 'job-0',
      name: 'Job 0',
      usd: 0.001,
      state: 'shown'
    })
    // No amount changes: the month's total, the projects' "No project" line and the batch line.
    const batchSum = sum.batchJobs.reduce((n, j) => n + j.usd, 0)
    const chatSum = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14].reduce((n, x) => n + x, 0)
    expect(sum.totals.month).toBeCloseTo(chatSum + batchSum, 10)
    expect(sum.topProjects).toEqual([{ id: null, name: 'No project', usd: sum.totals.month }])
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

  it('usage with no price set (1.9.0): shown on Billing, never in a total; old files load as they are', async () => {
    dir = await makeTemp('bsum-unpriced')
    const now = startOfDay(2026, 12, 13, CHI) + 12 * 3_600_000
    const spending: SpendingSettings = { ...DEFAULT_SETTINGS.spending, timeZone: CHI }
    const path = SpendLedger.pathIn(dir)
    // A file as 1.8.4 wrote it (no unpriced field anywhere).
    await mkdir(dirname(path), { recursive: true })
    await appendFile(
      path,
      `${JSON.stringify({ at: now - 7_200_000, day: '2026-12-13', usd: 0.4, byProvider: { openai: 0.4 }, byCategory: { chat: 0.4, image: 0, video: 0 }, split: { openai: { chat: 0.4 } }, sessionId: 's1', messageId: 'm0', jobId: 'old' })}\n`
    )
    const ledger = new SpendLedger(
      path,
      () => [dir],
      () => now,
      () => spending
    )
    await ledger.load()
    expect(ledger.unreadable).toBe(false)
    expect(ledger.unpricedIn({ start: 0, end: now + 1 })).toEqual({})
    // A reply to a new model with no price: its usage has no price.
    const unknown: Cost = {
      lines: [
        {
          category: 'chat',
          model: { provider: 'openai', model: 'gpt-7-nova' },
          unit: 'input_token',
          quantity: 900,
          usd: null
        },
        {
          category: 'chat',
          model: { provider: 'openai', model: 'gpt-7-nova' },
          unit: 'output_token',
          quantity: 40,
          usd: null
        }
      ],
      usd: 0,
      unknown: true
    }
    expect(await ledger.add(unknown, { openai: 0 }, 's1', 'm1', 'j-unknown', now)).toBe(true)
    // Counted once: the same request again adds nothing.
    expect(await ledger.add(unknown, { openai: 0 }, 's1', 'm1', 'j-unknown', now)).toBe(false)
    const sum = billingSummary({
      ledger,
      spending,
      sessions: [
        {
          id: 's1',
          title: 'New model',
          projectId: null,
          createdAt: 0,
          updatedAt: 0,
          messageCount: 2
        }
      ],
      projects: [],
      costs: null,
      now
    })
    expect(sum.totals.unpriced).toEqual({ openai: 1 })
    expect(sum.totals.month).toBeCloseTo(0.4, 9)
    expect(sum.totals.byProvider).toEqual({ openai: 0.4 })
    expect(ledger.today().spent).toBeCloseTo(0.4, 9)
    // Read again from the file: the same.
    const again = new SpendLedger(
      path,
      () => [dir],
      () => now,
      () => spending
    )
    await again.load()
    expect(again.unreadable).toBe(false)
    expect(again.unpricedIn({ start: 0, end: now + 1 })).toEqual({ openai: 1 })
    expect(again.today().spent).toBeCloseTo(0.4, 9)
  })
})
