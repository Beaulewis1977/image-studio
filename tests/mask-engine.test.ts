// The mask editor's paint engine (pure TS): brush and eraser strokes,
// shapes from the keyboard, invert, clear, undo / redo past checkpoints, and
// the exported mask (transparent where painted) and markup layer.

import { describe, expect, it } from 'vitest'
import { MASK_PAINT, PaintLayer } from '../src/shared/mask/engine'

const alphaAt = (l: PaintLayer, x: number, y: number): number => l.data[(y * l.width + x) * 4 + 3]

describe('paint engine', () => {
  it('a brush stroke paints a continuous line; the eraser takes it out', () => {
    const l = new PaintLayer(100, 40)
    l.beginStroke('brush', 6, MASK_PAINT, 5, 20)
    l.strokeTo(95, 20)
    l.endStroke()
    for (const x of [5, 30, 60, 94]) expect(alphaAt(l, x, 20)).toBe(255)
    expect(alphaAt(l, 50, 5)).toBe(0)
    l.beginStroke('eraser', 10, MASK_PAINT, 50, 20)
    l.endStroke()
    expect(alphaAt(l, 50, 20)).toBe(0)
    expect(alphaAt(l, 30, 20)).toBe(255)
    expect(l.changes).toBe(2)
  })

  it('a stroke cancelled midway (a second finger: a pinch) leaves no paint and no undo step', () => {
    const l = new PaintLayer(100, 40)
    l.beginStroke('brush', 6, MASK_PAINT, 5, 20)
    l.endStroke()
    l.beginStroke('brush', 6, MASK_PAINT, 50, 20)
    l.strokeTo(90, 20)
    expect(alphaAt(l, 70, 20)).toBe(255)
    l.cancelStroke()
    expect(alphaAt(l, 70, 20)).toBe(0)
    expect(alphaAt(l, 5, 20)).toBe(255)
    expect(l.changes).toBe(1)
    l.cancelStroke() // nothing under way: nothing happens
    expect(l.changes).toBe(1)
  })

  it('shapes (the keyboard tool), invert and clear', () => {
    const l = new PaintLayer(10, 10)
    l.shape('rect', 0, 0, 5, 10, MASK_PAINT)
    expect(l.coverage()).toBe(0.5)
    l.invert(MASK_PAINT)
    expect(alphaAt(l, 0, 0)).toBe(0)
    expect(alphaAt(l, 9, 9)).toBe(255)
    l.shape('ellipse', 0, 0, 10, 10, MASK_PAINT)
    expect(alphaAt(l, 5, 5)).toBe(255)
    expect(alphaAt(l, 0, 0)).toBe(0)
    l.clear()
    expect(l.coverage()).toBe(0)
    // A shape off the edges is clipped; one with no size does nothing.
    l.shape('rect', -5, -5, 8, 8, MASK_PAINT)
    expect(l.coverage()).toBeCloseTo(0.09)
    const n = l.changes
    l.shape('rect', 3, 3, 0, 4, MASK_PAINT)
    expect(l.changes).toBe(n)
  })

  it('undo and redo, many steps back (past checkpoints) and forward', () => {
    const l = new PaintLayer(40, 1)
    for (let x = 0; x < 30; x++) l.shape('rect', x, 0, 1, 1, MASK_PAINT)
    expect(l.coverage()).toBeCloseTo(30 / 40)
    for (let i = 0; i < 25; i++) l.undo()
    expect(l.coverage()).toBeCloseTo(5 / 40)
    expect(alphaAt(l, 4, 0)).toBe(255)
    expect(alphaAt(l, 5, 0)).toBe(0)
    for (let i = 0; i < 10; i++) l.redo()
    expect(l.coverage()).toBeCloseTo(15 / 40)
    // Something new drops what could be redone.
    l.shape('rect', 39, 0, 1, 1, MASK_PAINT)
    expect(l.canRedo).toBe(false)
    for (let i = 0; i < 100; i++) l.undo()
    expect(l.coverage()).toBe(0)
    expect(l.canUndo).toBe(false)
  })

  it('exports the mask as the API wants it: transparent where painted, opaque elsewhere', () => {
    const l = new PaintLayer(4, 2)
    l.shape('rect', 0, 0, 2, 2, MASK_PAINT)
    const m = l.exportMask()
    expect([m[3], m[7], m[11], m[15]]).toEqual([0, 0, 255, 255])
    // Loading an exported mask brings back the same painted area (not undoable).
    const again = new PaintLayer(4, 2)
    again.loadMask(m)
    expect(again.coverage()).toBe(0.5)
    expect(again.canUndo).toBe(false)
    again.clear()
    again.undo()
    expect(again.coverage()).toBe(0.5)
  })

  it('markup keeps your colours on transparency', () => {
    const l = new PaintLayer(3, 1)
    l.shape('rect', 1, 0, 1, 1, [0, 120, 255, 255])
    expect(Array.from(l.exportMarkup())).toEqual([0, 0, 0, 0, 0, 120, 255, 255, 0, 0, 0, 0])
  })

  it('tells the view what changed', () => {
    const l = new PaintLayer(20, 20)
    const seen: unknown[] = []
    l.onChange((d) => seen.push(d))
    l.shape('rect', 2, 3, 4, 5, MASK_PAINT)
    expect(seen.at(-1)).toEqual({ x: 2, y: 3, w: 4, h: 5 })
    l.undo()
    expect(seen.at(-1)).toBeNull()
  })
})
