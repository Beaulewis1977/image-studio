// The spending gate (CLAUDE.md hard rule 4, with your Phase 2 and Phase 5
// choices). Every message and tool call shows its estimate; it asks first
// only when:
//   - a monthly budget with a hard stop would be passed (on the PC you can
//     "Send anyway"; from the phone it waits for the PC),
//   - part of it would be billed to your card (Settings → Billing & budget),
//   - the estimate is over your per-request limit,
//   - the price isn't known,
//   - it's a video,
//   - or it's a Retry of something that may already have been charged.
// The daily cap (off by default) is a hard stop: above it nothing is sent,
// and it can't be confirmed past (the phone can't either). Video isn't counted
// or blocked by it (Phase 9b, approved 2026-11-28): the video budget is its
// stop, and every video asks first. Pure functions.
//
// From the phone (Phase 6) the same reasons ask, and the card says when only
// the PC can OK it (pcOnly): a budget's hard stop, a card charge, video, an
// unknown price (1.9.0) and an add-on's approval always; the rest too while
// "Confirm on PC" is on.
// ChatService.confirm checks it again with phoneMayConfirm.

import type { ConfirmNeed } from './chat'
import { warnLevel, type BudgetLine, type CardCheck } from './billing'
import { byProvider } from './pricing'
import type { Cost } from './providers/types'
import type { SpendingSettings } from './types'

/** Where a request comes from (the phone companion sends 'phone'). */
export type RequestOrigin = 'pc' | 'phone'

/** Settings → Phone & remote: what the phone may OK by itself. */
export interface PhonePolicy {
  /** On (the default): every OK comes from the PC. */
  confirmOnPc: boolean
}

/**
 * The only reasons the phone may OK, and only while "Confirm on PC" is off.
 * Not an unknown price (1.9.0, approved 2026-12-13): it isn't counted in your
 * budgets, so it's OK'd on the PC only.
 */
const PHONE_MAY_OK: ReadonlySet<string> = new Set(['over-limit', 'may-charge-again'])

export interface GateInput {
  estimate: Cost
  spending: SpendingSettings
  /** Spent today, and reserved by requests under way. */
  today: { spent: number; reserved: number }
  /** The monthly budgets that are on (Phase 5). */
  budgets?: BudgetLine[]
  /** The part billed to your card (Phase 5). */
  card?: CardCheck
  origin?: RequestOrigin
  /** With origin 'phone': Settings → Phone & remote (missing: Confirm on PC is on). */
  phone?: PhonePolicy
  video?: boolean
  /** A video: its length and resolution as sent ("5 s, 720p"), said in its OK (1.10.1). */
  clip?: string
  /**
   * A video: the most it can cost. When given, it's what every check counts
   * (the daily cap, each budget, the card, your per-request limit, the 75/90%
   * warnings); the estimate is only said with it ("about …, at most …").
   */
  bound?: Cost
  /** A Retry of a request that may already have been charged. */
  mayChargeAgain?: boolean
}

function usd(n: number): string {
  return n >= 10 ? `$${n.toFixed(0)}` : n >= 0.1 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`
}

/** A budget's share of this request (the whole of it for the overall budget; its video for the video budget). */
function partOf(b: BudgetLine, estimate: Cost): number {
  if (b.scope === 'overall') return estimate.usd
  if (b.scope === 'video') return videoPart(estimate)
  return byProvider(estimate)[b.scope] ?? 0
}

/** The video part of an estimate (USD of its known prices). */
export function videoPart(estimate: Cost): number {
  return (estimate.lines ?? []).reduce((s, l) => s + (l.category === 'video' ? (l.usd ?? 0) : 0), 0)
}

/**
 * What of an estimate the daily cap counts: everything but video. Unknown
 * when a price it counts isn't known (a video's unknown price is the video
 * budget's, and every video asks anyway).
 */
export function capPart(estimate: Cost, video?: boolean): { usd: number; unknown: boolean } {
  const lines = estimate.lines ?? []
  if (video && !lines.some((l) => l.category !== 'video')) return { usd: 0, unknown: false }
  return { usd: estimate.usd - videoPart(estimate), unknown: estimate.unknown }
}

/**
 * Every reason this request needs your OK, in order (a hard stop that can't
 * be confirmed here comes alone). An OK covers what it was shown, and
 * only those: one that shows up later (another chat filled the budget while
 * this one waited) asks again.
 */
export function gateAll(i: GateInput): ConfirmNeed[] {
  // What's checked: a video's bound (the most it can cost), else the estimate.
  const chk = i.bound ?? i.estimate
  const est = chk.usd
  const cap = i.spending.dailyCap
  const forCap = capPart(chk, i.video)
  if (cap.enabled && forCap.unknown)
    return [
      {
        reason: 'daily-cap',
        estimateUsd: est,
        limitUsd: cap.usd,
        blocked: true,
        message: `Part of the price isn’t known, so your daily cap of ${usd(cap.usd)} couldn’t hold this request (it’s a hard stop). Pick a model whose price is known, or turn the cap off in Settings → Billing & budget.`
      }
    ]
  if (cap.enabled && (forCap.usd > 0 || !i.video)) {
    const after = i.today.spent + i.today.reserved + forCap.usd
    if (after > cap.usd)
      return [
        {
          reason: 'daily-cap',
          estimateUsd: est,
          limitUsd: cap.usd,
          blocked: true,
          message: `This would go over your daily cap of ${usd(cap.usd)} (spent today: ${usd(i.today.spent + i.today.reserved)}, this: about ${usd(est)}). Raise the cap in Settings → Billing & budget, or wait until tomorrow.`
        }
      ]
  }
  const out: ConfirmNeed[] = []
  for (const b of i.budgets ?? []) {
    // The batch budget is only for batch chunks (batchCheck).
    if (b.scope === 'batch') continue
    const part = partOf(b, chk)
    if (b.scope === 'video' && !(part > 0) && !i.video) continue
    if (b.scope !== 'overall' && !(part > 0) && !chk.unknown) continue
    const used = b.spentUsd + b.reservedUsd
    if (!b.hardStop || used + part <= b.limitUsd) continue
    const what = `your ${b.scope === 'overall' ? 'overall' : b.scope === 'video' ? 'video' : b.label} budget of ${usd(b.limitUsd)} (used: ${usd(used)}, this: about ${usd(part)})`
    out.push({
      reason: 'budget',
      item: `budget:${b.scope}`,
      estimateUsd: est,
      limitUsd: b.limitUsd,
      message: `This would go over ${what}. It’s a hard stop: send it anyway?`
    })
  }
  if (i.mayChargeAgain)
    out.push({
      reason: 'may-charge-again',
      estimateUsd: est,
      message: `The first try may already have been charged. Sending again costs about ${usd(est)} more.`
    })
  if (i.card && i.card.cardUsd > 0)
    out.push({
      reason: 'billed-to-card',
      // An OK for it covers up to this amount on the card (more asks again).
      item: `${CARD_ITEM}${i.card.cardUsd.toFixed(4)}`,
      estimateUsd: est,
      message:
        `About ${usd(i.card.cardUsd)} of this is billed to your card. ${i.card.notes.join(' ')}`.trim()
    })
  if (i.video) {
    // Its card says the budgets its bound takes past 75% or 90% (a clip always has a bound).
    const warned = i.bound ? spendWarnings(chk, i.budgets ?? [], undefined, i.spending.warnAt) : []
    out.push({
      reason: 'video',
      estimateUsd: est,
      message: `Video is expensive: ${i.clip ? `${i.clip}, ` : ''}about ${usd(i.estimate.usd)}${est > i.estimate.usd + 0.0005 ? `, at most ${usd(est)}` : ''}${chk.unknown ? ' (some of it unknown)' : ''}.${warned.map((w) => ` ${w.message}`).join('')}`
    })
  }
  if (chk.unknown)
    out.push({
      reason: 'unknown-price',
      estimateUsd: est,
      message: unknownPriceMessage(est, i.budgets, i.video)
    })
  if (est > i.spending.askAboveUsd)
    out.push({
      reason: 'over-limit',
      estimateUsd: est,
      limitUsd: i.spending.askAboveUsd,
      message: `About ${usd(est)}, over your ${usd(i.spending.askAboveUsd)} per-request limit.`
    })
  return i.origin === 'phone' ? out.map((n) => forPhone(n, i.phone)) : out
}

/**
 * The card for a request whose price isn't set (1.9.0): it isn't counted in
 * your budgets (only a part with a price is), and any budget that has already
 * reached its hard stop is named.
 */
export function unknownPriceMessage(
  knownUsd: number,
  budgets: readonly BudgetLine[] | undefined,
  video?: boolean
): string {
  const stopped = (budgets ?? [])
    .filter(
      (b) =>
        b.scope !== 'batch' &&
        (b.scope !== 'video' || video) &&
        b.hardStop &&
        b.spentUsd + b.reservedUsd >= b.limitUsd
    )
    .map(
      (b) =>
        `your ${b.scope === 'overall' ? 'overall' : b.scope === 'video' ? 'video' : b.label} budget of ${usd(b.limitUsd)}`
    )
  return (
    `Price not set: this request isn’t counted in your budgets${knownUsd > 0 ? ` (only its part with a price, about ${usd(knownUsd)})` : ''}, so it may cost more than shown.` +
    (stopped.length ? ` Already at its hard stop: ${stopped.join(', ')}.` : '')
  )
}

/**
 * The daily cap stopped an image request at its bound (the most it can cost)
 * right before it was sent (1.8.3): what it needed and what's left, with
 * the numbers.
 */
export function capRoomMessage(label: string, needUsd: number, leftUsd: number): string {
  const left = leftUsd > 0 ? usd(leftUsd) : '$0'
  return `${label} needs up to ${usd(needUsd)} of room under your daily cap (${left} left today). Nothing was sent or charged. Raise the cap in Settings → Billing & budget.`
}

/**
 * The limit settings an OK was given under (1.8.3): the per-request "ask
 * above" threshold, the daily cap (on/off and amount) and every budget's
 * on/off, amount and hard stop (overall, video, batch, each provider). A
 * paid Gemini image request compares it again right before it's sent: any
 * difference stops it. Credits aren't in it (their balance can change on
 * its own).
 */
export function limitSnapshot(s: SpendingSettings): string {
  const b = (l: { enabled: boolean; usd: number; hardStop: boolean }) => [
    l.enabled,
    l.usd,
    l.hardStop
  ]
  return JSON.stringify({
    askAbove: s.askAboveUsd,
    dailyCap: [s.dailyCap.enabled, s.dailyCap.usd],
    overall: b(s.overall),
    video: b(s.video),
    batch: b(s.batch),
    providers: Object.keys(s.providers)
      .sort()
      .map((id) => [id, b(s.providers[id].budget)])
  })
}

/** A need asked from the phone: marked when only the PC can OK it. */
export function forPhone(n: ConfirmNeed, p: PhonePolicy | undefined): ConfirmNeed {
  return n.blocked || phoneMayConfirm(n, p) ? n : { ...n, pcOnly: true }
}

/**
 * May the phone OK this card? Never a hard stop, a budget's hard stop, a
 * card charge, video or an add-on's approval; the rest only while "Confirm
 * on PC" is off (no policy: it's on).
 */
export function phoneMayConfirm(n: ConfirmNeed | null | undefined, p?: PhonePolicy): boolean {
  if (!n || n.blocked || !p || p.confirmOnPc) return false
  return needItems(n).every((it) => PHONE_MAY_OK.has(it))
}

/**
 * The gate's answer: null (it goes), or one card for your OK. The first
 * reason leads; `items` lists everything its OK covers, and the message says
 * them all.
 */
export function gate(i: GateInput): ConfirmNeed | null {
  return combineNeeds(gateAll(i))
}

export function combineNeeds(needs: readonly ConfirmNeed[]): ConfirmNeed | null {
  const [first] = needs
  if (!first) return null
  return {
    ...first,
    items: needs.map(itemOf),
    ...(needs.length > 1 ? { message: needs.map((n) => n.message).join(' ') } : {}),
    ...(needs.some((n) => n.pcOnly) ? { pcOnly: true } : {})
  }
}

const CARD_ITEM = 'billed-to-card@'

/** What one card's OK is for: a reason, one budget (`budget:<scope>`), or card charges up to an amount. */
function itemOf(n: ConfirmNeed): string {
  return n.item ?? n.reason
}

/** What an OK for this card covers. */
export function needItems(n: ConfirmNeed): string[] {
  return n.items ?? [itemOf(n)]
}

/** Items your OK for an add-on's approval card can cover: never a budget's hard stop or a card charge (they need their own OK). */
export function approvalCovers(n: ConfirmNeed | null): string[] {
  return n
    ? needItems(n).filter((it) => !it.startsWith('budget:') && !it.startsWith(CARD_ITEM))
    : []
}

/** Approved, if `approved` has it: a card charge up to at least this amount counts. */
function covered(approved: ReadonlySet<string>, item: string): boolean {
  if (!item.startsWith(CARD_ITEM)) return approved.has(item)
  const usd = Number(item.slice(CARD_ITEM.length))
  for (const a of approved)
    if (a.startsWith(CARD_ITEM) && Number(a.slice(CARD_ITEM.length)) >= usd - 0.005) return true
  return false
}

/** The items of `need` that `approved` doesn't cover (empty: the OK still holds). */
export function uncovered(need: ConfirmNeed | null, approved: ReadonlySet<string>): string[] {
  return need ? needItems(need).filter((it) => !covered(approved, it)) : []
}

/** A warning shown with the estimate (it doesn't ask). `key`: shown once per period as a toast. */
export interface SpendWarning {
  key: string
  message: string
}

/**
 * Budgets this request takes past 75% or 90% (your warnAt), and credit notes
 * that don't ask (a credit about used up, with no paid credits to fall back on).
 */
export function spendWarnings(
  estimate: Cost,
  budgets: readonly BudgetLine[],
  card: CardCheck | undefined,
  warnAt: readonly number[]
): SpendWarning[] {
  const out: SpendWarning[] = []
  for (const b of budgets) {
    if (b.scope === 'batch') continue
    const after = b.spentUsd + b.reservedUsd + partOf(b, estimate)
    const level = warnLevel(after / b.limitUsd, warnAt)
    if (!level) continue
    const name = b.scope === 'overall' ? 'Overall' : b.label
    out.push({
      key: `${b.scope}:${level}:${b.range.start}`,
      message:
        after > b.limitUsd
          ? `${name} budget: over ${usd(b.limitUsd)} (${usd(after)} with this).`
          : `${name} budget: ${Math.floor((after / b.limitUsd) * 100)}% of ${usd(b.limitUsd)} used with this.`
    })
  }
  if (card && !(card.cardUsd > 0))
    for (const n of card.notes) out.push({ key: `credit:${n}`, message: n })
  return out
}

/** The button that confirms a request waiting for your OK. */
export function confirmLabel(need: ConfirmNeed, fallback = 'Send'): string {
  if (need.reason === 'budget') return 'Send anyway'
  if (need.reason === 'billed-to-card') return 'Send (billed to card)'
  return fallback
}

// ─── Batch chunks (Phase 15, approved 2026-12-04) ───────────────────────

/** A budget that stops a batch chunk: which one, and what to do. */
export interface BatchBlock {
  scope: string
  label: string
  message: string
}

export interface BatchCheck {
  /** Budgets this chunk would go over that have a hard stop (no override): it can't be sent. */
  blocks: BatchBlock[]
  /** Budgets past your warning levels with this chunk (it can be sent). */
  warnings: string[]
  /** Each warning's budget and level (`scope:75`, `scope:over`): what your OK covers. */
  levels: string[]
  /** Part billed to your card, and credit notes. */
  card: CardCheck
}

/**
 * A batch chunk against the budgets, at the most it can cost (`boundUsd`).
 * It counts toward the batch budget, the OpenAI budget and the overall one,
 * never the daily cap (or the video budget). Over any hard stop it's blocked
 * outright (no "Send anyway"), and the block says which budget.
 */
export function batchCheck(
  boundUsd: number,
  budgets: readonly BudgetLine[],
  card: CardCheck,
  warnAt: readonly number[]
): BatchCheck {
  const blocks: BatchBlock[] = []
  const warnings: string[] = []
  const levels: string[] = []
  for (const b of budgets) {
    if (b.scope === 'video') continue
    const used = b.spentUsd + b.reservedUsd
    const after = used + boundUsd
    const name = b.scope === 'batch' ? 'batch' : b.scope === 'overall' ? 'overall' : `${b.label}`
    const where = b.scope === 'batch' ? 'Settings → Batch' : 'Settings → Billing & budget'
    if (after > b.limitUsd && b.hardStop) {
      blocks.push({
        scope: b.scope,
        label: b.scope === 'batch' ? 'Batch' : b.scope === 'overall' ? 'Overall' : b.label,
        message: `It would go over your ${name} budget of ${usd(b.limitUsd)} (used: ${usd(used)}, this chunk: up to ${usd(boundUsd)}). Raise it in ${where}, or send a smaller chunk.`
      })
      continue
    }
    const level = warnLevel(after / b.limitUsd, warnAt)
    if (!level) continue
    levels.push(`${b.scope}:${after > b.limitUsd ? 'over' : level}`)
    const label = b.scope === 'batch' ? 'Batch' : b.scope === 'overall' ? 'Overall' : b.label
    warnings.push(
      after > b.limitUsd
        ? `${label} budget: over ${usd(b.limitUsd)} (${usd(after)} with this chunk at most).`
        : `${label} budget: ${Math.floor((after / b.limitUsd) * 100)}% of ${usd(b.limitUsd)} with this chunk at most.`
    )
  }
  return { blocks, warnings, levels, card }
}
