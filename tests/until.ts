// Waiting for the event, never the clock (1.8.1). A test that waits for
// background work (a reply going on, a read-back after a restart) waits for
// the change that work makes, not for a time slot: a busy machine makes it
// slower, never makes it fail. The only limit left is the test's own timeout.
//
// 1.8.4: one `until(what, ok, ...signals)` for every kind of wait. Signals only
// observe: a watched method is still the same method, called with the same
// arguments at the same moment, and returns exactly what it returned; the
// check it triggers runs later (on a promise turn), never inside the app's code.

import { onTestFailed } from 'vitest'
import type { JobJournal, JobRecord } from '../src/main/chat/jobs'
import type { ChatService } from '../src/main/chat/service'
import type { SpendLedger } from '../src/main/chat/spend'

/** Calls `again` whenever something it watches may have changed; returns a function that stops it. */
export type Signal = (again: () => void) => () => void

/**
 * Resolves once `ok()` passes: checked now, and again after every signal (one
 * check at a time). It passes when it returns anything but `false` without
 * throwing, so a check can be a condition or the test's own `expect`s; as with
 * vi.waitFor, a throw (a failed expect) means "not yet". If the test fails
 * while it's still waiting (its own timeout), the failure says what it was
 * waiting for, and the last error its check threw.
 */
export function until(what: string, ok: () => unknown, ...signals: Signal[]): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false
    let last: unknown
    let checking: Promise<void> = Promise.resolve()
    const offs: (() => void)[] = []
    try {
      onTestFailed(() => {
        if (done) return
        const why = last === undefined ? '' : ` (its check last said: ${String(last)})`
        throw new Error(`Still waiting for: ${what}${why}`)
      })
    } catch {
      // Not inside a test (a hook): the test's own failure says enough.
    }
    function check(): void {
      checking = checking.then(async () => {
        if (done) return
        try {
          if ((await ok()) === false) return
        } catch (err) {
          last = err
          return
        }
        done = true
        for (const off of offs.splice(0)) off()
        resolve()
      })
    }
    for (const s of signals) offs.push(s(check))
    check()
  })
}

/** Resolves once the journal's record of a job passes `ok` (checked after every change to the journal). */
export function untilJob(
  jobs: JobJournal,
  id: string,
  ok: (j: JobRecord | undefined) => boolean
): Promise<void> {
  return until(`job ${id}: ${String(ok)}`, () => ok(jobs.get(id)), journalChanged(jobs))
}

// ─── Signals ────────────────────────────────────────────────────────────────

/** The chat service reported a change (of one chat, or of any). */
export function chatChanged(chat: ChatService, sid?: string): Signal {
  return (again) =>
    chat.onChange((c) => {
      if (!sid || c.sessionId === sid) again()
    })
}

/** The journal closed (ended or settled) a job. */
export function jobClosed(jobs: JobJournal): Signal {
  return (again) => jobs.onClose(() => again())
}

/** Any job record changed (begun, attached, stopped, settled, resolved…): its record map was written. */
export function journalChanged(jobs: JobJournal): Signal {
  const map = (jobs as unknown as { jobs: Map<string, unknown> }).jobs
  return all([after(map, 'set'), after(map, 'delete')])
}

/** The spending ledger counted a charge or took or let go of a hold. */
export function ledgerChanged(spend: SpendLedger): Signal {
  const l = spend as unknown as {
    rows: unknown[]
    reserved: Map<string, unknown>
    dayHolds: Map<string, unknown>
  }
  return all([
    after(l.rows, 'push'),
    after(l.reserved, 'set'),
    after(l.reserved, 'delete'),
    after(l.dayHolds, 'set'),
    after(l.dayHolds, 'delete')
  ])
}

/** Something was added to this array (a fake server's calls, a socket's events, a test's own log). */
export function pushed(list: unknown[]): Signal {
  return after(list, 'push')
}

/**
 * One of these methods was called: right after it returns, and again once
 * the promise it returned (if any) has settled.
 */
export function called<T extends object>(obj: T, ...names: (keyof T & string)[]): Signal {
  return all(names.map((n) => after(obj, n)))
}

function all(signals: Signal[]): Signal {
  return (again) => {
    const offs = signals.map((s) => s(again))
    return () => offs.forEach((off) => off())
  }
}

// One pass-through wrapper per watched method, shared by every wait on it.
const watched = new WeakMap<object, Map<string, Set<() => void>>>()

function after(obj: object, name: string): Signal {
  return (again) => {
    let byName = watched.get(obj)
    if (!byName) watched.set(obj, (byName = new Map()))
    let listeners = byName.get(name)
    if (!listeners) {
      const set = new Set<() => void>()
      listeners = set
      byName.set(name, set)
      const target = obj as Record<string, unknown>
      const original = target[name] as (...a: unknown[]) => unknown
      const notify = (): void => set.forEach((l) => l())
      // Not enumerable: the watched array or map still compares equal to the
      // same values (toEqual sees no extra key).
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: false,
        writable: true,
        value: function (this: unknown, ...args: unknown[]): unknown {
          const out = original.apply(this, args)
          notify()
          // Seen when it settles; the caller still gets this very promise.
          if (out && typeof (out as Promise<unknown>).then === 'function')
            (out as Promise<unknown>).then(notify, notify)
          return out
        }
      })
    }
    const set = listeners
    set.add(again)
    return () => set.delete(again)
  }
}

/**
 * Work an app method starts without the caller waiting for it (`recover()`'s
 * checks, a `void this.pump()`): counts the calls of these methods from now on,
 * and `ended()` resolves once every call started has settled. Observe only, as
 * the signals: same method, same arguments, same moment, same return value.
 */
export function inFlight(
  obj: object,
  ...names: string[]
): { readonly started: number; ended(what: string, atLeast?: number): Promise<void> } {
  let started = 0
  let settled = 0
  const done: (() => void)[] = []
  const notify = (): void => done.forEach((l) => l())
  const target = obj as Record<string, unknown>
  for (const name of names) {
    const original = target[name] as (...a: unknown[]) => unknown
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function (this: unknown, ...args: unknown[]): unknown {
        started++
        const out = original.apply(this, args)
        if (out && typeof (out as Promise<unknown>).then === 'function') {
          const end = (): void => {
            settled++
            notify()
          }
          ;(out as Promise<unknown>).then(end, end)
        } else {
          settled++
          notify()
        }
        return out
      }
    })
  }
  return {
    get started() {
      return started
    },
    // Once at least `atLeast` calls have started and every one has settled.
    ended: (what, atLeast = 0) =>
      until(
        what,
        () => started >= atLeast && settled === started,
        (again) => {
          done.push(again)
          return () => {
            const i = done.indexOf(again)
            if (i >= 0) done.splice(i, 1)
          }
        }
      )
  }
}

/**
 * What `chat.recover()` starts in the background (asking a provider what a
 * request cost or whether it ended, picking a reply up again): call it before
 * recover(), then `ended()` is when all of it has finished.
 */
export function recoverWork(chat: ChatService): ReturnType<typeof inFlight> {
  return inFlight(chat, 'askLate', 'resumeJob', 'finishSettled')
}

/** What a chat harness (tests/chat-harness.ts) has for the signals below. */
interface HarnessLike {
  chat: ChatService
  jobs: JobJournal
  spend: SpendLedger
  db: { assets: { onChange(fn: () => void): () => void } }
  fake: { calls: unknown[]; responses: { bodies: unknown[] } }
  fakeco: { calls: unknown[]; chats: unknown[] }
  gemini: { calls: unknown[] }
}

/**
 * Anything a chat harness can see changed: a chat, a job, the ledger, an
 * image record, the video clip lock, or a request at one of its fake servers. Taken from the
 * harness as it is now (after a restart, call it again).
 */
export function harnessChanged(h: HarnessLike): Signal {
  return all([
    chatChanged(h.chat),
    // The one-clip lock let go (a clip's stream ended): videoBusy() changed.
    called((h.chat as unknown as { clips: { unlock(key: string): void } }).clips, 'unlock'),
    journalChanged(h.jobs),
    ledgerChanged(h.spend),
    (again) => h.db.assets.onChange(again),
    pushed(h.fake.calls),
    pushed(h.fake.responses.bodies),
    pushed(h.fakeco.calls),
    pushed(h.fakeco.chats),
    pushed(h.gemini.calls)
  ])
}

// ─── Kept from 1.8.1 ────────────────────────────────────────────────────────

/**
 * Resolves once `ok()` is true: checked now, and again after every change the
 * chat service reports for the session (one check at a time).
 */
export function untilChat(
  chat: ChatService,
  sid: string,
  ok: () => boolean | Promise<boolean>
): Promise<void> {
  return until(`a change in chat ${sid}`, ok, chatChanged(chat, sid))
}

/** Resolves when the journal closes (ends or settles) the job: its record is then as it ended. */
export function untilClosed(jobs: JobJournal, jobId: string): Promise<void> {
  return new Promise<void>((resolve) => {
    if (jobs.get(jobId)?.state !== 'running' && jobs.get(jobId)?.state !== 'submitting') {
      resolve()
      return
    }
    const off = jobs.onClose((id) => {
      if (id !== jobId) return
      off()
      resolve()
    })
  })
}

/**
 * Resolves after the next call of `obj[name]` whose arguments match has
 * finished (its promise settled), then puts the method back as it was.
 */
export function afterCall<T extends object>(
  obj: T,
  name: keyof T & string,
  match: (...args: unknown[]) => boolean = () => true
): Promise<void> {
  const target = obj as Record<string, unknown>
  const own = Object.prototype.hasOwnProperty.call(target, name)
  const original = target[name] as (...a: unknown[]) => unknown
  return new Promise<void>((resolve) => {
    target[name] = function (this: unknown, ...args: unknown[]): unknown {
      const out = original.apply(this, args)
      if (match(...args)) {
        if (own) target[name] = original
        else delete target[name]
        void Promise.resolve(out).then(
          () => resolve(),
          () => resolve()
        )
      }
      return out
    }
  })
}
