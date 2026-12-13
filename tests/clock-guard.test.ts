// 1.8.4, review round 1 of PR #44: the lint guard that keeps clock waits out
// of the node tests (eslint.config.js) refuses the usual forms, and covers
// exactly the files Vitest runs as node tests (vitest.config.ts), so a node
// test can't sit outside it. The browser tests keep their own waits.

import { readdirSync } from 'node:fs'
import { join, matchesGlob, relative } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import config from '../vitest.config'

const root = join(import.meta.dirname, '..')
const eslint = new ESLint({ cwd: root })
// ESLint loads its config, parser and plugins on its first run: done once,
// here, while the file loads (a busy machine once took 53 s for it inside a
// test), so the tests below time only what they check.
await eslint.lintText('', { filePath: join(root, 'tests/probe.test.ts') })
/** The guard's own messages (the network rule in src/main shares the rule name). */
const GUARD = /^Wait for (the event|what the sleep was for)/

/** The lines the guard speaks up on in `code`, as if it were the file `file` (repo-relative). */
async function guardedLines(code: string, file: string): Promise<number[]> {
  const [r] = await eslint.lintText(code, { filePath: join(root, file) })
  expect(r.messages.filter((m) => m.fatal)).toEqual([])
  return r.messages
    .filter((m) => m.ruleId === 'no-restricted-syntax' && GUARD.test(m.message))
    .map((m) => m.line)
}

/** Vitest's node project, as vitest.config.ts has it. */
const nodeProject = (() => {
  const projects = (config.test?.projects ?? []) as {
    test?: { name?: string; include?: string[]; exclude?: string[] }
  }[]
  const p = projects.find((x) => x.test?.name === 'node')?.test
  if (!p?.include) throw new Error('vitest.config.ts has no node project')
  return { include: p.include, exclude: p.exclude ?? [] }
})()
const inNodeProject = (file: string): boolean =>
  nodeProject.include.some((g) => matchesGlob(file, g)) &&
  !nodeProject.exclude.some((g) => matchesGlob(file, g))

/** Every .ts file under tests/, repo-relative with forward slashes. */
const testsFiles = (readdirSync(join(root, 'tests'), { recursive: true }) as string[])
  .map((f) => relative(root, join(root, 'tests', f)).replaceAll('\\', '/'))
  .filter((f) => f.endsWith('.ts'))

/** Each form on one line (after the imports line), so one lint run per file sees them all. */
const FORMS: Record<string, string> = {
  'vi.waitFor': 'export const a1 = vi.waitFor(() => 1)',
  "vi['waitFor']": "export const a2 = vi['waitFor'](() => 1)",
  'vi.waitUntil': 'export const a3 = vi.waitUntil(() => true)',
  'expect.poll': 'export const a4 = expect.poll(() => 1).toBe(1)',
  "expect['poll']": "export const a5 = expect['poll'](() => 1).toBe(1)",
  'a sleep on setTimeout': 'export const a6 = new Promise((r) => setTimeout(r, 50))',
  'a sleep on globalThis.setTimeout':
    'export const a7 = new Promise((r) => globalThis.setTimeout(r, 50))',
  "setTimeout as sleep from 'node:timers/promises'":
    "import { setTimeout as sleep } from 'node:timers/promises'; export const a8 = sleep(50)",
  "'timers/promises' as a namespace":
    "import * as timers from 'timers/promises'; export const a9 = timers.setTimeout(50)",
  "'node:timers/promises' imported later": "export const a10 = import('node:timers/promises')",
  "'node:timers/promises' required": "export const a11 = require('node:timers/promises')"
}
const SOURCE = ["import { expect, vi } from 'vitest'", ...Object.values(FORMS)].join('\n')

/** How many times the guard speaks up for each form, in each of these files (one lint run each). */
async function table(files: string[]): Promise<Record<string, Record<string, number>>> {
  const out: Record<string, Record<string, number>> = {}
  for (const file of files) {
    const lines = await guardedLines(SOURCE, file)
    out[file] = Object.fromEntries(
      Object.keys(FORMS).map((form, i) => [form, lines.filter((l) => l === i + 2).length])
    )
  }
  return out
}
const each = (files: string[], n: number): Record<string, Record<string, number>> =>
  Object.fromEntries(
    files.map((f) => [f, Object.fromEntries(Object.keys(FORMS).map((form) => [form, n]))])
  )

describe('the clock guard (npm run lint)', () => {
  it('refuses the usual forms of a clock wait in a node test, a node test under tests/browser/, and a helper', async () => {
    const files = ['tests/probe.test.ts', 'tests/browser/example.test.ts', 'tests/probe.ts']
    expect(await table(files)).toEqual(each(files, 1))
  })

  it('leaves the browser tests and their own helpers alone', async () => {
    const files = ['tests/probe.browser.test.ts', 'tests/browser/probe.ts']
    expect(await table(files)).toEqual(each(files, 0))
  })

  it('covers exactly the files Vitest runs as node tests', async () => {
    // The finding's example: a node test (by Vitest's lists) under tests/browser/.
    expect(inNodeProject('tests/browser/example.test.ts')).toBe(true)
    expect(inNodeProject('tests/probe.browser.test.ts')).toBe(false)
    const tests = testsFiles.filter((f) => f.endsWith('.test.ts'))
    expect(tests.filter(inNodeProject).length).toBeGreaterThan(100)
    for (const file of tests) {
      const c = (await eslint.calculateConfigForFile(join(root, file))) as {
        rules?: Record<string, unknown[]>
      }
      const rule = c.rules?.['no-restricted-syntax'] ?? []
      const on = rule.some((o) => GUARD.test(String((o as { message?: string })?.message)))
      expect(on, file).toBe(inNodeProject(file))
    }
  })
})
