// How the hidden SVG window (svg-render.ts) places a drawing's root <svg>: at
// the exact size asked for, in the window's corner, with everything else of
// the root's own inline style kept (its background, a font, a fill: what the
// cleaner let through), as an <img> shows it. No DOM types, so a test can run
// it in any page.

interface Styled {
  style: { setProperty(name: string, value: string, priority?: string): void }
}

/** What the window decides: marked important, so nothing in the drawing's CSS moves or resizes it. */
export function placeRoot(el: Styled, width: number, height: number): void {
  const own: Record<string, string> = {
    display: 'block',
    position: 'absolute',
    left: '0',
    top: '0',
    right: 'auto',
    bottom: 'auto',
    margin: '0',
    'box-sizing': 'border-box',
    width: `${width}px`,
    height: `${height}px`,
    'min-width': '0',
    'min-height': '0',
    'max-width': 'none',
    'max-height': 'none'
  }
  for (const [name, value] of Object.entries(own)) el.style.setProperty(name, value, 'important')
}

/** Show the part of the picture that starts at x, y (a large one is captured in tiles). */
export function moveRoot(el: Styled, x: number, y: number): void {
  el.style.setProperty('left', `${-x}px`, 'important')
  el.style.setProperty('top', `${-y}px`, 'important')
}
