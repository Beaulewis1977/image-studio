// Where this page runs: the PC's window (window.studio is the preload
// bridge), or the phone companion's web app (Phase 6: window.studio talks to
// the PC over HTTPS). Read at call time, so modules loaded before the phone
// app marks itself still see it. No DOM here (Node tests import it).

import type { ConfirmNeed } from '@shared/chat'
import { phoneMayConfirm, type PhonePolicy } from '@shared/gate'

declare global {
  var __studioPhone: boolean | undefined
}

/** The phone companion's web app (PC-only actions are hidden there). */
export function onPhone(): boolean {
  return globalThis.__studioPhone === true
}

let policy: PhonePolicy = { confirmOnPc: true }

/** The PC's Settings → Phone & remote, as the phone last heard (/api/me). */
export function setPhonePolicy(p: PhonePolicy): void {
  policy = p
}

let readOnly = false
const readOnlyListeners = new Set<() => void>()

/** The phone is read-only (Settings → Phone & remote, as the phone last heard): no writes shown. */
export function setPhoneReadOnly(v: boolean): void {
  if (readOnly === v) return
  readOnly = v
  readOnlyListeners.forEach((cb) => cb())
}

/** Called when the read-only flag changes (for useSyncExternalStore: open messages re-render). */
export function subscribePhoneReadOnly(cb: () => void): () => void {
  readOnlyListeners.add(cb)
  return () => readOnlyListeners.delete(cb)
}

/** On the phone in read-only mode (the PC refuses its writes anyway). */
export function phoneReadOnly(): boolean {
  return onPhone() && readOnly
}

/**
 * On the phone: only the PC can OK this card (it shows "Confirm this on your
 * PC" instead of the button). The PC checks it again whatever the phone shows.
 */
export function onlyOnPc(need: ConfirmNeed | null | undefined): boolean {
  return onPhone() && !!need && !need.blocked && !phoneMayConfirm(need, policy)
}
