// The SVG render window's preload (Phase 7b): runs in a hidden, sandboxed,
// offscreen window with no page, no network and no Node. It is given a
// sanitized SVG (svg-safe.ts), shows it inline at the size asked for, under
// a Content-Security-Policy with no scripts, and moves its animations
// (SMIL and CSS) to each time asked for, so the main process can capture that
// frame. It also draws captions as transparent PNGs (canvas, Windows' fonts
// and emoji). It exposes nothing to any page.

import { ipcRenderer } from 'electron'
import { layoutCaption } from '@shared/caption-layout'
import { moveRoot, placeRoot } from './svg-root'

let el: SVGSVGElement | null = null

interface Load {
  id: number
  svg: string
  width: number
  height: number
  /** A colour behind it (#rrggbb), for formats without transparency. */
  background?: string
}

ipcRenderer.on('svg:load', (_e, job: Load) => {
  try {
    if (!document.querySelector('meta[http-equiv]')) {
      const meta = document.createElement('meta')
      meta.httpEquiv = 'Content-Security-Policy'
      meta.content = "default-src 'none'; style-src 'unsafe-inline'"
      document.head.append(meta)
    }
    const bg =
      job.background && /^#[0-9a-f]{6}$/i.test(job.background) ? job.background : 'transparent'
    document.body.style.cssText = `margin:0;overflow:hidden;background:${bg}`
    const doc = new DOMParser().parseFromString(job.svg, 'image/svg+xml')
    const root = doc.documentElement
    if (doc.querySelector('parsererror') || root.localName !== 'svg')
      throw new Error('The SVG couldn’t be read.')
    el = document.importNode(root, true) as unknown as SVGSVGElement
    el.setAttribute('width', String(job.width))
    el.setAttribute('height', String(job.height))
    // Its own inline style stays (a background, say); only its place and size are set.
    placeRoot(el, job.width, job.height)
    document.body.replaceChildren(el)
    el.pauseAnimations()
    ipcRenderer.send('svg:loaded', { id: job.id })
  } catch (err) {
    ipcRenderer.send('svg:loaded', { id: job.id, error: String((err as Error)?.message ?? err) })
  }
})

interface Seek {
  id: number
  /** ms from the start. */
  t: number
  /** The part of the picture to show (tiles: the window is at most the screen's size). */
  x: number
  y: number
}

ipcRenderer.on('svg:seek', (_e, s: Seek) => {
  if (!el) return
  moveRoot(el, s.x, s.y)
  el.setCurrentTime(s.t / 1000)
  for (const a of document.getAnimations()) {
    a.pause()
    a.currentTime = s.t
  }
  // Two frames later it's drawn.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => ipcRenderer.send('svg:seeked', { id: s.id }))
  )
})

/** A caption to draw: the text, how it looks, and the frame it must fit in. */
interface Caption {
  id: number
  text: string
  family: string
  weight: number
  color: string
  align: 'left' | 'center' | 'right'
  box: boolean
  sizePx: number
  frameWidth: number
  frameHeight: number
  margin: number
}

// A caption as a transparent PNG (Phase 7b): wrapped and made smaller to fit
// (caption-layout.ts), drawn on a canvas with Windows' fonts; emoji come from
// Windows' emoji font. Nothing is added to the page; the text is only drawn.
ipcRenderer.on('svg:caption', (_e, job: Caption) => {
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('The caption couldn’t be drawn.')
    const family = JSON.stringify(String(job.family).replace(/[^\w ]/g, ''))
    const font = (px: number): string =>
      `${job.weight === 700 ? 700 : 400} ${px}px ${family}, "Segoe UI Emoji", "Segoe UI Symbol", sans-serif`
    const measure = (s: string, px: number): number => {
      ctx.font = font(px)
      return ctx.measureText(s).width
    }
    const L = layoutCaption(job.text, measure, job)
    canvas.width = Math.max(1, Math.ceil(L.width))
    canvas.height = Math.max(1, Math.ceil(L.height))
    if (job.box) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.font = font(L.px)
    ctx.textBaseline = 'middle'
    ctx.textAlign = job.align
    const x =
      job.align === 'left' ? L.pad : job.align === 'right' ? canvas.width - L.pad : canvas.width / 2
    const color = /^#[0-9a-f]{6}$/i.test(job.color) ? job.color : '#ffffff'
    L.lines.forEach((line, i) => {
      const y = L.pad + L.lineHeight * (i + 0.5)
      if (!job.box) {
        // An outline, so the text reads on any picture.
        ctx.lineJoin = 'round'
        ctx.lineWidth = L.pad * 2
        ctx.strokeStyle = 'rgba(0,0,0,0.6)'
        ctx.strokeText(line, x, y)
      }
      ctx.fillStyle = color
      ctx.fillText(line, x, y)
    })
    ipcRenderer.send('svg:captioned', {
      id: job.id,
      png: canvas.toDataURL('image/png'),
      px: L.px,
      lines: L.lines.length
    })
  } catch (err) {
    ipcRenderer.send('svg:captioned', { id: job.id, error: String((err as Error)?.message ?? err) })
  }
})

ipcRenderer.send('svg:ready')
