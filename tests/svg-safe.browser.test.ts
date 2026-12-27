// Browser test (PR #14 review): a cleaned SVG, opened on its own in a real
// Chromium (as you might open a saved or exported file), makes no request
// outside itself, and the same SVG uncleaned does (so the check is real).
// Each case once got past the sanitizer: CSS escapes, XML references hiding
// them in attributes, and encoded animation targets.

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { unavailableReason } from './browser-harness'
import { startApp, stopApp, type Harness } from './browser/setup'
import { sanitizeSvg } from '../src/main/media/svg-safe'
import { moveRoot, placeRoot } from '../src/preload/svg-root'
import { makeTemp, removeTemp } from './helpers'

let h: Harness | undefined
let dir = ''
beforeAll(async () => {
  h = await startApp('svg-safe-browser')
  dir = await makeTemp('svg-safe-browser')
})
afterAll(async () => {
  await stopApp(h)
  await removeTemp(dir)
})

const CASES = [
  '<rect width="9" height="9" fill="&#92;75rl(https://e.example/c.svg#x)"/>',
  '<rect width="9" height="9" filter="u&#114;l(https://e.example/d.svg#x)"/>',
  '<rect width="9" height="9" style="fill:&#92;75rl(https://e.example/e.svg#x)"/>',
  '<use href="#a"><set attributeName="&#104;ref" to="https://e.example/g.svg#x" begin="0s"/></use>',
  '<rect width="9" height="9" fill="url(https://e.example/h.svg#x)"/>',
  '<image href="https://e.example/i.png" width="9" height="9"/>',
  '<style>@\\69mport url(https://e.example/a.css);</style>',
  '<style>.a{fill:u\\rl(https://e.example/b.svg#x)}</style><rect class="a" width="9" height="9"/>',
  // A whole SVG (Phase 8, S7): its svg: prefix is XLink's namespace, so
  // svg:href would be a link an animation could set.
  '<svg xmlns="http://www.w3.org/2000/svg" xmlns:svg="http://www.w3.org/1999/xlink" width="20" height="20"><g id="a"/><use svg:href="#a"><set attributeName="svg:href" to="https://e.example/n.svg#x" begin="0s"/></use></svg>'
]
const wrap = (body: string): string =>
  body.startsWith('<svg')
    ? body
    : `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="20" height="20"><g id="a"/>${body}</svg>`

async function requests(svg: string, name: string): Promise<string[]> {
  const p = join(dir, `${name}.svg`)
  writeFileSync(p, svg)
  const page = await h!.browser!.newPage()
  const hits: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('e.example')) hits.push(r.url())
  })
  try {
    await page.goto(pathToFileURL(p).href)
    await page.waitForTimeout(300)
  } finally {
    await page.close()
  }
  return hits
}

describe('a cleaned SVG opened on its own', () => {
  it('reaches nothing outside itself (the uncleaned one does)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    let rawHits = 0
    for (const [i, body] of CASES.entries()) {
      rawHits += (await requests(wrap(body), `raw-${i}`)).length
      const clean = sanitizeSvg(wrap(body))!.svg
      expect(await requests(clean, `clean-${i}`), body).toEqual([])
    }
    // Most of these do load something when not cleaned (the test can see it).
    expect(rawHits).toBeGreaterThanOrEqual(4)
  })
})

describe('a cleaned stylesheet (fourth review of PR #14)', () => {
  it('stays valid XML, and the browser reads exactly the CSS that was checked', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    // An & and a < inside CSS strings: valid as CDATA, and as escaped text.
    const css = '.a::after{content:"fish & chips < 5"}.b{fill:#3a7}'
    for (const [i, style] of [
      `<style><![CDATA[${css}]]></style>`,
      `<style>${css.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</style>`
    ].entries()) {
      const clean = sanitizeSvg(wrap(`${style}<rect class="b" width="9" height="9"/>`))!.svg
      const p = join(dir, `style-${i}.svg`)
      writeFileSync(p, clean)
      const page = await h.browser.newPage()
      try {
        await page.goto(pathToFileURL(p).href)
        const r = await page.evaluate(() => {
          const doc = (
            globalThis as unknown as {
              document: {
                getElementsByTagName(n: string): { length: number }
                querySelector(s: string): { textContent: string | null } | null
              }
            }
          ).document
          return {
            parseError: doc.getElementsByTagName('parsererror').length,
            sheet: doc.querySelector('style')?.textContent ?? null
          }
        })
        expect(r, style).toEqual({ parseError: 0, sheet: css })
      } finally {
        await page.close()
      }
    }
  })
})

describe('the root <svg> as the hidden window draws it (1.14.0)', () => {
  it('keeps its own inline style, at exactly the size and place asked for', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    // Cleaned like any SVG: what reaches outside is gone, its background isn't.
    const svg = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" style="background:rgb(1, 2, 3);width:50%;max-width:9px;position:fixed;left:40px;margin:7px;border:2px solid red;--x:url(https://e.example/a.svg)"><style>svg{height:3px!important;top:5px!important}</style><rect width="10" height="10"/></svg>'
    )!.svg
    expect(svg).toMatch(/background:rgb\(1, 2, 3\)/)
    expect(svg).not.toMatch(/e\.example/)
    const page = await h.browser.newPage()
    try {
      await page.setContent(`<body style="margin:0">${svg}</body>`)
      const at = (run: string): Promise<unknown> =>
        page.evaluate(`(() => {
          const el = document.querySelector('svg')
          ;(${run})(el)
          const r = el.getBoundingClientRect()
          return [r.left, r.top, r.width, r.height, getComputedStyle(el).backgroundColor]
        })()`)
      const color = 'rgb(1, 2, 3)'
      expect(await at(`(el) => (${placeRoot.toString()})(el, 300, 200)`)).toEqual([
        0,
        0,
        300,
        200,
        color
      ])
      expect(await at(`(el) => (${moveRoot.toString()})(el, 120, 80)`)).toEqual([
        -120,
        -80,
        300,
        200,
        color
      ])
    } finally {
      await page.close()
    }
  })
})
