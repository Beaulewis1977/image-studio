// Unit test: keepUnchanged (renderer/lib/keep-unchanged.ts). Saved settings
// come back as new objects; the parts that didn't change keep their old
// objects, so a Settings section that reads only its own part doesn't render
// again when another section saves.

import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '../src/shared/types'
import { keepUnchanged } from '../src/renderer/src/lib/keep-unchanged'

const copy = <T>(v: T): T => structuredClone(v)

describe('keepUnchanged', () => {
  it('the same contents: the old object itself', () => {
    const prev = copy(DEFAULT_SETTINGS)
    expect(keepUnchanged(prev, copy(prev))).toBe(prev)
  })

  it('one part changed: a new object, every other part kept', () => {
    const prev = copy(DEFAULT_SETTINGS)
    const next: AppSettings = copy(prev)
    next.spending.dailyCap = { ...next.spending.dailyCap, enabled: true }
    const out = keepUnchanged(prev, next)
    expect(out).not.toBe(prev)
    expect(out).toEqual(next)
    expect(out.spending).not.toBe(prev.spending)
    expect(out.spending.dailyCap).toEqual({ ...prev.spending.dailyCap, enabled: true })
    // The rest of spending, and every other group, are the old objects.
    expect(out.spending.warnAt).toBe(prev.spending.warnAt)
    expect(out.spending.providers).toBe(prev.spending.providers)
    expect(out.generation).toBe(prev.generation)
    expect(out.gallery).toBe(prev.gallery)
    expect(out.library).toBe(prev.library)
  })

  it('a value changed at the top: only that value', () => {
    const prev = copy(DEFAULT_SETTINGS)
    const out = keepUnchanged(prev, { ...copy(prev), restoreLastView: !prev.restoreLastView })
    expect(out.restoreLastView).toBe(!prev.restoreLastView)
    expect(out.generation).toBe(prev.generation)
    expect(out.chat).toBe(prev.chat)
  })

  it('keys added or removed, arrays longer or shorter: the new contents', () => {
    expect(keepUnchanged({ a: 1 } as Record<string, number>, { a: 1, b: 2 })).toEqual({
      a: 1,
      b: 2
    })
    expect(keepUnchanged({ a: 1, b: 2 } as Record<string, number>, { a: 1 })).toEqual({ a: 1 })
    const items = [{ id: 'x' }, { id: 'y' }]
    const longer = keepUnchanged(items, [{ id: 'x' }, { id: 'y' }, { id: 'z' }])
    expect(longer).toEqual([{ id: 'x' }, { id: 'y' }, { id: 'z' }])
    expect(longer[0]).toBe(items[0])
    expect(keepUnchanged(items, [{ id: 'x' }])).toEqual([{ id: 'x' }])
  })

  it('null and a value, either way round; array and object never mixed', () => {
    expect(keepUnchanged<{ f: string } | null>(null, { f: 'a' })).toEqual({ f: 'a' })
    expect(keepUnchanged<{ f: string } | null>({ f: 'a' }, null)).toBeNull()
    expect(keepUnchanged<unknown>([1], { 0: 1 })).toEqual({ 0: 1 })
    expect(keepUnchanged<unknown>({ 0: 1 }, [1])).toEqual([1])
  })
})

// Never the old object when anything differs (Codex review of 6598aa6, and the
// rule: compare everything; anything that isn't plain data counts as changed).
describe('keepUnchanged never keeps an old object when anything differs', () => {
  /** The result is new, and holds exactly what `next` holds. */
  const changed = <T>(prev: T, next: T): T => {
    const out = keepUnchanged(prev, next)
    expect(out).not.toBe(prev)
    return out
  }

  it('0 and -0, nested (Codex) and in an array', () => {
    const prev = copy(DEFAULT_SETTINGS)
    const next = copy(prev)
    prev.animation = { ...prev.animation, fps: 0 }
    next.animation = { ...prev.animation, fps: -0 }
    const out = changed(prev, next)
    expect(Object.is(out.animation.fps, -0)).toBe(true)
    expect(out.generation).toBe(prev.generation)
    expect(Object.is(changed([0, 1], [-0, 1])[0], -0)).toBe(true)
    expect(Object.is(changed([-0], [0])[0], 0)).toBe(true)
  })

  it('a sparse array: an index removed (Codex), a hole where there was a value, or the other way', () => {
    const removed = [1, 2, 3]
    delete removed[2]
    const out = changed([1, 2, 3], removed)
    expect(2 in out).toBe(false)
    const hole = [1, 2]
    delete hole[1]
    expect(1 in changed(hole, [1, 2])).toBe(true)
    expect(1 in changed([1, undefined], hole)).toBe(false)
    expect(1 in changed(hole, [1, undefined])).toBe(true)
  })

  it('every key, both directions; undefined is not the same as missing', () => {
    const r = (v: Record<string, unknown>) => v
    expect('b' in changed(r({ a: 1, b: undefined }), r({ a: 1 }))).toBe(false)
    expect('b' in changed(r({ a: 1 }), r({ a: 1, b: undefined }))).toBe(true)
    const swapped = changed(r({ a: 1, b: undefined }), r({ a: 1, c: undefined }))
    expect(Object.keys(swapped).sort()).toEqual(['a', 'c'])
    const inner = { x: { y: 1, z: undefined } as Record<string, unknown> }
    expect('z' in (changed(inner, { x: { y: 1 } }).x as object)).toBe(false)
  })

  it('arrays by length and every index, nested objects at any depth', () => {
    expect(changed([1, 2, 3], [1, 2])).toEqual([1, 2])
    expect(changed([1, 2], [1, 2, 3])).toEqual([1, 2, 3])
    expect(changed([1, 2, 3], [1, 2, 4])).toEqual([1, 2, 4])
    const prev = copy(DEFAULT_SETTINGS)
    const next = copy(prev)
    next.spending.providers.openai = {
      ...next.spending.providers.openai,
      budget: { ...next.spending.providers.openai.budget, usd: 12.34 }
    }
    const out = changed(prev, next)
    expect(out.spending.providers.openai.budget.usd).toBe(12.34)
    expect(out.spending.providers.google).toBe(prev.spending.providers.google)
    expect(out.spending.dailyCap).toBe(prev.spending.dailyCap)
  })

  it('not plain data: a Date, a Map, a class instance, a function, symbol keys, extra array keys', () => {
    expect(changed({ d: new Date(0) }, { d: new Date(1) }).d.getTime()).toBe(1)
    // Even with the same time: not plain data, so not treated as the same.
    const sameTime = { d: new Date(5) }
    expect(changed({ d: new Date(5) }, sameTime).d).toBe(sameTime.d)
    expect(changed({ m: new Map([[1, 1]]) }, { m: new Map([[1, 2]]) }).m.get(1)).toBe(2)
    class Box {
      constructor(public v: number) {}
    }
    expect(changed({ b: new Box(1) }, { b: new Box(2) }).b.v).toBe(2)
    expect(changed({ f: () => 1 }, { f: () => 2 }).f()).toBe(2)
    const s = Symbol('s')
    expect(changed({ [s]: 1 }, { [s]: 2 })[s]).toBe(2)
    const a = Object.assign([1], { extra: 1 })
    const b = Object.assign([1], { extra: 2 })
    expect(changed(a, b).extra).toBe(2)
  })

  it('an own __proto__ key is never copied onto a kept or new object', () => {
    const prev = JSON.parse('{"a":1,"__proto__":{"x":1}}') as Record<string, unknown>
    const next = JSON.parse('{"a":1,"__proto__":{"x":2}}') as Record<string, unknown>
    const out = changed(prev, next)
    expect(out).toBe(next)
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
  })

  it('the very same value is kept (nothing to compare), NaN included', () => {
    const d = new Date(1)
    expect(keepUnchanged({ d }, { d }).d).toBe(d)
    const prev = { n: NaN, a: [1] }
    expect(keepUnchanged(prev, { n: NaN, a: [1] })).toBe(prev)
  })
})
