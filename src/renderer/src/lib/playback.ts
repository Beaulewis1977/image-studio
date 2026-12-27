// Play / pause for animations and videos (see components/media/AnimatedMedia).
// Starts paused, and pauses, when reduce motion is on (the OS setting, e.g.
// Windows' animation effects off).

import { useEffect, useState } from 'react'
import type { Asset } from '@shared/entities'
import { reducedMotion } from './utils'

export interface Playback {
  playing: boolean
  toggle: () => void
  /** Set as the <img>'s ref (to keep the frame it's paused on). */
  setImg: (el: HTMLImageElement | null) => void
  /** The frame it was paused on (null: use the still). */
  frame: string | null
}

/** The frame an <img> shows now, or null (a cross-origin image taints the canvas). */
function grab(el: HTMLImageElement | null): string | null {
  if (!el?.naturalWidth) return null
  try {
    const c = document.createElement('canvas')
    c.width = el.naturalWidth
    c.height = el.naturalHeight
    c.getContext('2d')?.drawImage(el, 0, 0)
    return c.toDataURL('image/png')
  } catch {
    return null
  }
}

export function usePlayback(): Playback {
  const [playing, setPlaying] = useState(() => !reducedMotion())
  const [frame, setFrame] = useState<string | null>(null)
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const q = window.matchMedia('(prefers-reduced-motion: reduce)')
    const on = (): void => {
      if (q.matches) setPlaying(false)
    }
    q.addEventListener?.('change', on)
    return () => q.removeEventListener?.('change', on)
  }, [])
  return {
    playing,
    frame,
    setImg,
    toggle: () => {
      if (playing) setFrame(grab(img))
      setPlaying((p) => !p)
    }
  }
}

/**
 * An SVG the window's record doesn't say was checked (one from before 1.14.0,
 * the first time it's shown): whether it moves isn't known, so its still
 * thumbnail is shown. Asking for that checks it: read the record again then.
 */
export function unchecked(a: Pick<Asset, 'format' | 'svgDrawn'> | null | undefined): boolean {
  return a?.format === 'svg' && !a.svgDrawn
}

/** Moves: an animated image or a video (not an SVG whose notice is shown in its place). */
export function isMoving(
  a: { animated?: boolean; media?: string; svgDrawn?: { ok: boolean } } | null | undefined
): boolean {
  return !!a && (a.media === 'video' || (!!a.animated && a.svgDrawn?.ok !== false))
}
