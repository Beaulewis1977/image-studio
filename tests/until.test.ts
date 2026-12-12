// 1.8.4: the event waits themselves. A wait resolves on the signal (never a
// clock), its signals only observe (same method, same arguments, same moment,
// same return value), and they stop once it's over.

import { createHook } from 'node:async_hooks'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { JobJournal } from '../src/main/chat/jobs'
import { SpendLedger } from '../src/main/chat/spend'
import { makeTemp, removeTemp } from './helpers'
import {
  afterCall,
  called,
  inFlight,
  journalChanged,
  leftovers,
  ledgerChanged,
  pushed,
  until
} from './until'

let dir: string | undefined
afterEach(async () => {
  if (dir) await removeTemp(dir)
  dir = undefined
})

// Whatever ran before (in any order, passed or failed): no wait and no
// wrapped method is left. And none after the last test.
beforeEach(() => {
  expect(leftovers()).toEqual({ wrapped: 0, waits: 0 })
})
afterAll(() => {
  expect(leftovers()).toEqual({ wrapped: 0, waits: 0 })
})

const turn = (): Promise<void> => new Promise<void>((r) => setImmediate(r))

describe('until', () => {
  it('true already: resolves at once, with no signal', async () => {
    await until('nothing', () => true)
  })

  it('waits for the signal, then checks again', async () => {
    const log: string[] = []
    let seen = false
    const waiting = until('a log line', () => log.includes('b'), pushed(log)).then(
      () => (seen = true)
    )
    log.push('a')
    await Promise.resolve()
    await Promise.resolve()
    expect(seen).toBe(false)
    log.push('b')
    await waiting
    expect(seen).toBe(true)
  })

  it('one check at a time, in order (an async check never overlaps the next)', async () => {
    const log: number[] = []
    let running = 0
    let most = 0
    await until(
      'three pushes',
      async () => {
        most = Math.max(most, ++running)
        await Promise.resolve()
        running--
        return log.length >= 3
      },
      (again) => {
        const off = pushed(log)(again)
        log.push(1)
        log.push(2)
        log.push(3)
        return off
      }
    )
    expect(most).toBe(1)
  })

  it('a check that throws is "not yet" (as with vi.waitFor), and its expects can be the check', async () => {
    const log: number[] = []
    const waiting = until('two items', () => expect(log).toHaveLength(2), pushed(log))
    log.push(1)
    log.push(2)
    await waiting
  })

  it('its signals stop once it has resolved', async () => {
    const log: string[] = []
    let checks = 0
    const waiting = until(
      'one push',
      () => {
        checks++
        return log.length > 0
      },
      pushed(log)
    )
    log.push('first')
    await waiting
    const after = checks
    log.push('x')
    log.push('y')
    await new Promise<void>((r) => setImmediate(r))
    expect(checks).toBe(after)
  })
})

describe('signals only observe', () => {
  it('an array push still returns the length, and the array is the same', async () => {
    const list: number[] = []
    const waiting = until('three items', () => list.length === 3, pushed(list))
    expect(list.push(7)).toBe(1)
    expect(list.push(8, 9)).toBe(3)
    await waiting
    expect(list).toEqual([7, 8, 9])
  })

  it('a watched method gets the same arguments and this, and gives the same result', async () => {
    const obj = {
      n: 0,
      async add(by: number): Promise<number> {
        this.n += by
        return this.n
      }
    }
    const original = obj.add
    const waiting = until('n is 5', () => obj.n === 5, called(obj, 'add'))
    expect(await obj.add(2)).toBe(2)
    expect(await obj.add(3)).toBe(5)
    await waiting
    // A second wait on the same method shares the one pass-through wrapper.
    const again = until('n is 6', () => obj.n === 6, called(obj, 'add'))
    expect(await obj.add(1)).toBe(6)
    await again
    // Both waits are over: the method is back exactly as it was (its own
    // property, enumerable as before), not a wrapper left behind.
    expect(obj.add).toBe(original)
    expect(Object.getOwnPropertyDescriptor(obj, 'add')).toEqual({
      value: original,
      writable: true,
      enumerable: true,
      configurable: true
    })
  })

  it('a watched array or map gets its own methods back (the prototype’s, nothing of its own)', async () => {
    const list: number[] = []
    const map = new Map<string, number>()
    const waiting = until(
      'a push and a set',
      () => list.length === 1 && map.size === 1,
      pushed(list),
      called(map, 'set')
    )
    list.push(1)
    map.set('a', 1)
    await waiting
    expect(Object.getOwnPropertyNames(list)).toEqual(['0', 'length'])
    expect(Object.getOwnPropertyNames(map)).toEqual([])
    expect(list.push).toBe(Array.prototype.push)
    expect(map.set).toBe(Map.prototype.set)
  })

  it('a rejected promise still rejects for its caller', async () => {
    const obj = {
      fail: async (): Promise<void> => {
        throw new Error('nope')
      }
    }
    let seen = 0
    const waiting = until(
      'the failure was seen',
      () => {
        seen++
        return seen > 2
      },
      called(obj, 'fail')
    )
    await expect(obj.fail()).rejects.toThrow('nope')
    await waiting
  })

  it('the journal: a job begun is seen, and its records are as without the signal', async () => {
    dir = await makeTemp('until-journal')
    const jobs = new JobJournal(join(dir, 'jobs.ndjson'), () => [dir!])
    await jobs.load()
    const begun = until('a job', () => jobs.all().length === 1, journalChanged(jobs))
    const rec = await jobs.begin({
      sessionId: 's',
      messageId: 'm',
      op: 'chat',
      provider: 'openai',
      model: 'gpt-6.2-sol'
    })
    await begun
    expect(jobs.get(rec.id)).toEqual(rec)
    await jobs.flush()
  })

  it('the ledger: a hold taken and let go is seen', async () => {
    dir = await makeTemp('until-ledger')
    const spend = new SpendLedger(join(dir, 'spend.ndjson'), () => [dir!])
    await spend.load()
    const day = spend.dayOf(Date.now())
    const held = until('a hold', () => spend.today().reserved > 0, ledgerChanged(spend))
    spend.holdForDay('k', day, 0.25)
    await held
    const gone = until('no hold', () => spend.today().reserved === 0, ledgerChanged(spend))
    spend.release('k')
    await gone
    expect(spend.today()).toEqual({ spent: 0, reserved: 0 })
  })
})

// Review rounds 1 and 2 of PR #44: a wait is let go when its test ends, pass
// or fail (no more checks, every method it watched put back, a pending
// afterCall too), and stop() ends one early. Checked without depending on
// which tests run or in what order: before every test and after the last,
// nothing is left (leftovers()); what the failing test below leaves is looked
// at after this group's tests, if it ran.
describe('a wait the test leaves behind', () => {
  const left = {
    ran: false,
    obj: {
      calls: 0,
      ping(): number {
        return ++this.calls
      }
    },
    list: [] as number[],
    checks: 0,
    report: [] as string[],
    saved: false,
    release: undefined as (() => void) | undefined
  }
  const ping = left.obj.ping

  it.fails('is let go when its test fails', async () => {
    left.ran = true
    // Registered first, so it runs last (failure hooks run in reverse): it sees the waits' own reports.
    onTestFailed(({ task }) => {
      left.report = (task.result?.errors ?? []).map((e) => String(e.message))
    })
    void until(
      'a ping that never comes',
      () => {
        left.checks++
        return false
      },
      called(left.obj, 'ping'),
      pushed(left.list)
    )
    void inFlight(left.obj, 'ping')
    // An afterCall whose call is still going when the test ends.
    const svc = { save: (): Promise<void> => new Promise<void>((r) => (left.release = r)) }
    void afterCall(svc, 'save').then(() => (left.saved = true))
    void svc.save()
    left.obj.ping()
    await new Promise<void>((r) => setImmediate(r))
    throw new Error('this test fails on purpose')
  })

  afterAll(async () => {
    if (!left.ran) return
    // The failure said what each was waiting for.
    expect(left.report).toContain('Still waiting for: a ping that never comes')
    expect(left.report).toContain('Still waiting for: a call of save to finish')
    expect(left.checks).toBe(2)
    // Every method back as it was, and nothing checks any more.
    expect(Object.getOwnPropertyDescriptor(left.obj, 'ping')).toEqual({
      value: ping,
      writable: true,
      enumerable: true,
      configurable: true
    })
    expect(Object.getOwnPropertyNames(left.list)).toEqual(['length'])
    left.obj.ping()
    left.list.push(1)
    // The afterCall's call finishing now, after its test, doesn't resolve it.
    left.release!()
    await new Promise<void>((r) => setImmediate(r))
    await new Promise<void>((r) => setImmediate(r))
    expect(left.checks).toBe(2)
    expect(left.saved).toBe(false)
  })

  it('stop() ends a wait at once: no more checks, its signals let go, and it never resolves', async () => {
    const obj = { ping: (): void => undefined }
    const original = obj.ping
    let checks = 0
    let resolved = false
    const waiting = until(
      'never',
      () => {
        checks++
        return false
      },
      called(obj, 'ping')
    )
    void waiting.then(() => (resolved = true))
    obj.ping()
    await new Promise<void>((r) => setImmediate(r))
    expect(checks).toBe(2)
    waiting.stop()
    expect(obj.ping).toBe(original)
    obj.ping()
    await new Promise<void>((r) => setImmediate(r))
    expect(checks).toBe(2)
    expect(resolved).toBe(false)
  })
})

// Review round 1 of PR #44: recover() runs a chat's replies one after another
// (each awaited, its failure caught, before the next starts) and nobody waits
// for that run. Between two of them every call started has settled for a
// moment; ended() must not take that moment for the end.
describe('inFlight: a run of calls, one after another', () => {
  it('ended() waits for the whole run, not the moment between two of its calls', async () => {
    const log: string[] = []
    let release!: () => void
    const svc = {
      async step(n: number): Promise<void> {
        log.push(`start ${n}`)
        if (n === 2) await new Promise<void>((r) => (release = r))
        log.push(`end ${n}`)
      },
      run(): void {
        // As in ChatService.recover(): `for (const job of jobs) await (…).catch(…)`.
        void (async () => {
          for (const n of [1, 2]) await this.step(n).catch(() => undefined)
        })()
      }
    }
    const work = inFlight(svc, 'step')
    svc.run()
    let over = false
    const ended = work.ended('both steps').then(() => (over = true))
    await until('the second step to start', () => log.includes('start 2'), pushed(log))
    // Every promise callback queued so far has run: a wait that took the
    // moment between the steps for the end has resolved by now.
    await new Promise<void>((r) => setImmediate(r))
    expect(over).toBe(false)
    release()
    await ended
    expect(log).toEqual(['start 1', 'end 1', 'start 2', 'end 2'])
  })

  it('with async tracking on (as with Vitest --detectAsyncLeaks), ended() still waits for a call that is held', async () => {
    const tracking = createHook({ init() {} }).enable()
    let release!: () => void
    let over = false
    try {
      const svc = { read: (): Promise<void> => new Promise<void>((r) => (release = r)) }
      const work = inFlight(svc, 'read')
      const reading = svc.read()
      const ended = work.ended('the read').then(() => (over = true))
      await turn()
      await turn()
      expect(over).toBe(false)
      release()
      await reading
      await ended
    } finally {
      tracking.disable()
    }
  })

  it('a call whose promise has settled already when it returns counts as over', async () => {
    const earlier = Promise.resolve(1)
    await earlier
    const svc = {
      quick: async (): Promise<number> => 1,
      cached: (): Promise<number> => earlier
    }
    const work = inFlight(svc, 'quick', 'cached')
    await svc.quick()
    await svc.cached()
    await work.ended('both calls', 2)
  })
})

// Review round 2 of PR #44: an afterCall is its own wait, whatever other waits do.
describe('afterCall', () => {
  it('another until() finishing while an afterCall is pending: it still resolves once its call settles', async () => {
    let release!: () => void
    const svc = { save: (): Promise<void> => new Promise<void>((r) => (release = r)) }
    let saved = false
    const after = afterCall(svc, 'save').then(() => (saved = true))
    const saving = svc.save()
    const log: number[] = []
    const other = until('a push', () => log.length > 0, pushed(log))
    log.push(1)
    await other
    expect(saved).toBe(false)
    release()
    await saving
    await turn()
    await turn()
    expect(saved).toBe(true)
    await after
    expect(svc.save).toBeTypeOf('function')
    expect(Object.getOwnPropertyDescriptor(svc, 'save')?.enumerable).toBe(true)
  })
})

// Review round 1 of PR #44: watching a method's promise never handles its
// rejection, so a background failure nobody handles still fails the test.
describe('a rejection is seen, never handled', () => {
  /** The process's unhandled rejections while `fn` runs (Vitest's own listeners are put back after). */
  async function unhandledDuring(fn: () => Promise<void>): Promise<unknown[]> {
    const seen: unknown[] = []
    const theirs = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    const mine = (reason: unknown): void => void seen.push(reason)
    process.on('unhandledRejection', mine)
    try {
      await fn()
      // Unhandled rejections are reported once the promise callbacks have run.
      await new Promise<void>((r) => setImmediate(r))
    } finally {
      process.off('unhandledRejection', mine)
      for (const l of theirs) process.on('unhandledRejection', l as (...a: unknown[]) => void)
    }
    return seen
  }
  const failing = (err: Error) => ({
    calls: 0,
    async send(): Promise<void> {
      this.calls++
      await Promise.resolve()
      throw err
    }
  })

  it('one nobody handles is still reported (a signal, a count or afterCall watching it)', async () => {
    const boom = new Error('a background send failed')
    const svc = failing(boom)
    const seen = await unhandledDuring(async () => {
      const sends = inFlight(svc, 'send')
      const sent = afterCall(svc, 'send')
      let settledSeen = 0
      const waiting = until('the send and its end', () => ++settledSeen >= 3, called(svc, 'send'))
      void svc.send()
      await waiting
      await sent
      await sends.ended('the send to be over')
    })
    expect(seen).toEqual([boom])
  })

  it('one the app handles stays handled (watching it makes no rejection of its own)', async () => {
    const svc = failing(new Error('the app handles this one'))
    const seen = await unhandledDuring(async () => {
      const sends = inFlight(svc, 'send')
      const sent = afterCall(svc, 'send')
      const waiting = until('the send', () => svc.calls > 0, called(svc, 'send'))
      await svc.send().catch(() => undefined)
      await waiting
      await sent
      await sends.ended('the send to be over')
    })
    expect(seen).toEqual([])
  })
})
