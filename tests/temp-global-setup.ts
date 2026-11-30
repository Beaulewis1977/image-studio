// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
// Runs once around the Node tests (see vitest.config.ts): fails the run if it
// left any studio-test-* folder in %TEMP% (each test removes its own; see
// tests/temp-cleanup.ts). Only this run's folders are counted (their names
// hold its id, see test-run.ts): another test run on this PC at the same
// time has its own. Nothing is deleted here; a leftover is named for a look.
//
//

import { readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { BROWSER_TEMP_PREFIX } from './browser-temp'
import { TEST_TEMP_PREFIX } from './test-run'

export function tempFolders(): string[] {
  return (
    readdirSync(tmpdir(), { withFileTypes: true })
      // The browser tests' own temp folder is checked by browser-global-setup.ts.
      .filter(
        (d) =>
          d.isDirectory() &&
          d.name.startsWith(TEST_TEMP_PREFIX) &&
          !d.name.startsWith(BROWSER_TEMP_PREFIX)
      )
      .map((d) => d.name)
      .sort()
  )
}

export default function setup(): () => void {
  const before = new Set(tempFolders())
  return () => {
    const left = tempFolders().filter((name) => !before.has(name))
    if (left.length === 0) return
    throw new Error(
      `The tests left ${left.length} studio-test-* folder(s) in ${tmpdir()}:\n` +
        left.map((name) => `  ${name}`).join('\n') +
        '\nEach test must remove its own temp folders (afterEach/afterAll, or try/finally).'
    )
  }
}
