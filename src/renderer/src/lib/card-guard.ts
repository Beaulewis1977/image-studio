// A newly shown card's OK (1.10.2, Codex round 1 of PR #50): for a moment
// after a card appears, its OK ignores presses (a click or a key). The second
// click of a double-click lands on the card that replaced the one you
// clicked (it renders under the pointer within about 50 ms): it's ignored,
// so one double-click is never two OKs. PC and phone (the same components).

import { useCallback, useLayoutEffect, useRef } from 'react'

/** How long a newly shown card's OK ignores presses (ms). */
export const CARD_GUARD_MS = 700

/**
 * For a card's OK: `ready()` says whether a press now counts (the card has
 * been showing for CARD_GUARD_MS). `card` names the card showing (its id, or
 * anything that changes when another card is shown); a new one starts the
 * wait again.
 */
export function useCardGuard(card: string): () => boolean {
  const shownAt = useRef(Number.POSITIVE_INFINITY)
  // Before the card is drawn (no press can come before it).
  useLayoutEffect(() => {
    shownAt.current = Date.now()
  }, [card])
  return useCallback(() => Date.now() - shownAt.current >= CARD_GUARD_MS, [])
}
