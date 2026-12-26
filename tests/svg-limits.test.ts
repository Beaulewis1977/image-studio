// How much drawing an SVG asks for (1.14.0): copies counted without drawing
// them, never too few. Every text goes through the cleaner first, as in the app.

import { describe, expect, it } from 'vitest'
import { SVG_LIMITS, svgProblem } from '../src/main/media/svg-limits'
import { sanitizeSvg } from '../src/main/media/svg-safe'
import { FREEZE_SVG, nestedCopies } from '../tools/fake-openai/freeze-svg'

const problem = (body: string): string | null =>
  svgProblem(
    sanitizeSvg(
      body.startsWith('<svg')
        ? body
        : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${body}</svg>`
    )!.svg
  )
const rects = (n: number, attrs = ''): string => `<rect width="1" height="1" ${attrs}/>`.repeat(n)

describe('what an SVG draws', () => {
  it('the measured freeze file (1.6 KB, a million copies) is refused; the cleaner alone kept it whole', () => {
    expect(FREEZE_SVG.length).toBeLessThan(2_000)
    expect(sanitizeSvg(FREEZE_SVG)!.removed).toEqual([])
    expect(problem(FREEZE_SVG)).toMatch(/more than 50,000 shapes, copies included/)
    expect(problem(nestedCopies(5, 10))).toMatch(/50,000 shapes/)
    // 10,000 copies drew in 0.3 s.
    expect(problem(nestedCopies(4, 10))).toBeNull()
  })

  it('ordinary drawings pass: many shapes, gradients on groups, a symbol used often, animations', () => {
    expect(
      problem(
        `<defs><linearGradient id="g"><stop offset="0"/><stop offset="1"/></linearGradient><symbol id="s">${rects(20)}</symbol><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs>` +
          `<style>.a{fill:url(#g)} @keyframes spin{to{transform:rotate(360deg)}} #x{animation:spin 2s infinite}</style>` +
          `<g fill="url(#g)"><g fill="url(#g)" id="x">${rects(3000, 'class="a"')}</g></g>${'<use href="#s"/>'.repeat(300)}<g filter="url(#f)">${rects(50)}</g>`
      )
    ).toBeNull()
  })

  it('a diagram with 2,000 arrows passes', () => {
    expect(
      problem(
        `<defs><marker id="arrow"><path d="M0 0L9 3L0 6z"/></marker></defs><g marker-end="url(#arrow)">${'<line x2="9" y2="9"/>'.repeat(2000)}</g>`
      )
    ).toBeNull()
  })

  it('too many shapes, points, levels or animations', () => {
    expect(problem(rects(SVG_LIMITS.drawn))).toMatch(/shapes/)
    const line = `<polyline id="p" points="${'1,2 '.repeat(5000)}"/>`
    expect(problem(line)).toBeNull()
    expect(problem(line + '<use href="#p"/>'.repeat(400))).toMatch(/2,000,000 points/)
    expect(problem('<g>'.repeat(70) + '</g>'.repeat(70))).toMatch(/64 levels/)
    expect(problem('<g>'.repeat(100_000))).toMatch(/64 levels/)
    const chain = Array.from({ length: 80 }, (_, i) => `<g id="c${i}"><use href="#c${i + 1}"/></g>`)
    expect(problem(chain.join(''))).toMatch(/64 levels/)
    expect(problem('<animate attributeName="x" to="1"/>'.repeat(501))).toMatch(/500 animations/)
  })

  it('a part drawn inside itself', () => {
    expect(problem('<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>')).toMatch(
      /inside itself/
    )
  })

  // 300 shapes drawn for each of 300 others (90,000), by every way a file can.
  const big = `<defs><pattern id="p" width="1" height="1">${rects(300)}</pattern><marker id="m">${rects(300)}</marker><mask id="k">${rects(300)}</mask></defs>`
  const many = rects(300)
  it.each([
    ['a fill on each shape', `${rects(300, 'fill="url(#p)"')}`],
    ['a fill the group’s shapes inherit', `<g fill="url(#p)">${many}</g>`],
    ['an inline style', `<g style="stroke:url('#p')">${many}</g>`],
    ['a class', `<style>.x{mask:url(#k)}</style>${rects(300, 'class="y x"')}`],
    ['an element rule in @media', `<style>@media all{rect{fill:url(#p)}}</style>${many}`],
    ['a rule for everything', `<style>*{fill:url(#p)}</style>${many}`],
    [
      'a selector it can’t read',
      `<style>:is(.x,.y){mask:url(#k)}</style>${rects(300, 'class="x"')}`
    ],
    ['keyframes', `<style>@keyframes z{to{fill:url(#p)}} .x{animation:z 1s}</style>${many}`],
    ['a custom property', `<g style="--c:url(#p)">${rects(300, 'style="fill:var(--c)"')}</g>`],
    [
      'a marker the group’s lines inherit',
      `<g marker-end="url(#m)">${'<line x2="1" y2="1"/>'.repeat(300)}</g>`
    ],
    ['a marker on each line', '<line x2="1" marker-start="url(#m)"/>'.repeat(300)],
    [
      'a marker lines get from a class',
      `<style>.a{marker:url(#m)}</style><g class="a">${'<line x2="1"/>'.repeat(300)}</g>`
    ],
    [
      'a marker at each step of a path that only goes sideways',
      `<path marker-mid="url(#m)" d="M0 0h${'1 '.repeat(300)}"/>`
    ],
    [
      'a marker where a path closes, again and again',
      `<path marker-mid="url(#m)" d="M0 0${'z'.repeat(300)}"/>`
    ],
    ['markers at every point', `<polyline marker-mid="url(#m)" points="${'1,2 '.repeat(300)}"/>`],
    ['an animation’s value', `<g><set attributeName="fill" to="url(#p)"/>${many}</g>`],
    [
      'an animation of another part',
      `<g id="t">${many}</g><set href="#t" attributeName="fill" to="url(#p)"/>`
    ],
    [
      'a class an animation sets',
      `<style>.x{fill:url(#p)}</style><g><set attributeName="class" to="x"/>${many}</g>`
    ]
  ])('counts what’s drawn through %s', (_what, body) => {
    expect(problem(big + body)).toMatch(/shapes|inside itself/)
  })

  it('counts a path given in the stylesheet', () => {
    const d = 'M0 0 ' + 'L1 2 '.repeat(5000)
    expect(problem(`<style>path{d:path("${d}")}</style>${'<path/>'.repeat(500)}`)).toMatch(/points/)
  })
})
