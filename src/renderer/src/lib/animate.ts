// "Animate…" on an SVG (Phase 7b): hands the SVG to a chat's composer, which
// sends the next message as "Animate SVG" (the chat model writes an animated
// SVG; its worst case is in the estimate). "Change this drawing…" (1.14.0)
// likewise: the chat's Create becomes "Code drawing (SVG)", with this drawing.

import { useEffect, useSyncExternalStore } from 'react'

export interface AnimatePick {
  sourceId: string | null
  name?: string
  /** "Change this drawing…": a code drawing from this one, not "Animate SVG". */
  change?: boolean
}

const pending = new Map<string, AnimatePick>()
const boxes = new Map<string, (p: AnimatePick) => void>()

/** Chats whose Create is "Code drawing (SVG)" now: Animate isn't available there. */
const drawing = new Set<string>()
const watching = new Set<() => void>()
const changed = (): void => watching.forEach((f) => f())
const watch = (f: () => void): (() => void) => {
  watching.add(f)
  return () => void watching.delete(f)
}

/** The composer's side: is this chat's Create "Code drawing (SVG)"? */
export function useDrawingFlag(sessionId: string | null, on: boolean): void {
  useEffect(() => {
    const key = sessionId ?? ''
    if (!on) return
    drawing.add(key)
    changed()
    return () => {
      drawing.delete(key)
      changed()
    }
  }, [sessionId, on])
}

/** Animate can't be picked in this chat now (its Create is Code drawing). */
export function useAnimateBlocked(sessionId: string | undefined): boolean {
  return useSyncExternalStore(watch, () => sessionId !== undefined && drawing.has(sessionId))
}

/** Ask this chat's composer to animate an SVG (it takes it when it's shown). */
export function animateInComposer(sessionId: string, pick: AnimatePick): void {
  const box = boxes.get(sessionId)
  if (box) box(pick)
  else pending.set(sessionId, pick)
}

/** The composer's side: called with each request for this chat. */
export function useAnimateInbox(sessionId: string | null, fn: (p: AnimatePick) => void): void {
  useEffect(() => {
    const key = sessionId ?? ''
    boxes.set(key, fn)
    const p = pending.get(key)
    if (p) fn(p)
    pending.delete(key)
    return () => {
      if (boxes.get(key) === fn) boxes.delete(key)
    }
  }, [sessionId, fn])
}
