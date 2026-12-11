// The budget guard (Phase 5), built on the spending gate and the daily cap:
// monthly budgets per provider and overall (warnings at 75% and 90%; a hard
// stop that the PC can send past and the phone can't OK); "billed to card" only
// when you've said you have paid credits (or for a provider with no credit);
// the daily cap still absolute; the spend log in your time zone; and a chat
// against the fake server (a hard stop waits for "Send anyway"; an OpenAI
// "credit used up" error says so, with the billing page). No real API.

import { afterEach, describe, expect, it } from 'vitest'
import { cardCheck, monthRange, startOfDay, type BudgetLine } from '../src/shared/billing'
import { confirmLabel, gate, spendWarnings } from '../src/shared/gate'
import type { Cost } from '../src/shared/providers/types'
import { classifyApiError } from '../src/main/providers/openai/errors'
import { SpendLedger } from '../src/main/chat/spend'
import {
  DEFAULT_PROVIDER_SPENDING,
  DEFAULT_SETTINGS,
  type SpendingSettings
} from '../src/shared/types'
import { chatHarness, FAKECO_IMAGE, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'
import { harnessChanged, until } from './until'

const CHI = 'America/Chicago'
const NOW = Date.parse('2026-11-20T18:00:00Z')

const cost = (parts: [string, 'chat' | 'image' | 'video', number][], unknown = false): Cost => ({
  lines: parts.map(([provider, category, usd]) => ({
    category,
    model: { provider, model: 'm' },
    unit: 'image',
    quantity: 1,
    usd
  })),
  usd: parts.reduce((s, [, , u]) => s + u, 0),
  unknown
})

const line = (scope: string, limit: number, spent: number, hardStop = true): BudgetLine => ({
  scope,
  label: scope === 'openai' ? 'OpenAI' : scope,
  range: monthRange(NOW, CHI),
  limitUsd: limit,
  spentUsd: spent,
  reservedUsd: 0,
  hardStop
})

const spending: SpendingSettings = { ...DEFAULT_SETTINGS.spending, askAboveUsd: 100 }
const today = { spent: 0, reserved: 0 }

describe('the gate with budgets', () => {
  it('a hard stop: the PC can send anyway, the phone waits for the PC; under it nothing asks', () => {
    const est = cost([['openai', 'image', 0.2]])
    const budgets = [line('openai', 10, 9.9)]
    const pc = gate({ estimate: est, spending, today, budgets })
    expect(pc).toMatchObject({ reason: 'budget', limitUsd: 10 })
    expect(pc?.blocked).toBeUndefined()
    expect(pc?.pcOnly).toBeUndefined()
    expect(confirmLabel(pc!)).toBe('Send anyway')
    // Phase 6: from the phone it waits (not a hard stop the PC can't pass): only the PC can OK it.
    const phone = gate({ estimate: est, spending, today, budgets, origin: 'phone' })
    expect(phone).toMatchObject({ reason: 'budget', pcOnly: true })
    expect(phone?.blocked).toBeUndefined()
    expect(gate({ estimate: est, spending, today, budgets: [line('openai', 10, 9.7)] })).toBeNull()
    // Exactly at the limit is still inside it.
    expect(gate({ estimate: est, spending, today, budgets: [line('openai', 10, 9.8)] })).toBeNull()
  })
  it('without a hard stop it only warns; a provider’s budget counts only its own part', () => {
    const est = cost([['openai', 'image', 0.2]])
    expect(
      gate({ estimate: est, spending, today, budgets: [line('openai', 10, 9.9, false)] })
    ).toBeNull()
    expect(gate({ estimate: est, spending, today, budgets: [line('fakeco', 1, 5)] })).toBeNull()
    // The overall budget counts every provider.
    expect(
      gate({
        estimate: cost([
          ['openai', 'image', 0.2],
          ['fakeco', 'image', 0.2]
        ]),
        spending,
        today,
        budgets: [line('overall', 1, 0.7)]
      })
    ).toMatchObject({ reason: 'budget' })
  })
  it('the daily cap comes first and stays absolute (the PC can’t send past it)', () => {
    const est = cost([['openai', 'image', 0.2]])
    const capped = { ...spending, dailyCap: { enabled: true, usd: 0.1 } }
    expect(
      gate({ estimate: est, spending: capped, today, budgets: [line('openai', 10, 9.9)] })
    ).toMatchObject({
      reason: 'daily-cap',
      blocked: true
    })
  })
  it('billed to card asks first; credit notes that don’t ask become warnings', () => {
    const est = cost([['openai', 'image', 0.2]])
    const card = { cardUsd: 0.2, notes: ['Billed to your card.'] }
    const need = gate({ estimate: est, spending, today, card })
    expect(need).toMatchObject({ reason: 'billed-to-card' })
    expect(confirmLabel(need!)).toBe('Send (billed to card)')
    expect(gate({ estimate: est, spending, today, card: { cardUsd: 0, notes: ['x'] } })).toBeNull()
    expect(spendWarnings(est, [], { cardUsd: 0, notes: ['about used up'] }, [75, 90])).toEqual([
      { key: 'credit:about used up', message: 'about used up' }
    ])
  })
})

describe('budget warnings at 75% and 90%', () => {
  it('the level this request reaches, once per budget period (by key)', () => {
    const est = cost([['openai', 'image', 1]])
    const at = (spent: number) =>
      spendWarnings(est, [line('openai', 10, spent, false)], undefined, [75, 90])
    expect(at(6)).toEqual([])
    expect(at(6.5)[0]).toMatchObject({ message: 'OpenAI budget: 75% of $10 used with this.' })
    expect(at(8)[0].key).toBe(`openai:90:${monthRange(NOW, CHI).start}`)
    expect(at(9.5)[0].message).toMatch(/over \$10/)
  })
})

describe('what’s billed to your card', () => {
  const withCredit = (
    paidFallback: boolean,
    covers = { chat: true, image: true, video: true }
  ) => ({
    ...spending,
    providers: {
      openai: {
        ...DEFAULT_PROVIDER_SPENDING,
        credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, paidFallback, covers }
      }
    }
  })
  it('OpenAI with no credit entered: nothing assumed; a provider with no credit: all of it', () => {
    expect(cardCheck(cost([['openai', 'image', 1]]), spending, {})).toEqual({
      cardUsd: 0,
      notes: []
    })
    expect(cardCheck(cost([['fakeco', 'image', 1]]), spending, {}).cardUsd).toBe(1)
  })
  it('past the credit: billed to card only with paid credits or auto-recharge; else a note', () => {
    const est = cost([['openai', 'image', 1]])
    expect(cardCheck(est, withCredit(true), { openai: 0.25 }).cardUsd).toBeCloseTo(0.75, 9)
    const off = cardCheck(est, withCredit(false), { openai: 0.25 })
    expect(off.cardUsd).toBe(0)
    expect(off.notes[0]).toMatch(/about used up/)
    expect(cardCheck(est, withCredit(true), { openai: 5 })).toEqual({ cardUsd: 0, notes: [] })
  })
  it('a kind of spend the credit doesn’t cover (you can untick one)', () => {
    const est = cost([
      ['openai', 'chat', 0.1],
      ['openai', 'video', 1]
    ])
    const c = cardCheck(est, withCredit(true, { chat: true, image: true, video: false }), {
      openai: 50
    })
    expect(c.cardUsd).toBe(1)
  })
})

describe('the spend log', () => {
  let dir = ''
  afterEach(async () => {
    if (dir) await removeTemp(dir)
    dir = ''
  })
  const settings = (patch: Partial<SpendingSettings> = {}): SpendingSettings => ({
    ...DEFAULT_SETTINGS.spending,
    timeZone: CHI,
    ...patch
  })
  it('days follow your time zone; months and credit periods sum per provider; holds count', async () => {
    dir = await makeTemp('spend-tz')
    let now = startOfDay(2026, 11, 20, CHI) + 23.5 * 3_600_000 // 23:30 on Nov 20 in Chicago
    let s = settings({
      overall: { enabled: true, usd: 50, hardStop: true },
      providers: {
        openai: {
          ...DEFAULT_PROVIDER_SPENDING,
          budget: { enabled: true, usd: 20, hardStop: false },
          credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, renewalDay: 15 }
        }
      }
    })
    const ledger = new SpendLedger(
      SpendLedger.pathIn(dir),
      () => [dir],
      () => now,
      () => s
    )
    await ledger.load()
    await ledger.add(cost([['openai', 'image', 1]]), { openai: 1 }, 's', 'm', 'j1')
    expect(ledger.dayOf(now)).toBe('2026-11-20') // already Nov 21 in UTC
    expect(ledger.today().spent).toBe(1)
    now += 3_600_000 // 00:30 on Nov 21
    expect(ledger.today().spent).toBe(0)
    await ledger.add(cost([['fakeco', 'image', 2]]), { fakeco: 2 }, 's', 'm', 'j2')
    expect(await ledger.add(cost([['fakeco', 'image', 2]]), { fakeco: 2 }, 's', 'm', 'j2')).toBe(
      false
    )
    ledger.reserve('live', 0.5)
    const [overall, openai] = ledger.budgets()
    expect(overall).toMatchObject({ scope: 'overall', spentUsd: 3, reservedUsd: 0.5, limitUsd: 50 })
    // OpenAI's budget follows its credit's period (from the 15th).
    expect(openai).toMatchObject({ scope: 'openai', spentUsd: 1, hardStop: false })
    expect(openai.range.start).toBe(startOfDay(2026, 11, 15, CHI))
    // The credit: $100 this period, less what was spent.
    expect(ledger.credit('openai')).toMatchObject({ remaining: 99, source: 'app' })
    // Spend from outside (OpenAI's Costs API) wins for the credit, not the budgets.
    ledger.outside = (p) => (p === 'openai' ? 7 : null)
    expect(ledger.credit('openai')).toMatchObject({ remaining: 93, source: 'outside' })
    expect(ledger.budgets(['openai'])[1].spentUsd).toBe(1)
    // A new ledger over the same file counts each request once.
    const again = new SpendLedger(
      SpendLedger.pathIn(dir),
      () => [dir],
      () => now,
      () => s
    )
    await again.load()
    expect(again.spentIn(monthRange(now, CHI))).toBe(3)
    s = settings()
    // Only the video and batch budgets, which are on by default (Phases 9b and 15).
    expect(again.budgets().map((b) => b.scope)).toEqual(['video', 'batch'])
  })
})

describe('the guard in a chat (fake server)', () => {
  let h: ChatHarness | undefined
  afterEach(async () => {
    await h?.close()
    h = undefined
  })
  it('a hard stop waits for "Send anyway" on the PC; after it, the message goes', async () => {
    h = await chatHarness('budget-chat', {
      spending: {
        providers: {
          openai: {
            ...DEFAULT_PROVIDER_SPENDING,
            budget: { enabled: true, usd: 0.0001, hardStop: true }
          }
        }
      }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'))
    await until(
      "(await h!.messages(s.id)).find((m) => m.role === 'user')?.status.toBe('waiting')",
      async () =>
        expect((await h!.messages(s.id)).find((m) => m.role === 'user')?.status).toBe('waiting'),
      harnessChanged(h!)
    )
    const user = (await h.messages(s.id)).find((m) => m.role === 'user')!
    expect(user.confirm).toMatchObject({ reason: 'budget' })
    expect(user.confirm?.blocked).toBeUndefined()
    expect(h.fake.responses.bodies).toHaveLength(0) // nothing was sent
    await h.chat.confirm(s.id, user.id, null, true)
    const ms = await h.idle(s.id)
    expect(ms.find((m) => m.role === 'assistant')?.status).toBe('done')
  })
  it('a provider with no credit (Fakeco) asks first: billed to your card', async () => {
    h = await chatHarness('budget-card', {
      spending: { providers: { fakeco: DEFAULT_PROVIDER_SPENDING } }
    })
    const s = h.chat.createSession()
    const est = await h.chat.estimate(
      s.id,
      h.draft('A boat', { mode: 'direct', imageModel: FAKECO_IMAGE })
    )
    expect(est.confirm).toMatchObject({ reason: 'billed-to-card' })
  })
  it('OpenAI’s “credit used up” (429 credit_balance_exhausted): said plainly, with the billing page, no retry', async () => {
    const e = classifyApiError(429, {
      error: { message: 'no credits', type: 'insufficient_quota', code: 'credit_balance_exhausted' }
    })
    expect(e).toMatchObject({
      kind: 'credit_exhausted',
      title: 'Your monthly API credit is used up',
      retryable: false,
      link: { url: 'https://platform.openai.com/settings/organization/billing/overview' }
    })
    expect(e.retryAfterMs).toBeUndefined()
    h = await chatHarness('budget-exhausted')
    h.key.value = 'sk-fake-credit-chattestchattest01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'))
    const ms = await h.idle(s.id)
    const a = ms.find((m) => m.role === 'assistant')!
    expect(a.status).toBe('failed')
    expect(a.error).toMatchObject({ title: 'Your monthly API credit is used up' })
    expect(a.error?.link?.url).toMatch(/^https:\/\/platform\.openai\.com\//)
  })
})
