// axe-core in a test page (Phase 8): serious and critical problems, as lines.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { Page } from 'playwright'

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')

interface Violation {
  id: string
  impact: string
  help: string
  nodes: { target: string[]; failureSummary?: string }[]
}

export async function check(page: Page, where: string): Promise<string[]> {
  await page.waitForTimeout(250)
  // Through DevTools (not a script tag): the phone's pages have a strict CSP.
  if (!(await page.evaluate(() => 'axe' in globalThis))) await page.evaluate(AXE)
  const found = (await page.evaluate(async () => {
    const axe = (
      globalThis as unknown as {
        axe: { run: (c: unknown, o: unknown) => Promise<{ violations: unknown[] }> }
      }
    ).axe
    const r = await axe.run((globalThis as unknown as { document: unknown }).document, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'],
      resultTypes: ['violations']
    })
    return r.violations
  })) as Violation[]
  // A gallery tile's name starts with the name shown under it, then says in
  // words what its badges and stars show ("GIF", "★★★"): right for a screen
  // reader, but not "the visible text" axe compares it with (that one rule,
  // on tiles only).
  const tileName = (v: Violation, n: Violation['nodes'][number]): boolean =>
    v.id === 'label-content-name-mismatch' && n.target.some((t) => t.includes('gallery-cell'))
  return found
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) =>
      v.nodes
        .filter((n) => !tileName(v, n))
        .slice(0, 4)
        .map(
          (n) =>
            `${where} · ${v.id} (${v.impact}): ${v.help} @ ${n.target.join(' ')} :: ${(n.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 260)}`
        )
    )
}
