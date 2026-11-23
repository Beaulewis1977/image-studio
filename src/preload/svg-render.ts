// The SVG render window's preload (Phase 7b): runs in a hidden, sandboxed,
// offscreen window with no page, no network and no Node. It is given a
// sanitized SVG (svg-safe.ts), shows it inline at the size asked for, under
// a Content-Security-Policy with no scripts, and moves its animations
// (SMIL and CSS) to each time asked for, so the main process can capture that
// frame. It exposes nothing to any page.

import { ipcRenderer } from 'electron'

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
    el.style.cssText = 'display:block;position:absolute;left:0;top:0'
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
  el.style.left = `${-s.x}px`
  el.style.top = `${-s.y}px`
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

ipcRenderer.send('svg:ready')
