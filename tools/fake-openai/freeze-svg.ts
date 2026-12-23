// The SVG that froze the drawing engine (measured 2026-12-23 with Electron
// 45: 1.6 KB, a million nested copies, not drawn after 25 s). The fake
// OpenAI's svg_heavy scenario answers with it; never shown by the app.

/** `levels` groups, each `copies` copies of the one before. */
export function nestedCopies(levels: number, copies: number): string {
  let defs = '<g id="a0"><rect width="3" height="3" fill="red"/></g>'
  for (let i = 1; i <= levels; i++)
    defs += `<g id="a${i}">${`<use href="#a${i - 1}" x="1"/>`.repeat(copies)}</g>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs>${defs}</defs><use href="#a${levels}"/></svg>`
}

export const FREEZE_SVG = nestedCopies(6, 10)
