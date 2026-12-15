// Cost math for every pricing unit (tokens, images, seconds, megapixels,
// provider credits), from each provider's dated price table. A price that
// isn't in the table is "unknown", never $0. Pure functions.

import type { Cost, CostLine, ModelRef, PriceUnit, ProviderId, UsageLine } from './providers/types'

export interface PriceEntry {
  /** A model id, or a family (a dated snapshot `…-2026-09-08` matches its family). */
  model: string
  unit: PriceUnit
  /** USD per `per` units. */
  usd?: number
  /** Provider credits per `per` units (converted with the table's creditUsd). */
  credits?: number
  /** e.g. 1_000_000 for "per 1M tokens", 1 for "per image". */
  per: number
  /** When the request's input is over `aboveTokens` tokens, this price applies instead. */
  longContext?: { aboveTokens: number; usd: number }
}

export interface PriceTable {
  provider: ProviderId
  /** When the prices were checked (YYYY-MM-DD). */
  checked: string
  /** Where they came from. */
  sources: string[]
  /** USD per provider credit, for providers that bill in credits (editable). */
  creditUsd?: number
  entries: PriceEntry[]
}

/** A dated snapshot id → its family (`gpt-image-2.5-sunburst-2026-09-08` → `gpt-image-2.5-sunburst`). */
export function familyOf(id: string): string {
  return id.replace(/-\d{4}-\d{2}-\d{2}$/, '')
}

export function findPrice(
  table: PriceTable | undefined,
  model: string,
  unit: PriceUnit
): PriceEntry | undefined {
  if (!table) return undefined
  return (
    table.entries.find((e) => e.unit === unit && e.model === model) ??
    table.entries.find((e) => e.unit === unit && e.model === familyOf(model))
  )
}

/** The price of one usage line in USD, or null when the table doesn't have it. */
export function priceUsd(line: UsageLine, table: PriceTable | undefined): number | null {
  if (!Number.isFinite(line.quantity) || line.quantity < 0) return null
  if (line.quantity === 0) return 0
  const e = findPrice(table, line.model.model, line.unit)
  if (!e || !(e.per > 0)) return null
  let usd: number | undefined
  if (e.longContext && (line.contextTokens ?? 0) > e.longContext.aboveTokens)
    usd = e.longContext.usd
  else if (e.usd !== undefined) usd = e.usd
  else if (e.credits !== undefined) {
    const rate = table?.creditUsd
    if (rate === undefined || !(rate >= 0)) return null
    usd = e.credits * rate
  }
  if (usd === undefined || !Number.isFinite(usd)) return null
  return (line.quantity / e.per) * usd
}

export type PriceTables = Record<ProviderId, PriceTable | undefined>

/** A price you set yourself (Phase 8): this model's unit, in USD per the entry's `per`. */
export interface PriceOverride {
  model: string
  unit: PriceUnit
  /** The long-context price (over the entry's aboveTokens), not the normal one. */
  long?: boolean
  usd: number
}

/**
 * The table with your prices put in: each one replaces the bundled price it
 * names when it's higher (an override for a price the table doesn't have is
 * left out; the table's date and sources stay, and `overridden` counts what
 * changed). Never lower: estimates, the request gate, the daily cap and the
 * budgets all count with these prices, and a mistyped $0 must not let real
 * charges past them.
 */
export function applyOverrides(
  table: PriceTable,
  overrides: readonly PriceOverride[] | undefined
): PriceTable & { overridden: number } {
  if (!overrides?.length) return { ...table, overridden: 0 }
  let overridden = 0
  const entries = table.entries.map((e) => {
    let out = e
    for (const o of overrides) {
      if (o.model !== e.model || o.unit !== e.unit || !Number.isFinite(o.usd) || o.usd < 0) continue
      if (o.long) {
        if (!out.longContext || o.usd <= out.longContext.usd) continue
        out = { ...out, longContext: { ...out.longContext, usd: o.usd } }
      } else {
        if (out.usd === undefined || o.usd <= out.usd) continue
        out = { ...out, usd: o.usd }
      }
      overridden++
    }
    return out
  })
  return { ...table, entries, overridden }
}

/** Usage lines → a cost, each provider's lines priced with its own table. */
export function costOf(lines: UsageLine[], tables: PriceTables, estimated = false): Cost {
  return costOfLines(
    lines.map((l) => ({ ...l, usd: priceUsd(l, tables[l.model.provider]) })),
    estimated
  )
}

/**
 * Lines already priced, added up exactly as costOf adds them (1.9.1: a reply
 * whose steps were each priced at what they were held with; with the same
 * prices it's the very same cost, to the last bit).
 */
export function costOfLines(priced: CostLine[], estimated = false): Cost {
  return {
    lines: priced,
    usd: priced.reduce((s, l) => s + (l.usd ?? 0), 0),
    unknown: priced.some((l) => l.usd === null),
    ...(estimated || priced.some((l) => l.estimated) ? { estimated: true } : {})
  }
}

/**
 * The prices a request was held with (1.9.1), written in its job before it's
 * sent: every model it can settle (`provider:family`), and those models'
 * entries as the price tables had them then (your prices included). A model
 * with no entry then had no price, and stays unpriced.
 */
export interface HeldPrices {
  models: string[]
  tables: Record<ProviderId, { creditUsd?: number; entries: PriceEntry[] }>
}

export function heldPrices(models: readonly ModelRef[], tables: PriceTables): HeldPrices {
  const held: HeldPrices = { models: [], tables: {} }
  for (const m of models) {
    const family = familyOf(m.model)
    const key = `${m.provider}:${family}`
    if (held.models.includes(key)) continue
    held.models.push(key)
    const table = tables[m.provider]
    const t = (held.tables[m.provider] ??= {
      ...(table?.creditUsd !== undefined ? { creditUsd: table.creditUsd } : {}),
      entries: []
    })
    t.entries.push(...(table?.entries ?? []).filter((e) => familyOf(e.model) === family))
  }
  return held
}

const isNum = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x)
const isRecord = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x)

/** One price entry as priceUsd reads it. */
function validEntry(e: unknown): boolean {
  if (!isRecord(e)) return false
  const lc = e.longContext
  return (
    typeof e.model === 'string' &&
    typeof e.unit === 'string' &&
    isNum(e.per) &&
    (e.usd === undefined || isNum(e.usd)) &&
    (e.credits === undefined || isNum(e.credits)) &&
    (lc === undefined || (isRecord(lc) && isNum(lc.aboveTokens) && isNum(lc.usd)))
  )
}

/** Held prices as written (1.9.1): every model a string, every table's every entry whole. */
export function validHeld(h: unknown): h is HeldPrices {
  if (!isRecord(h) || !Array.isArray(h.models) || !isRecord(h.tables)) return false
  if (!h.models.every((m) => typeof m === 'string')) return false
  return Object.values(h.tables).every(
    (t) =>
      isRecord(t) &&
      Array.isArray(t.entries) &&
      t.entries.every(validEntry) &&
      (t.creditUsd === undefined || isNum(t.creditUsd))
  )
}

/**
 * The tables a held request settles with (1.9.1): a model it named has only
 * the prices it had then; any other model, and a request held before 1.9.1
 * (no held prices) or with a record that can't be read, has today's.
 */
export function asHeld(tables: PriceTables, held: HeldPrices | undefined): PriceTables {
  // Read from the journal: all of it is checked first, and anything wrong in
  // any part means today's prices for the whole job (round 1 of the review).
  if (!validHeld(held)) return tables
  const out: PriceTables = { ...tables }
  for (const [provider, h] of Object.entries(held.tables)) {
    const now = tables[provider]
    const named = (e: PriceEntry): boolean =>
      held.models.includes(`${provider}:${familyOf(e.model)}`)
    out[provider] = {
      provider,
      checked: now?.checked ?? '',
      sources: now?.sources ?? [],
      ...(h.creditUsd !== undefined ? { creditUsd: h.creditUsd } : {}),
      entries: [...h.entries, ...(now?.entries ?? []).filter((e) => !named(e))]
    }
  }
  return out
}

/** Two costs added up (an estimate stays an estimate). */
export function addCosts(a: Cost, b: Cost): Cost {
  return {
    lines: [...a.lines, ...b.lines],
    usd: a.usd + b.usd,
    unknown: a.unknown || b.unknown,
    ...(a.estimated || b.estimated ? { estimated: true } : {})
  }
}

/** Spend per provider (USD of known prices). */
export function byProvider(cost: Cost): Record<ProviderId, number> {
  const out: Record<ProviderId, number> = {}
  for (const l of cost.lines) out[l.model.provider] = (out[l.model.provider] ?? 0) + (l.usd ?? 0)
  return out
}

/** Spend per category (chat tokens, images, video) shown separately. */
export function byCategory(cost: Cost): Record<'chat' | 'image' | 'video', number> {
  const out = { chat: 0, image: 0, video: 0 }
  for (const l of cost.lines) out[l.category] += l.usd ?? 0
  return out
}

/** Usage lines with a zero quantity dropped (they cost nothing and clutter the breakdown). */
export function usage(
  category: UsageLine['category'],
  model: ModelRef,
  parts: Partial<Record<PriceUnit, number | undefined>>,
  contextTokens?: number
): UsageLine[] {
  const out: UsageLine[] = []
  for (const [unit, q] of Object.entries(parts) as [PriceUnit, number | undefined][]) {
    if (q === undefined || !Number.isFinite(q) || q <= 0) continue
    out.push({ category, model, unit, quantity: q, ...(contextTokens ? { contextTokens } : {}) })
  }
  return out
}

/**
 * `usd` held for a request, split by provider like its cost (what's under way
 * counts against each provider's own budget and credit). Undefined when the
 * cost has no lines (then it counts against every provider: the safe side).
 */
export function shareByProvider(cost: Cost, usd: number): Record<ProviderId, number> | undefined {
  const lines = (cost.lines ?? []).filter((l) => l.model?.provider)
  if (!lines.length) return undefined
  const by: Record<ProviderId, number> = {}
  for (const l of lines) by[l.model.provider] = (by[l.model.provider] ?? 0) + (l.usd ?? 0)
  const ids = Object.keys(by)
  const total = Object.values(by).reduce((s, v) => s + v, 0)
  const out: Record<ProviderId, number> = {}
  for (const id of ids) out[id] = total > 0 ? (by[id] / total) * usd : usd / ids.length
  return out
}

/** Spend per provider and kind (chat, image, video). */
export function byProviderCategory(
  cost: Cost
): Record<ProviderId, Partial<Record<'chat' | 'image' | 'video', number>>> {
  const out: Record<ProviderId, Partial<Record<'chat' | 'image' | 'video', number>>> = {}
  for (const l of cost.lines) {
    const p = (out[l.model.provider] ??= {})
    p[l.category] = (p[l.category] ?? 0) + (l.usd ?? 0)
  }
  return out
}
