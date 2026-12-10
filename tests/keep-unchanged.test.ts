// Unit test: keepUnchanged (renderer/lib/keep-unchanged.ts). Saved settings
// come back as new objects; the parts that didn't change keep their old
// objects, so a Settings section that reads only its own part doesn't render
// again when another section saves. "The same" is the same JSON (settings are
// JSON on disk); anything else is new.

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
    const longer = [{ id: 'x' }, { id: 'y' }, { id: 'z' }]
    // An array that changed is the new one, whole.
    expect(keepUnchanged(items, longer)).toBe(longer)
    expect(keepUnchanged(items, [{ id: 'x' }])).toEqual([{ id: 'x' }])
    expect(keepUnchanged(items, [{ id: 'x' }, { id: 'y' }])).toBe(items)
  })

  it('null and a value, either way round; array and object never mixed', () => {
    expect(keepUnchanged<{ f: string } | null>(null, { f: 'a' })).toEqual({ f: 'a' })
    expect(keepUnchanged<{ f: string } | null>({ f: 'a' }, null)).toBeNull()
    expect(keepUnchanged<unknown>([1], { 0: 1 })).toEqual({ 0: 1 })
    expect(keepUnchanged<unknown>({ 0: 1 }, [1])).toEqual([1])
  })
})

describe('the rule: the same JSON is kept, anything else is new', () => {
  it('a sparse array with an extra key (Codex): its JSON differs, so it is the new array', () => {
    const next: number[] = [1, 2]
    delete next[1]
    Object.assign(next, { extra: 1 })
    expect(keepUnchanged([1, 2], next)).toBe(next)
  })

  it('a change deep inside: new objects along the way, every other part kept', () => {
    const prev = copy(DEFAULT_SETTINGS)
    const next = copy(prev)
    next.spending.providers.openai = {
      ...next.spending.providers.openai,
      budget: { ...next.spending.providers.openai.budget, usd: 12.34 }
    }
    const out = keepUnchanged(prev, next)
    expect(out).not.toBe(prev)
    expect(out.spending.providers.openai.budget.usd).toBe(12.34)
    expect(out.spending.providers.google).toBe(prev.spending.providers.google)
    expect(out.spending.dailyCap).toBe(prev.spending.dailyCap)
    expect(out.generation).toBe(prev.generation)
  })

  it('key order alone: a new outer object, its parts kept', () => {
    const a = { x: 1 }
    const b = { y: 2 }
    const out = keepUnchanged<Record<string, unknown>>({ a, b }, { b: { y: 2 }, a: { x: 1 } })
    expect(Object.keys(out)).toEqual(['b', 'a'])
    expect(out.a).toBe(a)
    expect(out.b).toBe(b)
  })

  it('what JSON can’t tell apart counts as the same: undefined vs missing, -0 vs 0', () => {
    const prev = { a: 1, b: undefined }
    expect(keepUnchanged<Record<string, unknown>>(prev, { a: 1 })).toBe(prev)
    const zero = { fps: 0 }
    expect(keepUnchanged(zero, { fps: -0 })).toBe(zero)
  })

  it('a value JSON can’t write (a cycle, a BigInt): changed, the new value taken whole', () => {
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    const next = { c: cycle }
    expect(keepUnchanged<Record<string, unknown>>({ c: {} }, next)).toBe(next)
    const big = { n: BigInt(1) }
    expect(keepUnchanged<Record<string, unknown>>({ n: 1 }, big)).toBe(big)
  })

  it('an own __proto__ key in the new data is a key, never the prototype', () => {
    const next = JSON.parse('{"a":1,"__proto__":{"x":2}}') as Record<string, unknown>
    const out = keepUnchanged<Record<string, unknown>>({ a: 1 }, next)
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true)
  })
})
