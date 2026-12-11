// 1.8.4: the event waits themselves. A wait resolves on the signal (never a
// clock), its signals only observe (same method, same arguments, same moment,
// same return value), and they stop once it's over.

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JobJournal } from '../src/main/chat/jobs'
import { SpendLedger } from '../src/main/chat/spend'
import { makeTemp, removeTemp } from './helpers'
import { called, journalChanged, ledgerChanged, pushed, until } from './until'

let dir: string | undefined
afterEach(async () => {
  if (dir) await removeTemp(dir)
  dir = undefined
})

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

  it('a watched method gets the same arguments and this, and returns its very promise', async () => {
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
    expect(obj.add).not.toBe(original)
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
