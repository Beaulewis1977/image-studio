// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
// Runs once around the Node tests (see vitest.config.ts): fails the run if it
// left any studio-test-* folder in %TEMP% (each test removes its own; see
// tests/temp-cleanup.ts). Folders that were there before the run are not
// counted. Nothing is deleted here: another test run on this PC (another
// checkout) could be using a new one, and that would also be reported, so
// a leftover is named for a look instead.
//
//

import { readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { BROWSER_TEMP_PREFIX } from './browser-temp'

export function tempFolders(): string[] {
  return (
    readdirSync(tmpdir(), { withFileTypes: true })
      // The browser tests' own temp folder is checked by browser-global-setup.ts.
      .filter(
        (d) =>
          d.isDirectory() &&
          d.name.startsWith('studio-test-') &&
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
        '\nEach test must remove its own temp folders (afterEach/afterAll, or try/finally). ' +
        '(Another test run on this PC at the same time can also cause this.)'
    )
  }
}
