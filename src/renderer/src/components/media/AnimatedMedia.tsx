// An image that may move: animated GIF / WebP / PNG play in an <img> (never
// inline SVG or HTML, so nothing in the file can run), videos (MP4, WebM)
// in a muted, looping <video>. A Pause / Play button stops it; with
// "reduce motion" on (the OS setting, e.g. Windows' animation effects off)
// it starts paused. Paused, an animation shows the frame it stopped on when
// that can be drawn (same-origin), else its still thumbnail.
//
// The button is separate (PlayToggle) so it can sit outside a clickable
// card: a <button> can't hold another button.

import { useEffect, useRef } from 'react'
import { Pause, Play } from 'lucide-react'
import type { Playback } from '@/lib/playback'
import { cn } from '@/lib/utils'

export function PlayToggle({ playback, className }: { playback: Playback; className?: string }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        e.preventDefault()
        playback.toggle()
      }}
      aria-label={playback.playing ? 'Pause animation' : 'Play animation'}
      data-anim-toggle={playback.playing ? 'playing' : 'paused'}
      className={cn(
        'absolute bottom-2 left-2 z-10 flex size-7 items-center justify-center rounded-full bg-popover/90 text-foreground shadow ring-1 ring-border focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none',
        className
      )}
    >
      {playback.playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
    </button>
  )
}

export interface AnimatedMediaProps {
  playback: Playback
  src: string
  alt: string
  /** Shown while paused when the frame can't be drawn (e.g. the thumbnail). */
  still: string
  video?: boolean
  /**
   * A video with sound (Phase 9b: Gemini Omni's clips): the player's own
   * controls, so you can turn the sound on (it starts muted).
   */
  sound?: boolean
  className?: string
  style?: React.CSSProperties
  loading?: 'lazy' | 'eager'
  draggable?: boolean
}

export function AnimatedMedia(p: AnimatedMediaProps) {
  const vid = useRef<HTMLVideoElement>(null)
  const { playing, frame, setImg } = p.playback
  const { src, still, alt, loading, draggable, className, style } = p

  useEffect(() => {
    const v = vid.current
    if (!v) return
    if (playing) void v.play().catch(() => undefined)
    else v.pause()
  }, [playing])

  if (p.video)
    return (
      <video
        ref={vid}
        src={p.src}
        aria-label={p.alt}
        muted
        loop
        playsInline
        controls={!!p.sound}
        data-sound={p.sound ? 'controls' : undefined}
        autoPlay={playing}
        preload="metadata"
        poster={p.still}
        className={p.className}
        style={p.style}
        data-anim={playing ? 'playing' : 'paused'}
      />
    )
  return (
    <img
      ref={setImg}
      src={playing ? src : (frame ?? still)}
      alt={alt}
      loading={loading}
      draggable={draggable}
      className={className}
      style={style}
      data-anim={playing ? 'playing' : 'paused'}
    />
  )
}
