// Waiting for the event, never the clock (1.8.1). A test that waits for
// background work (a reply going on, a read-back after a restart) waits for
// the change that work makes, not for a time slot: a busy machine makes it
// slower, never makes it fail. The only limit left is the test's own timeout.
//
// 1.8.4: one `until(what, ok, ...signals)` for every kind of wait. Signals only
// observe: a watched method is still the same method, called with the same
// arguments at the same moment, and returns exactly what it returned; the
// check it triggers runs later (on a promise turn), never inside the app's code.
//
// Review round 1 of PR #44: when its test ends (passed or failed) a wait stops
// checking and lets go of its signals, and every method it watched is put back
// exactly as it was. A returned promise is watched through V8's promise hook,
// never with then(), so a rejection nobody handles still fails the test.

import { promiseHooks } from 'node:v8'
import { inspect, types } from 'node:util'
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
    for (const off of offs.splice(0)) off()
  }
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

/** A method's call: what it returned, and the arguments it had. */
type CallListener = (out: unknown, args: unknown[]) => void

interface Wrapped {
  listeners: Set<{ fn: CallListener }>
  restore(): void
}

// One pass-through wrapper per watched method, shared by every signal, count
// and afterCall on it. The last one to stop watching puts the method back
// exactly as it was (its own property descriptor, or none: the prototype's).
const wrapped = new WeakMap<object, Map<string, Wrapped>>()
// How many methods are wrapped now: the settle hook below is on only while any is.
let wrappedNow = 0

/**
 * Calls `fn` right after each call of `obj[name]` returns, with what it
 * returned and its arguments (a call that throws is passed on as it is).
 * Observe only: the same method, called with the same arguments and `this`
 * at the same moment, returning exactly what it returned. Returns a function
 * that stops watching (once is enough; a second call does nothing).
 */
function watchCalls(obj: object, name: string, fn: CallListener): () => void {
  let byName = wrapped.get(obj)
  if (!byName) wrapped.set(obj, (byName = new Map()))
  let w = byName.get(name)
  if (!w) {
    const target = obj as Record<string, unknown>
    const own = Object.getOwnPropertyDescriptor(target, name)
    const original = target[name] as (...a: unknown[]) => unknown
    const listeners = new Set<{ fn: CallListener }>()
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      const out = original.apply(this, args)
      for (const l of [...listeners]) l.fn(out, args)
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
      listeners,
      restore: () => {
        map.delete(name)
        wrappedNow--
        // Something wrapped it again since (it calls this wrapper, a pass-through
        // now): that one puts this back, and it stays a pass-through.
        if (Object.getOwnPropertyDescriptor(target, name)?.value === wrapper) {
          if (own) Object.defineProperty(target, name, own)
          else delete target[name]
        }
        if (!wrappedNow) stopSettleHook()
      }
    }
    byName.set(name, w)
  }
  const watch = w
  const entry = { fn }
  watch.listeners.add(entry)
  let on = true
  return () => {
    if (!on) return
    on = false
    watch.listeners.delete(entry)
    if (!watch.listeners.size) watch.restore()
  }
}

// ─── Seeing a promise settle without handling it ──────────────────────────
// A watched method's promise is seen when it settles through V8's promise
// hook, never with .then(): a handler would mark a rejection as handled, so a
// failure nobody handles (a background send that rejects) would no longer
// fail the test. The hook is on only while a method is wrapped.

const settleWatch = new WeakMap<object, (() => void)[]>()
let stopHook: (() => void) | undefined

function stopSettleHook(): void {
  stopHook?.()
  stopHook = undefined
}

/** Calls `fn` (on a promise turn) once `out` has settled; at once if it isn't a promise or has already settled. */
function whenSettled(out: unknown, fn: () => void): void {
  if (!types.isPromise(out)) {
    // Another kind of thenable (no hook sees it): followed with then().
    if (out && typeof (out as PromiseLike<unknown>).then === 'function')
      (out as PromiseLike<unknown>).then(fn, fn)
    else queueMicrotask(fn)
    return
  }
  // Settled already (returned settled, or an earlier promise): the hook won't
  // fire again. A promise's state can only be read through inspect.
  if (!/^[^{]*\{ <pending>(?: \}|,)/.test(inspect(out, { depth: 0, customInspect: false }))) {
    queueMicrotask(fn)
    return
  }
  const list = settleWatch.get(out)
  if (list) list.push(fn)
  else settleWatch.set(out, [fn])
  // (Node's types give its stop function as a plain Function.)
  stopHook ??= promiseHooks.onSettled((p) => {
    const fns = settleWatch.get(p)
    if (!fns) return
    settleWatch.delete(p)
    // Never inside the app's code: on the next promise turn.
    for (const f of fns) queueMicrotask(f)
  }) as () => void
}

function after(obj: object, name: string): Signal {
  return (again) =>
    watchCalls(obj, name, (out) => {
      again()
      // Seen again when it settles; the caller still gets this very promise.
      if (out && typeof (out as PromiseLike<unknown>).then === 'function') whenSettled(out, again)
    })
}

/**
 * Work an app method starts without the caller waiting for it (`recover()`'s
 * checks, a `void this.pump()`): counts the calls of these methods from now on,
 * and `ended()` resolves once every call started has settled and no other has
 * started by the next turn of the event loop. Observe only, as the signals:
 * same method, same arguments, same moment, same return value (a rejection is
 * seen, never handled). The methods are put back when the test ends.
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
    watchCalls(obj, name, (out) => {
      started++
      whenSettled(out, () => {
        settled++
        notify()
      })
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
 * then as it ended. Its subscription goes when it resolves or the test ends.
 */
export function untilClosed(jobs: JobJournal, jobId: string): Promise<void> {
  return new Promise<void>((resolve) => {
    if (jobs.get(jobId)?.state !== 'running' && jobs.get(jobId)?.state !== 'submitting') {
      resolve()
      return
    }
    let on = true
    const stop = (): void => {
      if (!on) return
      on = false
      off()
    }
    const off = jobs.onClose((id) => {
      if (id !== jobId) return
      stop()
      resolve()
    })
    atTestEnd(stop)
  })
}

/**
 * Resolves after the next call of `obj[name]` whose arguments match has
 * finished (its promise settled: seen, never handled), and puts the method
 * back as it was then, or when the test ends.
 */
export function afterCall<T extends object>(
  obj: T,
  name: keyof T & string,
  match: (...args: unknown[]) => boolean = () => true
): Promise<void> {
  return new Promise<void>((resolve) => {
    const off = watchCalls(obj, name, (out, args) => {
      if (!match(...args)) return
      off()
      whenSettled(out, resolve)
    })
    atTestEnd(off)
  })
}
