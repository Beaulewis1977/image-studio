// The gallery grid's rules (Phase 4): columns, where each key moves the
// focus, selecting with clicks, Space and Shift, keeping only what's still
// shown, and the date filter's ranges.

import { describe, expect, it, vi } from 'vitest'
import {
  clickSelect,
  columnsFor,
  dateRange,
  extendSelect,
  keepVisible,
  moveFocus,
  rangeIds,
  releaseWhenIdle,
  toggleSelect,
  type Selection
} from '../src/renderer/src/lib/gallery-grid'

const m = { count: 10, cols: 4, pageRows: 2 }
const ids = ['a', 'b', 'c', 'd', 'e', 'f']
const none: Selection = { selected: new Set(), anchor: null }
const sel = (s: Selection) => [...s.selected].sort()

describe('grid layout and keys', () => {
  it('columns that fit (at least one)', () => {
    expect(columnsFor(1000, 180, 12)).toBe(5)
    expect(columnsFor(100, 180, 12)).toBe(1)
    expect(columnsFor(0, 180, 12)).toBe(1)
  })
  it('arrows, Home/End, Ctrl+Home/End, PageUp/PageDown; never past the ends', () => {
    expect(moveFocus(0, 'ArrowRight', m)).toBe(1)
    expect(moveFocus(9, 'ArrowRight', m)).toBe(9)
    expect(moveFocus(0, 'ArrowLeft', m)).toBe(0)
    expect(moveFocus(1, 'ArrowDown', m)).toBe(5)
    // The last row is short: down from 6 (no tile at 10) stays.
    expect(moveFocus(6, 'ArrowDown', m)).toBe(6)
    expect(moveFocus(5, 'ArrowUp', m)).toBe(1)
    expect(moveFocus(6, 'Home', m)).toBe(4)
    expect(moveFocus(4, 'End', m)).toBe(7)
    expect(moveFocus(8, 'End', m)).toBe(9)
    expect(moveFocus(5, 'Home', m, true)).toBe(0)
    expect(moveFocus(0, 'End', m, true)).toBe(9)
    expect(moveFocus(0, 'PageDown', m)).toBe(8)
    expect(moveFocus(9, 'PageUp', m)).toBe(1)
    expect(moveFocus(0, 'x', m)).toBeNull()
    expect(moveFocus(0, 'ArrowRight', { ...m, count: 0 })).toBeNull()
  })
})

describe('selection', () => {
  it('a click selects one; Ctrl adds or removes; Shift selects the range', () => {
    let s = clickSelect(none, ids, 'b', {})
    expect(sel(s)).toEqual(['b'])
    // Clicking the only selected image again deselects it; with others selected,
    // a plain click keeps just that one.
    expect(sel(clickSelect(s, ids, 'b', {}))).toEqual([])
    expect(sel(clickSelect({ selected: new Set(['b', 'c']), anchor: 'b' }, ids, 'b', {}))).toEqual([
      'b'
    ])
    s = clickSelect(s, ids, 'd', { ctrl: true })
    expect(sel(s)).toEqual(['b', 'd'])
    s = clickSelect(s, ids, 'd', { ctrl: true })
    expect(sel(s)).toEqual(['b'])
    s = clickSelect(clickSelect(none, ids, 'b', {}), ids, 'e', { shift: true })
    expect(sel(s)).toEqual(['b', 'c', 'd', 'e'])
    // Shift+Ctrl adds the range to what's there.
    s = clickSelect({ selected: new Set(['a']), anchor: 'e' }, ids, 'f', {
      shift: true,
      ctrl: true
    })
    expect(sel(s)).toEqual(['a', 'e', 'f'])
  })
  it('Space toggles; Shift+arrows extend from the anchor (either way)', () => {
    let s = toggleSelect(none, 'c')
    expect(sel(s)).toEqual(['c'])
    s = extendSelect(s, ids, 'a')
    expect(sel(s)).toEqual(['a', 'b', 'c'])
    expect(rangeIds(ids, 'e', 'c')).toEqual(['c', 'd', 'e'])
    expect(rangeIds(ids, 'gone', 'c')).toEqual(['c'])
  })
  it('after a search, only images still shown stay selected', () => {
    const s: Selection = { selected: new Set(['a', 'c', 'z']), anchor: 'z' }
    const k = keepVisible(s, ids)
    expect(sel(k)).toEqual(['a', 'c'])
    expect(k.anchor).toBeNull()
    const same: Selection = { selected: new Set(['a']), anchor: 'a' }
    expect(keepVisible(same, ids)).toBe(same)
  })
})

describe('date filter', () => {
  it('local days: today, the last 7 and 30 days, this year', () => {
    const now = new Date(2026, 10, 19, 15, 30)
    expect(dateRange('today', now).from).toBe(new Date(2026, 10, 19).getTime())
    expect(dateRange('7d', now).from).toBe(new Date(2026, 10, 13).getTime())
    expect(dateRange('year', now).from).toBe(new Date(2026, 0, 1).getTime())
    expect(dateRange('any', now)).toEqual({})
  })
})

describe('letting go of thumbnails scrolled past', () => {
  type El = EventTarget & { scrollTop: number }
  const el = (): El => {
    const t = new EventTarget() as unknown as El
    t.scrollTop = 0
    return t
  }
  const scroll = (e: El, to: number): void => {
    e.scrollTop = to
    e.dispatchEvent(new Event('scroll'))
  }

  it('once scrolling stops after a long scroll, and when the grid goes away', () => {
    vi.useFakeTimers()
    try {
      const e = el()
      const release = vi.fn()
      const stop = releaseWhenIdle(e, release, { idleMs: 100, minPx: 1000 })
      scroll(e, 500)
      vi.advanceTimersByTime(150)
      expect(release).not.toHaveBeenCalled() // only 500 px
      scroll(e, 900)
      vi.advanceTimersByTime(50)
      scroll(e, 3000)
      vi.advanceTimersByTime(99)
      expect(release).not.toHaveBeenCalled() // still scrolling
      vi.advanceTimersByTime(1)
      expect(release).toHaveBeenCalledTimes(1)
      // Down and back up to where it was: still a long scroll.
      scroll(e, 6000)
      scroll(e, 3000)
      vi.advanceTimersByTime(100)
      expect(release).toHaveBeenCalledTimes(2)
      stop()
      expect(release).toHaveBeenCalledTimes(3)
      scroll(e, 9000)
      vi.advanceTimersByTime(500)
      expect(release).toHaveBeenCalledTimes(3) // no listener after cleanup
    } finally {
      vi.useRealTimers()
    }
  })
})
