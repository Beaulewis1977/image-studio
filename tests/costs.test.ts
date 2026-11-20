// OpenAI's Costs API (Phase 5), against the fake server only: the Admin key
// goes to GET /organization/costs and nowhere else; day buckets are summed
// (USD), paged, and filtered by Image Studio's project; remaining credit
// uses OpenAI's org-wide number (plus what the app spent after it was read),
// budgets keep the app's own record; "Match my balance" doesn't count the
// part of the day already in the balance twice; a failed read keeps the
// older numbers. No real API.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { creditPeriod, startOfDay } from '../src/shared/billing'
import type { Cost } from '../src/shared/providers/types'
import {
  DEFAULT_PROVIDER_SPENDING,
  DEFAULT_SETTINGS,
  type SpendingSettings
} from '../src/shared/types'
import { SpendLedger } from '../src/main/chat/spend'
import { checkApiBase } from '../src/main/core/net-guard'
import { createFetcher } from '../src/main/net/http'
import { OpenAIClient } from '../src/main/providers/openai/client'
import { CostsService, fetchCostBuckets, utcDayStart } from '../src/main/providers/openai/costs'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'
import { makeTemp, removeTemp } from './helpers'

const CHI = 'America/Chicago'
const DAY = 86_400_000
const ADMIN = 'sk-admin-testtesttesttest01'

let fake: FakeOpenAI
let dir: string
let keys: { api: string | null; admin: string | null }
const client = (): OpenAIClient =>
  new OpenAIClient({
    base: checkApiBase(fake.base, true),
    fetcher: createFetcher(fetch),
    getKey: async (k) => keys[k]
  })

beforeEach(async () => {
  fake = await startFakeOpenAI()
  dir = await makeTemp('costs')
  keys = { api: 'sk-fake-ok-costtestcosttest01', admin: ADMIN }
})
/** Every Costs service made, flushed before the folder goes (its cache is written after a read). */
const made: CostsService[] = []
afterEach(async () => {
  await Promise.all(made.splice(0).map((c) => c.flush().catch(() => undefined)))
  await fake.close()
  await removeTemp(dir)
})

const cost = (usd: number): Cost => ({
  lines: [
    {
      category: 'image',
      model: { provider: 'openai', model: 'm' },
      unit: 'image',
      quantity: 1,
      usd
    }
  ],
  usd,
  unknown: false
})

describe('reading the Costs API', () => {
  it('only with the Admin key, only GET /organization/costs; buckets summed in USD', async () => {
    const d0 = Date.UTC(2026, 10, 18) / 1000
    fake.costs.push(
      { day: d0, usd: 1.25 },
      { day: d0 + 3600, usd: 0.75 },
      { day: d0 + 86_400, usd: 2 }
    )
    const b = await fetchCostBuckets(client(), d0 * 1000, (d0 + 3 * 86_400) * 1000, null)
    expect(b.map((x) => x.usd)).toEqual([2, 2, 0])
    expect(b[0].start).toBe(d0 * 1000)
    const call = fake.calls.at(-1)!
    expect(call).toMatchObject({ method: 'GET', path: '/v1/organization/costs', authorized: true })
    // The Admin key is never used for anything else, and the API key never for costs.
    await expect(client().request('GET', '/models', { key: 'admin' })).rejects.toThrow(
      /only used to read costs/
    )
    await expect(client().request('GET', '/organization/costs', { key: 'api' })).rejects.toThrow(
      /Admin key/
    )
    // The fake refuses an Admin key on other endpoints, as the real API does.
    const r = await fetch(`${fake.base}/models`, { headers: { Authorization: `Bearer ${ADMIN}` } })
    expect(r.status).toBe(401)
  })
  it('pages until has_more is false; filters by Image Studio’s project', async () => {
    const from = Date.UTC(2026, 0, 1)
    const to = from + 200 * DAY // more than one page (180 buckets)
    fake.costs.push(
      { day: from / 1000, usd: 1, projectId: 'proj_studio' },
      { day: from / 1000 + 190 * 86_400, usd: 4, projectId: 'proj_other' }
    )
    const all = await fetchCostBuckets(client(), from, to, null)
    expect(all).toHaveLength(200)
    expect(all.reduce((s, b) => s + b.usd, 0)).toBe(5)
    expect(fake.calls.filter((c) => c.path === '/v1/organization/costs')).toHaveLength(2)
    const mine = await fetchCostBuckets(client(), from, to, 'proj_studio')
    expect(mine.reduce((s, b) => s + b.usd, 0)).toBe(1)
  })
  it('no Admin key: a clear error, nothing sent', async () => {
    keys.admin = null
    const before = fake.calls.length
    await expect(fetchCostBuckets(client(), 0, DAY, null)).rejects.toThrow(/Admin key/)
    expect(fake.calls.length).toBe(before)
  })
})

describe('the credit with OpenAI’s numbers', () => {
  const NOW = Date.parse('2026-11-20T18:00:00Z')
  let now = NOW
  let spending: SpendingSettings
  const setup = async (): Promise<{ ledger: SpendLedger; costs: CostsService }> => {
    const ledger = new SpendLedger(
      SpendLedger.pathIn(dir),
      () => [dir],
      () => now,
      () => spending
    )
    await ledger.load()
    const costs = new CostsService({
      path: `${dir}/costs-cache.json`,
      roots: [dir],
      client,
      hasAdminKey: () => !!keys.admin,
      ledger,
      spending: () => spending,
      now: () => now
    })
    await costs.load()
    made.push(costs)
    return { ledger, costs }
  }
  beforeEach(() => {
    now = NOW
    spending = {
      ...DEFAULT_SETTINGS.spending,
      timeZone: CHI,
      providers: {
        openai: {
          ...DEFAULT_PROVIDER_SPENDING,
          budget: { enabled: true, usd: 50, hardStop: false },
          credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, renewalDay: 15 }
        }
      }
    }
  })

  it('remaining credit uses the org-wide number; the budget keeps the app’s own record', async () => {
    const { ledger, costs } = await setup()
    await ledger.add(cost(1), { openai: 1 }, 's', 'm', 'j1', now - 3600_000)
    expect(ledger.credit('openai')).toMatchObject({ remaining: 99, source: 'app' })
    const start = creditPeriod(now, 15, CHI).start
    // Other apps spent too: OpenAI reports $12 this period (incl. the app's $1).
    fake.costs.push(
      { day: Math.floor(start / 1000), usd: 5 },
      { day: Math.floor(now / 1000), usd: 7 }
    )
    const st = await costs.refresh()
    expect(st.error).toBeNull()
    expect(st.org?.from).toBe(utcDayStart(start))
    // The app's own $1 is exact. Other apps, from OpenAI's day buckets: the
    // renewal's UTC day ($5) counts whole, since the buckets can't say if it was
    // before or after the renewal (the safe side, shown as uncertain); today's
    // $7 counts whole too (OpenAI may not have caught up, so the app's own $1
    // in it is counted twice for now: the safe side).
    expect(ledger.credit('openai')).toMatchObject({ source: 'outside', uncertainUsd: 5 })
    expect(ledger.credit('openai')!.remaining).toBeCloseTo(100 - 1 - 5 - 7, 9)
    // Spent by the app after OpenAI's number was read: added on top.
    await ledger.add(cost(0.5), { openai: 0.5 }, 's', 'm', 'j2', now)
    expect(ledger.credit('openai')!.remaining).toBeCloseTo(100 - 1.5 - 5 - 7, 9)
    expect(ledger.budgets(['openai']).find((b) => b.scope === 'openai')?.spentUsd).toBe(1.5)
  })

  it('an hour after OpenAI’s number was read, the credit still comes from it (plus the app’s spend since)', async () => {
    const { ledger, costs } = await setup()
    fake.costs.push({ day: Math.floor(now / 1000), usd: 6 })
    await costs.refresh()
    now += 3_600_000
    await ledger.add(cost(1), { openai: 1 }, 's', 'm', 'j9', now - 60_000)
    expect(ledger.credit('openai')).toMatchObject({ remaining: 93, source: 'outside' })
  })

  it('Match my balance: the part of today already in the balance isn’t counted twice', async () => {
    const { ledger, costs } = await setup()
    fake.costs.push({ day: Math.floor(now / 1000), usd: 3 }) // today so far, per OpenAI
    await costs.refresh()
    const day = costs.reportedForDay(now)
    expect(day).toBe(3)
    spending.providers.openai.credit.balance = { usd: 34.91, at: now, openaiDayUsd: day }
    expect(ledger.credit('openai')).toMatchObject({ remaining: 34.91, fromBalance: true })
    // Later today OpenAI reports $5 for the day: $2 came after the balance.
    fake.costs[0].usd = 5
    await costs.refresh()
    expect(ledger.credit('openai')!.remaining).toBeCloseTo(32.91, 9)
  })

  it('a failed read keeps the older numbers (and says so); with no read the app’s record is used', async () => {
    const { ledger, costs } = await setup()
    expect(costs.spentSince('openai', now - DAY)).toBeNull()
    fake.costs.push({ day: Math.floor(now / 1000), usd: 2 })
    await costs.refresh()
    keys.admin = 'sk-fake-invalid_key-xxxxxxxxxxxx' // rejected by the fake (not an Admin key)
    const st = await costs.refresh()
    expect(st.error).toBeTruthy()
    expect(JSON.stringify(st)).not.toContain('sk-fake-invalid_key')
    expect(st.org?.buckets.some((b) => b.usd === 2)).toBe(true)
    expect(ledger.credit('openai')?.source).toBe('outside')
    // Not OpenAI: never from outside.
    expect(costs.spentSince('fakeco', now)).toBeNull()
    // A balance entered after the last read (and not matched against it): the app's record.
    spending.providers.openai.credit.balance = { usd: 10, at: now + 1 }
    expect(costs.spentSince('openai', now + 1)).toBeNull()
  })

  it('the cache survives a restart', async () => {
    const a = await setup()
    fake.costs.push({ day: Math.floor(startOfDay(2026, 11, 16, CHI) / 1000), usd: 4 })
    await a.costs.refresh()
    await a.costs.flush()
    const b = await setup()
    expect(b.costs.status().org?.buckets.reduce((s, x) => s + x.usd, 0)).toBe(4)
    expect(b.ledger.credit('openai')).toMatchObject({ remaining: 96, source: 'outside' })
  })
})
