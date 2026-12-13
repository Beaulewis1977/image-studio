// Waiting for the event, never the clock (1.8.1). A test that waits for
// background work (a reply going on, a read-back after a restart) waits for
// the change that work makes, not for a time slot: a busy machine makes it
// slower, never makes it fail. The only limit left is the test's own timeout.
//
// 1.8.4: one `until(what, ok, ...signals)` for every kind of wait. Signals only
// observe; the check a signal triggers runs later (on a promise turn), never
// inside the app's code.
//
// Review round 2 of PR #44, one rule for watching a method: its wrapper calls
// the original with the same arguments and `this`, and when that returned a
// promise it returns `promise.finally(…)` instead. The caller gets the same
// result or the same rejection (one nobody handles still fails the test), and
// the helper learns when the call settled, from the call itself: no promise
// state is read, and nothing is shared between waits but the pass-through.
// Every wait (until, inFlight, afterCall, untilClosed) owns its subscriptions;
// when its test ends, passed or failed, every pending wait ends and every
// wrapper goes (the method back exactly as it was). leftovers() says what's
// left, which between tests is nothing.

import { types } from 'node:util'
import { onTestFailed, onTestFinished } from 'vitest'
import type { JobJournal, JobRecord } from '../src/main/chat/jobs'
import type { ChatService } from '../src/main/chat/service'
import type { SpendLedger } from '../src/main/chat/spend'

/** Calls `again` whenever something it watches may have changed; returns a function that stops it. */
export type Signal = (again: () => void) => () => void

/** A wait that can be ended early: `stop()` ends it (no more checks, every signal let go); it then never resolves. */
export type Waiting = Promise<void> & { stop(): void }

/**
 * Resolves once `ok()` passes: checked now, and again after every signal (one
 * check at a time). It passes when it returns anything but `false` without
 * throwing, so a check can be a condition or the test's own `expect`s; as with
 * vi.waitFor, a throw (a failed expect) means "not yet". If the test fails
 * while it's still waiting (its own timeout), the failure says what it was
 * waiting for, and the last error its check threw. When the test ends (passed
 * or failed) it stops checking and lets go of every signal.
 */
export function until(what: string, ok: () => unknown, ...signals: Signal[]): Waiting {
  let resolved = false
  let stopped = false
  let over = false
  let last: unknown
  let checking: Promise<void> = Promise.resolve()
  const offs: (() => void)[] = []
  const end = (): void => {
    if (over) return
    over = true
    pending.delete(end)
    for (const off of offs.splice(0)) off()
  }
  pending.add(end)
  const waiting = new Promise<void>((resolve) => {
    function check(): void {
      if (over) return
      checking = checking.then(async () => {
        if (over) return
        try {
          if ((await ok()) === false) return
        } catch (err) {
          last = err
          return
        }
        // Ended (stopped, or the test is over) while its check ran.
        if (over) return
        resolved = true
        end()
        resolve()
      })
    }
    atTestEnd(end, () => {
      if (resolved || stopped) return
      const why = last === undefined ? '' : ` (its check last said: ${String(last)})`
      throw new Error(`Still waiting for: ${what}${why}`)
    })
    for (const s of signals) offs.push(s(check))
    check()
  })
  return Object.assign(waiting, {
    stop: (): void => {
      stopped = true
      end()
    }
  })
}

/** Waits not over yet (each one's end). */
const pending = new Set<() => void>()

/**
 * What's left now: methods still wrapped, and waits still pending. Between
 * tests (and after the last) both are 0: every wait and wrapper ends with its
 * test, passed or failed.
 */
export function leftovers(): { wrapped: number; waits: number } {
  return { wrapped: wrappedNow, waits: pending.size }
}

/**
 * At the end of the test this runs in (passed or failed): `end`, then, if it
 * failed, `failed` (its throw is added to the failure). Outside a test (a
 * hook with no test, module level) nothing is registered.
 */
function atTestEnd(end: () => void, failed?: () => void): void {
  try {
    onTestFinished(() => end())
    if (failed) onTestFailed(failed)
  } catch {
    // Not inside a test: the caller ends it (a wait, once it resolves).
  }
}

// The real setImmediate, taken when this file loads (a test's fake timers don't stop it).
const realSetImmediate = globalThis.setImmediate

/** One turn of the event loop: every promise callback queued before it has run. */
function turn(): Promise<void> {
  return new Promise<void>((r) => realSetImmediate(r))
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

/**
 * A watcher of a method: told of each call (its arguments, and what it
 * returned) as it returns, and may give back what to do once that call has
 * settled.
 */
type OnCall = (args: unknown[], out: unknown) => (() => void) | void

interface Wrapped {
  watchers: Set<{ on: OnCall }>
  restore(): void
}

// One pass-through per watched method, shared by everything watching it; the
// last watcher to go puts the method back exactly as it was (its own property
// descriptor, or none: the prototype's).
const wrapped = new WeakMap<object, Map<string, Wrapped>>()
let wrappedNow = 0

/**
 * Watches every call of `obj[name]` until the returned function is called.
 * The wrapper calls the original with the same arguments and `this`. When a
 * watcher wants to know when a call settles and the call returned a promise,
 * it returns `promise.finally(…)` (the same result, or the same rejection); a
 * call that returns anything else has settled at once (a thenable that isn't
 * a promise is taken as settled too). A call that throws is passed on as it is.
 */
function watchCalls(obj: object, name: string, on: OnCall): () => void {
  let byName = wrapped.get(obj)
  if (!byName) wrapped.set(obj, (byName = new Map()))
  let w = byName.get(name)
  if (!w) {
    const target = obj as Record<string, unknown>
    const own = Object.getOwnPropertyDescriptor(target, name)
    const original = target[name] as (...a: unknown[]) => unknown
    const watchers = new Set<{ on: OnCall }>()
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      const out = original.apply(this, args)
      const settled: (() => void)[] = []
      for (const x of [...watchers]) {
        const then = x.on(args, out)
        if (then) settled.push(then)
      }
      if (!settled.length) return out
      // Never inside the app's code, and never able to change the result.
      const done = (): void => settled.forEach((f) => queueMicrotask(f))
      if (types.isPromise(out)) return out.finally(done)
      done()
      return out
    }
    // Not enumerable: a watched array or map still compares equal to the same
    // values (toEqual sees no extra key).
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: wrapper
    })
    wrappedNow++
    const map = byName
    w = {
      watchers,
      restore: () => {
        map.delete(name)
        wrappedNow--
        // Something wrapped it again since (it calls this wrapper, a pass-through
        // now): that one puts this back, and it stays a pass-through.
        if (Object.getOwnPropertyDescriptor(target, name)?.value === wrapper) {
          if (own) Object.defineProperty(target, name, own)
          else delete target[name]
        }
      }
    }
    byName.set(name, w)
  }
  const watch = w
  const entry = { on }
  watch.watchers.add(entry)
  let watching = true
  return () => {
    if (!watching) return
    watching = false
    watch.watchers.delete(entry)
    if (!watch.watchers.size) watch.restore()
  }
}

/** After every call of `obj[name]`: when it returns, and again once the promise it returned (if any) has settled. */
function after(obj: object, name: string): Signal {
  return (again) =>
    watchCalls(obj, name, (_args, out) => {
      again()
      return types.isPromise(out) ? again : undefined
    })
}

/**
 * Watches every call of `obj[name]` until the test ends (or the returned
 * function is called): `on` hears each call's arguments as it returns. For a
 * test's own record of what happened when.
 */
export function watch(obj: object, name: string, on: (args: unknown[]) => void): () => void {
  const off = watchCalls(obj, name, (args) => void on(args))
  atTestEnd(off)
  return off
}

/**
 * Work an app method starts without the caller waiting for it (`recover()`'s
 * checks, a `void this.pump()`): counts the calls of these methods from now on,
 * and `ended()` resolves once every call started has settled and no other has
 * started by the next turn of the event loop. The methods are put back when
 * the test ends.
 */
export function inFlight(
  obj: object,
  ...names: string[]
): { readonly started: number; ended(what: string, atLeast?: number): Promise<void> } {
  let started = 0
  let settled = 0
  const done = new Set<() => void>()
  const notify = (): void => done.forEach((l) => l())
  const offs = names.map((name) =>
    watchCalls(obj, name, () => {
      started++
      return () => {
        settled++
        notify()
      }
    })
  )
  atTestEnd(() => offs.forEach((off) => off()))
  const quiet = (atLeast: number): boolean => started >= atLeast && settled === started
  return {
    get started() {
      return started
    },
    // Once at least `atLeast` calls have started, every one has settled, and
    // none has started in what those calls' callers did next: a run that
    // awaits one call before it starts the next (recover()'s replies, one
    // after another in each chat) starts it in promise callbacks, all run
    // within one turn of the event loop. So a run is waited for to its end,
    // never seen as over between two of its calls.
    ended: (what, atLeast = 0) =>
      until(
        what,
        async () => {
          if (!quiet(atLeast)) return false
          await turn()
          return quiet(atLeast)
        },
        (again) => {
          done.add(again)
          return () => done.delete(again)
        }
      )
  }
}

/**
 * What `chat.recover()` starts in the background (asking a provider what a
 * request cost or whether it ended, picking a reply up again), and recover()
 * itself: call it before recover(), then `ended()` is when the whole recovery
 * run has finished (every chat's replies, one after another, to the last).
 */
export function recoverWork(chat: ChatService): ReturnType<typeof inFlight> {
  return inFlight(chat, 'recover', 'askLate', 'resumeJob', 'finishSettled')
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

/**
 * Resolves when the journal closes (ends or settles) the job: its record is
 * then as it ended. At once if it isn't running.
 */
export function untilClosed(jobs: JobJournal, jobId: string): Waiting {
  const open = (): boolean =>
    jobs.get(jobId)?.state === 'running' || jobs.get(jobId)?.state === 'submitting'
  let closed = !open()
  return until(
    `job ${jobId} to close`,
    () => closed,
    (again) =>
      jobs.onClose((id) => {
        if (id !== jobId) return
        closed = true
        again()
      })
  )
}

/**
 * Resolves once the next call of `obj[name]` whose arguments match has
 * finished (its promise settled), and puts the method back. A wait like any
 * other: it ends with its test, and says what it was waiting for if the test
 * fails first.
 */
export function afterCall<T extends object>(
  obj: T,
  name: keyof T & string,
  match: (...args: unknown[]) => boolean = () => true
): Waiting {
  let seen = false
  let done = false
  return until(
    `a call of ${name} to finish`,
    () => done,
    (again) =>
      watchCalls(obj, name, (args) => {
        if (seen || !match(...args)) return
        seen = true
        return () => {
          done = true
          again()
        }
      })
  )
}
