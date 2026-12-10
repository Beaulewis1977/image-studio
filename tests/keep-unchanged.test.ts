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
