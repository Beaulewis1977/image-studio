// A session's runner state and a reply under way (shared by the chat service
// and the code that holds, charges and releases money for it, paid-work.ts).
// Moved here unchanged from service.ts.

import type { ConfirmNeed, Message } from '@shared/chat'
import type { JobHandle, Provider } from '../providers/types'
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
   * failed after it may have been charged (1.9.2), so it isn't asked for again.
   */
  endsAfterStep?: 'limits' | 'charged'
  provider?: Provider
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
   * What you confirmed, as `<message or retry key>#<reason>`: an OK covers the
   * reasons it was shown, and only those (never the daily cap).
   */
  confirmed: Set<string>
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

/** Record your OK for `key`: what the card showed (its items). */
export function approve(
  rt: Pick<Runtime, 'confirmed'>,
  key: string,
  need: ConfirmNeed | undefined
): void {
  for (const r of need ? (need.items ?? [need.item ?? need.reason]) : [])
    rt.confirmed.add(`${key}#${r}`)
}

/** What you OK'd for `key`. */
export function approvedFor(rt: Pick<Runtime, 'confirmed'>, key: string): Set<string> {
  const out = new Set<string>()
  for (const k of rt.confirmed) if (k.startsWith(`${key}#`)) out.add(k.slice(key.length + 1))
  return out
}

/** Forget the OKs for `key` (it was sent, or removed). */
export function forget(rt: Pick<Runtime, 'confirmed'>, key: string): void {
  for (const k of [...rt.confirmed]) if (k.startsWith(`${key}#`)) rt.confirmed.delete(k)
}

/** What you OK'd for `key`, forgotten as it's taken: an OK used this way works once. */
export function takeApproval(rt: Pick<Runtime, 'confirmed'>, key: string): Set<string> {
  const out = approvedFor(rt, key)
  forget(rt, key)
  return out
}
