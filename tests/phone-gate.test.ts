// Phase 6, commit 1: requests from the phone go through the same spending gate
// with origin 'phone', and the phone can never OK what only the PC may: a
// budget's hard stop ("Send anyway"), "billed to card", video, an add-on's
// approval, and (while "Confirm on PC" is on, the default) everything else.
// The daily cap stays a hard stop everywhere. The PC's decisions are proven
// unchanged against a frozen copy of main's gate. Fake servers only.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import { monthRange, type BudgetLine, type CardCheck } from '../src/shared/billing'
import {
  combineNeeds,
  gate,
  gateAll,
  phoneMayConfirm,
  unknownPriceMessage,
  spendWarnings,
  type GateInput,
  type PhonePolicy
} from '../src/shared/gate'
import * as frozen from './frozen/gate-main'
import type { Cost } from '../src/shared/providers/types'
import {
  DEFAULT_PROVIDER_SPENDING,
  DEFAULT_SETTINGS,
  type AppSettings,
  type SpendingSettings
} from '../src/shared/types'
import { PcOnlyError } from '../src/main/chat/service'
import { chatHarness, FAKECO_IMAGE, type ChatHarness } from './chat-harness'
import { FAKE_TOOL, fakeTool } from './fake-tool'
import { harnessChanged, until } from './until'

const NOW = Date.parse('2026-11-20T18:00:00Z')

const cost = (usd: number, unknown = false, provider = 'openai'): Cost => ({
  lines: [{ category: 'image', model: { provider, model: 'm' }, unit: 'image', quantity: 1, usd }],
  usd,
  unknown
})

const line = (scope: string, limit: number, spent: number, hardStop: boolean): BudgetLine => ({
  scope,
  label: scope === 'openai' ? 'OpenAI' : scope,
  range: monthRange(NOW, 'America/Chicago'),
  limitUsd: limit,
  spentUsd: spent,
  reservedUsd: 0.01,
  hardStop
})

/** Every combination the PC can meet: the new gate must answer exactly as main's did. */
function pcInputs(): GateInput[] {
  const estimates = [cost(0), cost(0.04), cost(0.6), cost(0.04, true), cost(3, false, 'fakeco')]
  const spendings: SpendingSettings[] = [
    { ...DEFAULT_SETTINGS.spending, askAboveUsd: 0.5 },
    {
      ...DEFAULT_SETTINGS.spending,
      askAboveUsd: 100,
      dailyCap: { enabled: true, usd: 1 }
    }
  ]
  const todays = [
    { spent: 0, reserved: 0 },
    { spent: 0.9, reserved: 0.05 }
  ]
  const budgetSets: (BudgetLine[] | undefined)[] = [
    undefined,
    [line('openai', 10, 9.9, true)],
    [line('openai', 10, 9.9, false), line('overall', 5, 4.99, true)],
    [line('fakeco', 1, 0.5, true)]
  ]
  const cards: (CardCheck | undefined)[] = [
    undefined,
    { cardUsd: 0.3, notes: ['Past your credit.'] },
    { cardUsd: 0, notes: ['Your credit is about used up.'] }
  ]
  const out: GateInput[] = []
  for (const estimate of estimates)
    for (const spending of spendings)
      for (const today of todays)
        for (const budgets of budgetSets)
          for (const card of cards)
            for (const video of [undefined, true])
              for (const mayChargeAgain of [undefined, true])
                for (const origin of [undefined, 'pc'] as const)
                  out.push({
                    estimate,
                    spending,
                    today,
                    ...(budgets ? { budgets } : {}),
                    ...(card ? { card } : {}),
                    ...(video ? { video } : {}),
                    ...(mayChargeAgain ? { mayChargeAgain } : {}),
                    ...(origin ? { origin } : {})
                  })
  return out
}

/**
 * Main's answer with 1.9.0's one change: an unknown price's card says it
 * isn't counted in your budgets and names a budget already at its hard stop
 * (approved 2026-12-13). Everything else must stay exactly as main had it.
 */
function frozenNow(i: GateInput): ReturnType<typeof gateAll> {
  return frozen
    .gateAll(i)
    .map((n) =>
      n.reason === 'unknown-price'
        ? { ...n, message: unknownPriceMessage(n.estimateUsd, i.budgets, i.video) }
        : n
    )
}

describe('the PC’s gate is unchanged (against main’s gate.ts, frozen)', () => {
  it('every combination: the same reasons, messages, items and hard stops', () => {
    const inputs = pcInputs()
    expect(inputs.length).toBeGreaterThan(1000)
    for (const i of inputs) {
      expect(gateAll(i)).toEqual(frozenNow(i))
      expect(gate(i)).toEqual(combineNeeds(frozenNow(i)))
      for (const n of gateAll(i)) expect(n.pcOnly).toBeUndefined()
    }
    const warn = [0.75, 0.9]
    for (const i of inputs.slice(0, 200))
      expect(spendWarnings(i.estimate, i.budgets ?? [], i.card, warn)).toEqual(
        frozen.spendWarnings(i.estimate, i.budgets ?? [], i.card, warn)
      )
  })
})

describe('the gate from the phone', () => {
  const ON: PhonePolicy = { confirmOnPc: true }
  const OFF: PhonePolicy = { confirmOnPc: false }
  const spending = { ...DEFAULT_SETTINGS.spending, askAboveUsd: 0.5 }
  const today = { spent: 0, reserved: 0 }

  it('the same reasons ask as on the PC; only the marks differ', () => {
    for (const i of pcInputs()) {
      const phone = gateAll({ ...i, origin: 'phone', phone: OFF })
      expect(phone.map(({ pcOnly: _p, ...n }) => n)).toEqual(gateAll(i))
    }
  })

  it('a budget’s hard stop waits for the PC (not blocked: the PC can still Send anyway)', () => {
    const n = gate({
      estimate: cost(0.2),
      spending,
      today,
      budgets: [line('openai', 10, 9.9, true)],
      origin: 'phone',
      phone: OFF
    })
    expect(n).toMatchObject({ reason: 'budget', pcOnly: true })
    expect(n?.blocked).toBeUndefined()
    expect(phoneMayConfirm(n, OFF)).toBe(false)
  })

  it('billed to card, video and approval: PC only even with Confirm on PC off', () => {
    const card = gate({
      estimate: cost(0.2),
      spending,
      today,
      card: { cardUsd: 0.2, notes: [] },
      origin: 'phone',
      phone: OFF
    })
    expect(card).toMatchObject({ reason: 'billed-to-card', pcOnly: true })
    const video = gate({
      estimate: cost(0.2),
      spending,
      today,
      video: true,
      origin: 'phone',
      phone: OFF
    })
    expect(video).toMatchObject({ reason: 'video', pcOnly: true })
    expect(phoneMayConfirm({ reason: 'approval', estimateUsd: 0, message: '' }, OFF)).toBe(false)
    // Combined with something the phone may OK: the whole card is the PC's.
    const both = gate({
      estimate: cost(0.6),
      spending,
      today,
      card: { cardUsd: 0.6, notes: [] },
      origin: 'phone',
      phone: OFF
    })
    expect(both?.items).toEqual([expect.stringMatching(/^billed-to-card@/), 'over-limit'])
    expect(both?.pcOnly).toBe(true)
  })

  it('an unknown price is OK’d on the PC only, even with Confirm on PC off (1.9.0)', () => {
    for (const phone of [ON, OFF]) {
      const n = gate({ estimate: cost(0.04, true), spending, today, origin: 'phone', phone })
      expect(n).toMatchObject({ reason: 'unknown-price', pcOnly: true })
      expect(n?.message).toMatch(/^Price not set: this request isn’t counted in your budgets/)
      expect(phoneMayConfirm(n, phone)).toBe(false)
    }
  })

  it('names a budget already at its hard stop on an unknown price’s card', () => {
    const n = gateAll({
      estimate: cost(0, true),
      spending,
      today,
      budgets: [line('openai', 10, 10, true), line('overall', 50, 1, true)]
    }).find((x) => x.reason === 'unknown-price')
    expect(n?.message).toBe(
      'Price not set: this request isn’t counted in your budgets, so it may cost more than shown. Already at its hard stop: your OpenAI budget of $10.'
    )
  })

  it('over the limit, may charge again: the phone may OK them only with Confirm on PC off', () => {
    for (const i of [{ estimate: cost(0.6) }, { estimate: cost(0.04), mayChargeAgain: true }]) {
      const on = gate({ ...i, spending, today, origin: 'phone', phone: ON })
      expect(on?.pcOnly).toBe(true)
      expect(phoneMayConfirm(on, ON)).toBe(false)
      const off = gate({ ...i, spending, today, origin: 'phone', phone: OFF })
      expect(off?.pcOnly).toBeUndefined()
      expect(phoneMayConfirm(off, OFF)).toBe(true)
    }
    // No policy given: Confirm on PC counts as on.
    const none = gate({ estimate: cost(0.6), spending, today, origin: 'phone' })
    expect(none?.pcOnly).toBe(true)
    expect(phoneMayConfirm(none)).toBe(false)
  })

  it('the daily cap is a hard stop for both (never only “waits”)', () => {
    const capped = { ...spending, dailyCap: { enabled: true, usd: 0.05 } }
    for (const origin of [undefined, 'phone'] as const) {
      const n = gate({ estimate: cost(0.2), spending: capped, today, origin, phone: OFF })
      expect(n).toMatchObject({ reason: 'daily-cap', blocked: true })
      expect(n?.pcOnly).toBeUndefined()
      expect(phoneMayConfirm(n, OFF)).toBe(false)
    }
  })
})

// ─── The chat service: an OK from the phone ───────────────────────────

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const policy: PhonePolicy = { confirmOnPc: true }
const userOf = async (sid: string): Promise<Message> =>
  (await h!.messages(sid)).find((m) => m.role === 'user')!

async function waitingUser(sid: string): Promise<Message> {
  await until(
    "(await userOf(sid))?.status.toBe('waiting')",
    async () => expect((await userOf(sid))?.status).toBe('waiting'),
    harnessChanged(h!)
  )
  return userOf(sid)
}

function budgetHarness(name: string): Promise<ChatHarness> {
  return chatHarness(
    name,
    {
      spending: {
        providers: {
          openai: {
            ...DEFAULT_PROVIDER_SPENDING,
            budget: { enabled: true, usd: 0.0001, hardStop: true }
          }
        }
      }
    },
    { phonePolicy: () => policy }
  )
}

describe('the chat service: what the phone may OK', () => {
  afterEach(() => {
    policy.confirmOnPc = true
  })

  it('a phone message over a budget’s hard stop waits; the phone can’t OK it, the PC can', async () => {
    h = await budgetHarness('phone-budget')
    policy.confirmOnPc = false // even then
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'), 'phone')
    const user = await waitingUser(s.id)
    expect(user.origin).toBe('phone')
    // The gate ran when it was sent, as the phone's.
    expect(user.confirm).toMatchObject({ reason: 'budget', pcOnly: true })
    expect(user.confirm?.blocked).toBeUndefined()
    await expect(h.chat.confirm(s.id, user.id, null, true, 'phone')).rejects.toBeInstanceOf(
      PcOnlyError
    )
    expect((await userOf(s.id)).status).toBe('waiting')
    expect(h.fake.responses.bodies).toHaveLength(0) // nothing was sent
    await h.chat.confirm(s.id, user.id, null, true) // on the PC: Send anyway
    const ms = await h.idle(s.id)
    expect(ms.find((m) => m.role === 'assistant')?.status).toBe('done')
  })

  it('the phone may always Skip (it spends nothing)', async () => {
    h = await budgetHarness('phone-skip')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'), 'phone')
    const user = await waitingUser(s.id)
    await h.chat.confirm(s.id, user.id, null, false, 'phone')
    expect(await h.messages(s.id)).toEqual([])
    expect(h.fake.responses.bodies).toHaveLength(0)
  })

  it('over the per-request limit: PC only while Confirm on PC is on; the phone may OK it when off', async () => {
    h = await chatHarness(
      'phone-limit',
      { spending: { askAboveUsd: 0.0001 } } as Partial<AppSettings>,
      { phonePolicy: () => policy }
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'), 'phone')
    let user = await waitingUser(s.id)
    expect(user.confirm).toMatchObject({ reason: 'over-limit', pcOnly: true })
    await expect(h.chat.confirm(s.id, user.id, null, true, 'phone')).rejects.toBeInstanceOf(
      PcOnlyError
    )
    expect(h.fake.responses.bodies).toHaveLength(0)
    // Turned off on the PC: checked again when the phone answers.
    policy.confirmOnPc = false
    user = await userOf(s.id)
    await h.chat.confirm(s.id, user.id, null, true, 'phone')
    const ms = await h.idle(s.id)
    expect(ms.find((m) => m.role === 'assistant')?.status).toBe('done')
  })

  it('billed to card: PC only, even with Confirm on PC off', async () => {
    h = await chatHarness(
      'phone-card',
      { spending: { providers: { fakeco: DEFAULT_PROVIDER_SPENDING } } },
      { phonePolicy: () => ({ confirmOnPc: false }) }
    )
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('A boat', { mode: 'direct', imageModel: FAKECO_IMAGE }),
      'phone'
    )
    const user = await waitingUser(s.id)
    expect(user.confirm).toMatchObject({ reason: 'billed-to-card', pcOnly: true })
    await expect(h.chat.confirm(s.id, user.id, null, true, 'phone')).rejects.toBeInstanceOf(
      PcOnlyError
    )
    expect(h.fakeco.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  it('the daily cap: blocked for the phone and the PC alike', async () => {
    h = await chatHarness(
      'phone-cap',
      { spending: { dailyCap: { enabled: true, usd: 0.000001 } } } as Partial<AppSettings>,
      { phonePolicy: () => ({ confirmOnPc: false }) }
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'), 'phone')
    const user = await waitingUser(s.id)
    expect(user.confirm).toMatchObject({ reason: 'daily-cap', blocked: true })
    await expect(h.chat.confirm(s.id, user.id, null, true, 'phone')).rejects.toThrow(/hard stop/)
    await expect(h.chat.confirm(s.id, user.id, null, true)).rejects.toThrow(/hard stop/)
    expect(h.fake.responses.bodies).toHaveLength(0)
  })

  it('an add-on’s approval card: shown with the phone’s message, approved only on the PC', async () => {
    const f = fakeTool({ approval: 'always', risk: 'read' })
    h = await chatHarness(
      'phone-approval',
      {},
      {
        tools: [f.tool],
        phonePolicy: () => ({ confirmOnPc: false })
      }
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat and a note'), 'phone')
    let found: { a: Message; t: ReplyTool } | undefined
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const a = (await h!.messages(s.id)).find((m) => m.role === 'assistant')
        const t = a?.items?.find(
          (i): i is ReplyTool => i.type === 'tool' && i.name === FAKE_TOOL && i.status === 'waiting'
        )
        if (!a || !t) throw new Error('not yet')
        found = { a, t }
      },
      { timeout: 10_000, interval: 20 }
    )
    const { a, t } = found!
    expect(t.confirm).toMatchObject({ reason: 'approval', pcOnly: true })
    await expect(h.chat.confirm(s.id, a.id, t.key, true, 'phone')).rejects.toBeInstanceOf(
      PcOnlyError
    )
    expect(f.runs).toEqual([])
    await h.chat.confirm(s.id, a.id, t.key, true) // the PC's Allow
    const ms = await h.idle(s.id)
    expect(ms.find((m) => m.role === 'assistant')?.status).toBe('done')
    expect(f.runs).toHaveLength(1)
  })

  it('a PC message never carries an origin (its record is as before)', async () => {
    h = await chatHarness('phone-none')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'))
    const ms = await h.idle(s.id)
    expect(ms.find((m) => m.role === 'user')).not.toHaveProperty('origin')
  })
})
