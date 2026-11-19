// The spending gate (CLAUDE.md hard rule 4, with your Phase 2 choices). Every
// message and tool call shows its estimate; it asks first only when:
//   - the estimate is over your per-request limit (Settings → Billing),
//   - the price isn't known,
//   - it's a video,
//   - or it's a Retry of something that may already have been charged.
// The daily cap (off by default) is a hard stop: above it nothing is sent,
// and it can't be confirmed past (the phone can't either). Phase 5 adds
// monthly budgets per provider and overall on top. Pure function.

import type { ConfirmNeed } from './chat'
import type { Cost } from './providers/types'
import type { SpendingSettings } from './types'

export interface GateInput {
  estimate: Cost
  spending: SpendingSettings
  /** Spent today, and reserved by requests under way. */
  today: { spent: number; reserved: number }
  video?: boolean
  /** A Retry of a request that may already have been charged. */
  mayChargeAgain?: boolean
}

function usd(n: number): string {
  return n >= 10 ? `$${n.toFixed(0)}` : n >= 0.1 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`
}

export function gate(i: GateInput): ConfirmNeed | null {
  const est = i.estimate.usd
  const cap = i.spending.dailyCap
  if (cap.enabled && i.estimate.unknown)
    return {
      reason: 'daily-cap',
      estimateUsd: est,
      limitUsd: cap.usd,
      blocked: true,
      message: `Part of the price isn’t known, so your daily cap of ${usd(cap.usd)} couldn’t hold this request (it’s a hard stop). Pick a model whose price is known, or turn the cap off in Settings → Billing & budget.`
    }
  if (cap.enabled) {
    const after = i.today.spent + i.today.reserved + est
    if (after > cap.usd)
      return {
        reason: 'daily-cap',
        estimateUsd: est,
        limitUsd: cap.usd,
        blocked: true,
        message: `This would go over your daily cap of ${usd(cap.usd)} (spent today: ${usd(i.today.spent + i.today.reserved)}, this: about ${usd(est)}). Raise the cap in Settings → Billing & budget, or wait until tomorrow.`
      }
  }
  if (i.mayChargeAgain)
    return {
      reason: 'may-charge-again',
      estimateUsd: est,
      message: `The first try may already have been charged. Sending again costs about ${usd(est)} more.`
    }
  if (i.video)
    return {
      reason: 'video',
      estimateUsd: est,
      message: `Video is expensive: about ${usd(est)}${i.estimate.unknown ? ' (some of it unknown)' : ''}.`
    }
  if (i.estimate.unknown)
    return {
      reason: 'unknown-price',
      estimateUsd: est,
      message: `Part of the price isn’t known${est > 0 ? ` (the known part is about ${usd(est)})` : ''}, so it may cost more than shown.`
    }
  if (est > i.spending.askAboveUsd)
    return {
      reason: 'over-limit',
      estimateUsd: est,
      limitUsd: i.spending.askAboveUsd,
      message: `About ${usd(est)}, over your ${usd(i.spending.askAboveUsd)} per-request limit.`
    }
  return null
}
