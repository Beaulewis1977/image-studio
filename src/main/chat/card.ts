// A card that asks for your OK (1.10.2): an OK counts only for the card it
// was given on. Every card you can OK (a waiting message, a Retry, a Next
// step and a tool card) gets its own id when it's shown, and an OK names the
// card it was given on: an OK for any other card isn't counted (nothing is
// approved, held or sent). Skip, Cancel and Remove need no id (they never
// spend).

import { randomUUID } from 'node:crypto'
import type { ConfirmNeed } from '@shared/chat'

/** An OK given on a card that isn't the one showing now. */
export const CARD_CHANGED =
  'This card changed before your OK reached it, so that OK wasn’t counted. Check the card again.'

/** The card as it's shown: with an id of its own (a new one each time it's shown). */
export function showCard(need: ConfirmNeed): ConfirmNeed {
  return { ...need, card: randomUUID() }
}

/**
 * Throws unless `named` is the card showing now. A card with no id (saved
 * before 1.10.2) is handled by the caller: its OK approves nothing.
 */
export function checkCard(shown: ConfirmNeed | undefined, named: string | undefined): void {
  if (shown?.card && shown.card !== named) throw new Error(CARD_CHANGED)
}
