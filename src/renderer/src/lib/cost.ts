// Showing costs: dollars to the cent (fractions of a cent for small ones),
// "unknown" when a price isn't known, and "estimate" when it's estimated.

import { byCategory } from '@shared/pricing'
import type { Cost } from '@shared/providers/types'

export function usd(n: number): string {
  if (n === 0) return '$0.00'
  // A real cost too small to show in tenths of a cent (never "$0.000").
  if (n > 0 && n < 0.001) return '<$0.001'
  if (n < 0.01) return `$${n.toFixed(3)}`
  if (n < 100) return `$${n.toFixed(2)}`
  return `$${Math.round(n)}`
}

export function formatCost(c: Cost | undefined): string {
  if (!c) return '—'
  if (c.unknown && c.usd === 0) return 'unknown'
  return `${usd(c.usd)}${c.unknown ? ' + unknown' : ''}`
}

/** "Chat $0.01 · Images $0.04" (chat tokens, images and video shown separately). */
export function costBreakdown(c: Cost | undefined): string {
  if (!c) return ''
  const b = byCategory(c)
  return [
    b.chat ? `Chat ${usd(b.chat)}` : null,
    b.image ? `Images ${usd(b.image)}` : null,
    b.video ? `Video ${usd(b.video)}` : null,
    c.unknown ? 'some prices unknown' : null,
    c.estimated ? 'estimate' : null
  ]
    .filter(Boolean)
    .join(' · ')
}
