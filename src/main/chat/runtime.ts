// A session's runner state and a reply under way (shared by the chat service
// and the code that holds, charges and releases money for it, paid-work.ts).
// Moved here unchanged from service.ts.

import type { ConfirmNeed, Message } from '@shared/chat'
import type { ImageFacts, JobHandle, Provider } from '../providers/types'
import type { SessionLog } from './session-log'

export interface Live {
  abort: AbortController
  userId: string
  assistantId: string
  /**
   * Tools you declined (Skip) in this reply: not offered again in its later
   * steps, and a call to one gets no new card.
   */
  declined?: Set<string>
  /**
   * A custom endpoint's image model made (or was asked for) an image in this
   * reply: one image per send, so any later image call is refused (Phase 10a).
   */
  imageCalled?: boolean
  /** What your OK for its message covered (a Direct clip's gate runs again with it before it's sent). */
  okd?: string[]
  /**
   * The limit settings at the last gate decision for its request (limitSnapshot):
   * your OK for the message (or the gate passing without one), then each later
   * step's own gate. The final check compares them right before every paid
   * request is sent (1.8.3 Direct images; every request from 1.9.1). A reply
   * picked up after a restart takes them when it's picked up.
   */
  limits: string
  /**
   * The reply ends after this step, and no other tool call in it runs (a new
   * message is needed): 'limits', the final limits check refused a send in it
   * (1.8.3; a new message needs a new OK); 'charged', a paid tool call in it
   * failed after it may have been charged (1.9.2), so it isn't asked for again;
   * 'files', a folder something in it was read from (and sent) may no longer
   * be read (Phase 12b, round 1 of the review): its next request isn't sent;
   * 'drawn', a code drawing's one request made its call (1.14.0).
   */
  endsAfterStep?: 'limits' | 'charged' | 'files' | 'drawn'
  /**
   * A tool that saves a drawing (draw_svg, edit_svg, animate_svg) was called in
   * the answer being worked through: only its first such call runs (1.14.0).
   */
  drew?: boolean
  provider?: Provider
  /** Why the chat model wouldn't take a picture a tool would return now (its provider's limits), or null. */
  imageProblem?: (img: ImageFacts) => string | null
  handle?: JobHandle
  /** Why it's being stopped. */
  stopping?: 'stop' | 'now'
  /** Started from the phone (its message, or a Retry there): no convert_media. */
  phone?: boolean
  /** The reply's last request was settled and the reply saved as done: nothing after that can fail it. */
  finished?: boolean
  /** The chat round or Direct request under way, and what was held for it. */
  current?: { jobId: string; hold: number }
  /**
   * The chat round being streamed right now: the bytes of text that came and
   * whether an image started (what a stop holds), and whether it runs in the
   * provider's background (closing the connection doesn't stop it there).
   */
  round?: {
    jobId: string
    outBytes: number
    image: boolean
    /** It has the provider's own image tool (else no image can start). */
    mayImage: boolean
    background: boolean
  }
  /** It was cancelled at the provider already (not again). */
  cancelled?: boolean
  /** Its round's cancel was tried (and retried) already: not again on the way out. */
  cancelTried?: boolean
  /** The app is quitting: the reply stays as it is on disk (picked up at the next start). */
  quitting?: boolean
  /** The turn running it (resolves when it has ended, however it ends). */
  done?: Promise<void>
}

export interface Runtime {
  log: SessionLog
  live?: Live
  /** The queue doesn't move by itself (after a restart, or while a message waits for your OK). */
  paused: boolean
  /**
   * What you confirmed, by message (or `retry:<reply id>`): an OK covers the
   * reasons its card showed, and only those (never the daily cap), and only
   * for the request its card was worked out for (1.10.2).
   */
  confirmed: Map<string, Approval>
  /** Cards in a reply (a tool call, a Next step) waiting for your OK. */
  waiters: Map<string, Waiter>
}

/**
 * A card in a reply waiting for your answer (1.10.2): an OK counts only when
 * it names this card (the one showing now); Skip always does.
 */
export interface Waiter {
  card: string
  done: (ok: boolean) => void
}

/** A reply's end: saved with its last request. */
export function finished(m: Message): Message {
  return {
    ...m,
    status: 'done',
    charged: undefined,
    jobId: undefined,
    error: undefined,
    stopping: undefined
  }
}

/**
 * Your OK for a waiting message or a Retry: what its card showed (its items)
 * and the request it bound (1.10.2: `binds`, the card's fingerprint).
 */
export interface Approval {
  binds?: string
  items: Set<string>
}

/**
 * Record your OK for `key`: what the card showed (its items), for the request
 * it bound. OKs for the same request add up; one for another request replaces them.
 */
export function approve(
  rt: Pick<Runtime, 'confirmed'>,
  key: string,
  need: ConfirmNeed | undefined
): void {
  if (!need) return
  const items = need.items ?? [need.item ?? need.reason]
  const had = rt.confirmed.get(key)
  if (had && had.binds === need.binds) for (const r of items) had.items.add(r)
  else rt.confirmed.set(key, { binds: need.binds, items: new Set(items) })
}

/**
 * What an OK covers for a request whose fingerprint is `binds`: its items
 * when its card bound that same request, else nothing (1.10.2).
 */
export function covering(a: Approval | undefined, binds: string | undefined): Set<string> {
  return a && a.binds !== undefined && a.binds === binds ? new Set(a.items) : new Set()
}

/** What you OK'd for `key`, for the request whose fingerprint is `binds`. */
export function approvedFor(
  rt: Pick<Runtime, 'confirmed'>,
  key: string,
  binds: string | undefined
): Set<string> {
  return covering(rt.confirmed.get(key), binds)
}

/** Forget the OKs for `key` (it was sent, or removed). */
export function forget(rt: Pick<Runtime, 'confirmed'>, key: string): void {
  rt.confirmed.delete(key)
}

/** Your OK for `key`, forgotten as it's taken: an OK used this way works once. */
export function takeApproval(rt: Pick<Runtime, 'confirmed'>, key: string): Approval | undefined {
  const a = rt.confirmed.get(key)
  forget(rt, key)
  return a
}
