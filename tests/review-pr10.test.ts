// Review of PR #10 (Phase 5): the money paths.
//  1. An OK covers the reasons it was shown: a budget hard stop reached while
//     a message waited for "billed to card" asks again (Send anyway).
//  2. Requests under way hold their provider's credit: two at once can't both
//     count on the same credit (the second shows what goes to the card).
//  3. After a Costs read, the app's own spend that OpenAI hasn't reported yet
//     still comes off the credit.
//  4. The old period's spend in the renewal's UTC day doesn't come off the new
//     credit.
//  5. Spend the credit doesn't cover doesn't come off it.
//  6. Requests under way count against their own provider's budget only.
// The fake servers only; no real API.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { creditPeriod, startOfDay } from '../src/shared/billing'
import { approvalCovers, gate, needItems, uncovered } from '../src/shared/gate'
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
import { CostsService } from '../src/main/providers/openai/costs'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'
import { chatHarness, FAKECO_IMAGE, type ChatHarness } from './chat-harness'
import { FAKE_TOOL, fakeTool } from './fake-tool'
import { makeTemp, removeTemp } from './helpers'
import { harnessChanged, pushed, until, untilChat } from './until'

const CHI = 'America/Chicago'
const H = 3_600_000

const cost = (
  usd: number,
  provider = 'openai',
  category: 'chat' | 'image' | 'video' = 'image'
): Cost => ({
  lines: [{ category, model: { provider, model: 'm' }, unit: 'image', quantity: 1, usd }],
  usd,
  unknown: false
})

describe('1. an OK covers only the reasons it was shown', () => {
  it('the gate lists every reason; a new one isn’t covered', () => {
    const spending = {
      ...DEFAULT_SETTINGS.spending,
      askAboveUsd: 0.01
    }
    const need = gate({
      estimate: cost(0.2),
      spending,
      today: { spent: 0, reserved: 0 },
      card: { cardUsd: 0.2, notes: [] }
    })!
    expect(needItems(need)).toEqual(['billed-to-card@0.2000', 'over-limit'])
    const approved = new Set<string>(needItems(need))
    const later = gate({
      estimate: cost(0.2),
      spending,
      today: { spent: 0, reserved: 0 },
      card: { cardUsd: 0.2, notes: [] },
      budgets: [
        {
          scope: 'openai',
          label: 'OpenAI',
          range: { start: 0, end: 1 },
          limitUsd: 1,
          spentUsd: 0.9,
          reservedUsd: 0,
          hardStop: true
        }
      ]
    })
    expect(uncovered(later, approved)).toEqual(['budget:openai'])
  })

  const line = (scope: string, spent: number) => ({
    scope,
    label: scope === 'openai' ? 'OpenAI' : 'All providers',
    range: { start: 0, end: 1 },
    limitUsd: 1,
    spentUsd: spent,
    reservedUsd: 0,
    hardStop: true
  })
  const base = {
    estimate: cost(0.2),
    spending: { ...DEFAULT_SETTINGS.spending, askAboveUsd: 100 },
    today: { spent: 0, reserved: 0 }
  }
  it('Send anyway on one budget doesn’t cover another budget reached meanwhile', () => {
    const first = gate({ ...base, budgets: [line('overall', 0.9), line('openai', 0)] })!
    expect(needItems(first)).toEqual(['budget:overall'])
    const later = gate({ ...base, budgets: [line('overall', 0.9), line('openai', 0.9)] })!
    expect(needItems(later)).toEqual(['budget:overall', 'budget:openai'])
    expect(later.message).toMatch(/overall.*OpenAI/s)
    expect(uncovered(later, new Set(needItems(first)))).toEqual(['budget:openai'])
  })
  it('an OK for $0.10 on the card doesn’t cover $0.80 on the card', () => {
    const small = gate({ ...base, card: { cardUsd: 0.1, notes: [] } })!
    const approved = new Set(needItems(small))
    expect(uncovered(gate({ ...base, card: { cardUsd: 0.8, notes: [] } }), approved)).toEqual([
      'billed-to-card@0.8000'
    ])
    expect(uncovered(gate({ ...base, card: { cardUsd: 0.1, notes: [] } }), approved)).toEqual([])
  })
  it('Allow (an add-on’s approval) never covers a hard stop or a card charge', () => {
    const need = gate({
      ...base,
      spending: { ...base.spending, askAboveUsd: 0.01 },
      budgets: [line('openai', 0.9)],
      card: { cardUsd: 0.2, notes: [] }
    })!
    expect(approvalCovers(need)).toEqual(['over-limit'])
  })

  let h: ChatHarness | undefined
  afterEach(async () => {
    await h?.close()
    h = undefined
  })
  it('a message OK’d for "billed to card" waits again when a hard stop is reached meanwhile', async () => {
    // Fakeco: no credit (billed to card), and a budget with a hard stop.
    h = await chatHarness('pr10-reasons', {
      spending: {
        providers: {
          fakeco: {
            ...DEFAULT_PROVIDER_SPENDING,
            budget: { enabled: true, usd: 1000, hardStop: true }
          }
        }
      }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('A boat', { mode: 'direct', imageModel: FAKECO_IMAGE }))
    const user = async () => (await h!.messages(s.id)).find((m) => m.role === 'user')!
    await until(
      "(await user()).status.toBe('waiting')",
      async () => expect((await user()).status).toBe('waiting'),
      harnessChanged(h!)
    )
    expect((await user()).confirm?.reason).toBe('billed-to-card')
    // Another chat used up the budget while it waited.
    h.settings.spending.providers.fakeco.budget.usd = 0.0001
    await h.chat.confirm(s.id, (await user()).id, null, true)
    await until(
      "(await user()).confirm?.reason.toBe('budget')",
      async () => expect((await user()).confirm?.reason).toBe('budget'),
      harnessChanged(h!)
    )
    expect((await user()).status).toBe('waiting')
    expect((await h.messages(s.id)).some((m) => m.role === 'assistant')).toBe(false)
    // Send anyway: now it goes.
    await h.chat.confirm(s.id, (await user()).id, null, true)
    const ms = await h.idle(s.id)
    expect(ms.find((m) => m.role === 'assistant')?.status).toBe('done')
  })
})

describe('1b. a tool call’s OK covers only the reasons it was shown', () => {
  let h: ChatHarness | undefined
  afterEach(async () => {
    await h?.close()
    h = undefined
  })
  it('a hard stop reached while it waited for Allow asks again (Send anyway), then it runs', async () => {
    const f = fakeTool({ usd: 0.05 })
    h = await chatHarness(
      'pr10-tool-reasons',
      { spending: { overall: { enabled: true, usd: 1000, hardStop: true } } },
      { tools: [f.tool], approvals: () => ({ addons: { 'fake-addon': 'always' } }) }
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Please write a note about tea'))
    const card = async () => {
      const a = (await h!.messages(s.id)).find((m) => m.role === 'assistant')
      const t = a?.items?.find((i) => i.type === 'tool' && i.name === FAKE_TOOL) as
        { key: string; status: string; confirm?: { reason: string } } | undefined
      return { a, t }
    }
    // Each wait is for the chat's own change, never a time slot (1.8.1).
    await untilChat(h.chat, s.id, async () => (await card()).t?.status === 'waiting')
    expect((await card()).t?.confirm?.reason).toBe('approval')
    // Another chat used up the overall budget while it waited.
    h.settings.spending.overall = { enabled: true, usd: 0.0001, hardStop: true }
    let c = await card()
    await h.chat.confirm(s.id, c.a!.id, c.t!.key, true)
    await untilChat(h.chat, s.id, async () => (await card()).t?.confirm?.reason === 'budget')
    expect(f.runs).toHaveLength(0)
    c = await card()
    await h.chat.confirm(s.id, c.a!.id, c.t!.key, true)
    // The reply's next step is over the budget too: it waits for its own OK.
    await untilChat(h.chat, s.id, async () => {
      const a = (await h!.messages(s.id)).find((m) => m.role === 'assistant')
      return !!a?.items?.some(
        (i) => i.type === 'tool' && i.name === 'next_step' && i.status === 'waiting'
      )
    })
    expect(f.runs).toHaveLength(1)
    await h.chat.stop(s.id)
  })
})

describe('1c. a tool already over a hard stop: Allow isn’t enough', () => {
  let h: ChatHarness | undefined
  afterEach(async () => {
    await h?.close()
    h = undefined
  })
  it('after Allow it asks Send anyway; it runs only after that', async () => {
    const f = fakeTool({ usd: 0.05 })
    h = await chatHarness(
      'pr10-tool-over',
      { spending: { overall: { enabled: true, usd: 0.0001, hardStop: true } } },
      { tools: [f.tool], approvals: () => ({ addons: { 'fake-addon': 'always' } }) }
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Please write a note about tea'))
    // The message itself is over the budget: Send anyway for it first.
    const user = async () => (await h!.messages(s.id)).find((m) => m.role === 'user')!
    await until(
      "(await user()).confirm?.reason.toBe('budget')",
      async () => expect((await user()).confirm?.reason).toBe('budget'),
      harnessChanged(h!)
    )
    await h.chat.confirm(s.id, (await user()).id, null, true)
    const card = async () => {
      const a = (await h!.messages(s.id)).find((m) => m.role === 'assistant')
      const t = a?.items?.find((i) => i.type === 'tool' && i.name === FAKE_TOOL) as
        { key: string; status: string; confirm?: { reason: string } } | undefined
      return { a, t }
    }
    await until(
      "(await card()).t?.confirm?.reason.toBe('approval')",
      async () => expect((await card()).t?.confirm?.reason).toBe('approval'),
      harnessChanged(h!)
    )
    let c = await card()
    await h.chat.confirm(s.id, c.a!.id, c.t!.key, true)
    await until(
      "(await card()).t?.confirm?.reason.toBe('budget')",
      async () => expect((await card()).t?.confirm?.reason).toBe('budget'),
      harnessChanged(h!)
    )
    expect(f.runs).toHaveLength(0)
    c = await card()
    await h.chat.confirm(s.id, c.a!.id, c.t!.key, true)
    await until(
      'f.runs.length.toBe(1)',
      () => expect(f.runs.length).toBe(1),
      harnessChanged(h!),
      pushed(f.runs)
    )
    await h.chat.stop(s.id)
  })
})

describe('the spend log (2, 5, 6)', () => {
  let dir = ''
  beforeEach(async () => {
    dir = await makeTemp('pr10-ledger')
  })
  afterEach(async () => {
    await removeTemp(dir)
  })
  const now = Date.parse('2026-11-20T18:00:00Z')
  const make = async (s: SpendingSettings) => {
    const l = new SpendLedger(
      SpendLedger.pathIn(dir),
      () => [dir],
      () => now,
      () => s
    )
    await l.load()
    return l
  }
  const withCredit = (patch: Partial<typeof DEFAULT_PROVIDER_SPENDING.credit>) => ({
    ...DEFAULT_SETTINGS.spending,
    timeZone: CHI,
    providers: {
      openai: {
        ...DEFAULT_PROVIDER_SPENDING,
        credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, ...patch }
      }
    }
  })

  it('2. a request under way holds its provider’s credit: the second shows what goes to the card', async () => {
    const l = await make(withCredit({ monthlyUsd: 1, paidFallback: true }))
    expect(l.snapshot(cost(0.75)).card.cardUsd).toBe(0)
    l.reserve('first', 0.75, { openai: 0.75 })
    expect(l.snapshot(cost(0.75)).card.cardUsd).toBeCloseTo(0.5, 9)
    // Another provider's request doesn't hold OpenAI's credit.
    l.release('first')
    l.reserve('other', 0.75, { fakeco: 0.75 })
    expect(l.snapshot(cost(0.75)).card.cardUsd).toBe(0)
  })

  it('5. spend the credit doesn’t cover doesn’t come off it', async () => {
    const l = await make(
      withCredit({ monthlyUsd: 100, covers: { chat: true, image: true, video: false } })
    )
    await l.add(cost(10, 'openai', 'video'), { openai: 10 }, 's', 'm', 'v1', now - H)
    await l.add(cost(2, 'openai', 'image'), { openai: 2 }, 's', 'm', 'i1', now - H)
    expect(l.credit('openai')!.remaining).toBe(98)
  })

  it('6. requests under way count against their own provider’s budget only', async () => {
    const s: SpendingSettings = {
      ...DEFAULT_SETTINGS.spending,
      askAboveUsd: 100,
      timeZone: CHI,
      overall: { enabled: true, usd: 100, hardStop: true },
      providers: {
        openai: { ...DEFAULT_PROVIDER_SPENDING, budget: { enabled: true, usd: 10, hardStop: true } }
      }
    }
    const l = await make(s)
    l.reserve('fakeco-job', 9, { fakeco: 9 })
    const [overall, openai] = l.budgets()
    expect(overall.reservedUsd).toBe(9)
    expect(openai.reservedUsd).toBe(0)
    const need = gate({
      estimate: cost(2),
      spending: s,
      ...l.snapshot(cost(2))
    })
    expect(need).toBeNull()
  })
})

describe('the credit with OpenAI’s numbers (3, 4)', () => {
  let fake: FakeOpenAI
  let dir = ''
  let now = 0
  let spending: SpendingSettings
  const made: CostsService[] = []
  beforeEach(async () => {
    fake = await startFakeOpenAI()
    dir = await makeTemp('pr10-costs')
    now = Date.parse('2026-11-20T18:00:00Z')
    spending = {
      ...DEFAULT_SETTINGS.spending,
      timeZone: CHI,
      providers: {
        openai: {
          ...DEFAULT_PROVIDER_SPENDING,
          credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, renewalDay: 15 }
        }
      }
    }
  })
  afterEach(async () => {
    await Promise.all(made.splice(0).map((c) => c.flush().catch(() => undefined)))
    await fake.close()
    await removeTemp(dir)
  })
  const setup = async () => {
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
      client: () =>
        new OpenAIClient({
          base: checkApiBase(fake.base, true),
          fetcher: createFetcher(fetch),
          getKey: async (k) => (k === 'admin' ? 'sk-admin-pr10pr10pr10pr10' : null)
        }),
      hasAdminKey: () => true,
      ledger,
      spending: () => spending,
      now: () => now
    })
    await costs.load()
    made.push(costs)
    return { ledger, costs }
  }

  it('3. the app’s own spend that OpenAI hasn’t reported yet still comes off', async () => {
    const { ledger, costs } = await setup()
    await ledger.add(cost(5), { openai: 5 }, 's', 'm', 'j1', now - H) // not reported yet
    await costs.refresh()
    expect(ledger.credit('openai')).toMatchObject({ remaining: 95, source: 'outside' })
    // OpenAI reports $7 today: it may or may not hold the app's own $5, so
    // for now other apps count as all $7 (the safe side): $12 in all.
    fake.costs.push({ day: Math.floor(now / 1000), usd: 7 })
    now += H
    await costs.refresh()
    expect(ledger.credit('openai')!.remaining).toBe(88)
    // Two days on, that day is settled: other apps spent $7 - $5 = $2.
    now += 2 * 24 * H
    await costs.refresh()
    expect(ledger.credit('openai')!.remaining).toBe(93)
  })

  it('3b. another app’s reported spend and this app’s unreported spend both count', async () => {
    const { ledger, costs } = await setup()
    fake.costs.push({ day: Math.floor(now / 1000), usd: 5 }) // another app
    await ledger.add(cost(5), { openai: 5 }, 's', 'm', 'j1', now - H) // not reported yet
    await costs.refresh()
    expect(ledger.credit('openai')!.remaining).toBe(90)
  })

  it('3c. this app’s unreported uncovered spend never cancels other apps’ spend', async () => {
    spending.providers.openai.credit.covers = { chat: true, image: true, video: false }
    const { ledger, costs } = await setup()
    fake.costs.push({ day: Math.floor(now / 1000), usd: 5 }) // another app, covered
    await ledger.add(cost(10, 'openai', 'video'), { openai: 10 }, 's', 'm', 'v1', now - H)
    await costs.refresh()
    expect(ledger.credit('openai')!.remaining).toBe(95)
  })

  it('4b. Match my balance: what was spent before it (this app’s and others’) never comes off again', async () => {
    const { ledger, costs } = await setup()
    await ledger.add(cost(10), { openai: 10 }, 's', 'm', 'j1', now - 2 * H)
    fake.costs.push({ day: Math.floor(now / 1000), usd: 15 }) // the app's $10 and another app's $5
    await costs.refresh()
    spending.providers.openai.credit.balance = {
      usd: 100,
      at: now,
      openaiDayUsd: costs.reportedForDay(now)
    }
    expect(ledger.credit('openai')).toMatchObject({ remaining: 100, fromBalance: true })
    // Later, another app spends $3 more that day.
    fake.costs[0].usd = 18
    now += H
    await costs.refresh()
    expect(ledger.credit('openai')!.remaining).toBe(97)
  })

  it('4c. this app’s own reported charge just before the renewal never comes off the new credit', async () => {
    spending.providers.openai.credit.renewalDay = 20 // renews at 06:00 UTC today: a recent UTC day
    const renewal = startOfDay(2026, 11, 20, CHI)
    const { ledger, costs } = await setup()
    await ledger.add(cost(100), { openai: 100 }, 's', 'm', 'old', renewal - H)
    fake.costs.push({ day: Math.floor((renewal - H) / 1000), usd: 100 }) // reported
    await costs.refresh()
    expect(ledger.credit('openai')).toMatchObject({ remaining: 100, source: 'outside' })
    expect(ledger.credit('openai')!.uncertainUsd).toBeUndefined()
  })

  it('4d. this app’s own charge from before a match, reported late, doesn’t lower the matched balance', async () => {
    const { ledger, costs } = await setup()
    await ledger.add(cost(10), { openai: 10 }, 's', 'm', 'j1', now - 2 * H) // not reported yet
    await costs.refresh()
    spending.providers.openai.credit.balance = {
      usd: 100,
      at: now,
      openaiDayUsd: costs.reportedForDay(now)
    }
    expect(ledger.credit('openai')!.remaining).toBe(100)
    fake.costs.push({ day: Math.floor(now / 1000), usd: 10 }) // now OpenAI reports it
    now += H
    await costs.refresh()
    expect(ledger.credit('openai')!.remaining).toBe(100)
  })

  it('4. the renewal’s UTC day: the app’s own 11 p.m. charge stays in the old period; other apps’ spend that day counts (uncertain)', async () => {
    const renewal = startOfDay(2026, 11, 15, CHI) // 06:00 UTC
    expect(creditPeriod(now, 15, CHI).start).toBe(renewal)
    // The app's $8 at 23:00 Chicago on Nov 14 (05:00 UTC Nov 15), and $50 from
    // another app after the renewal: one UTC bucket of $58.
    fake.costs.push({ day: Math.floor((renewal - H) / 1000), usd: 58 })
    const { ledger, costs } = await setup()
    await ledger.add(cost(8), { openai: 8 }, 's', 'm', 'old', renewal - H)
    await costs.refresh()
    // Other apps' $50 that day: the buckets can't say if it was before or after
    // the renewal, so all of it counts (the safe side) and is shown as uncertain.
    expect(ledger.credit('openai')).toMatchObject({
      remaining: 50,
      source: 'outside',
      uncertainUsd: 50
    })
  })
})
