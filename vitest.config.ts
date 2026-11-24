// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { BROWSER_TEMP } from './tests/browser-temp.ts'
import { unitSet, WINDOWS_ONLY } from './tests/windows-only.ts'

const BROWSER_TESTS = 'tests/**/*.browser.test.ts'

// The Node tests run in two sets in CI (tests/windows-only.ts): STUDIO_UNIT_SET
// "portable" on Linux, "windows" on Windows. Unset (local runs): all of them.
const UNIT_SET = unitSet()
if (UNIT_SET === 'windows' && process.platform !== 'win32')
  throw new Error('STUDIO_UNIT_SET=windows runs the tests that need Windows: run it on Windows.')
const UNIT_INCLUDE = UNIT_SET === 'windows' ? [...WINDOWS_ONLY] : ['tests/**/*.test.ts']
const UNIT_EXCLUDE = UNIT_SET === 'portable' ? [BROWSER_TESTS, ...WINDOWS_ONLY] : [BROWSER_TESTS]

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, 'src/shared'),
      '@tools': resolve(import.meta.dirname, 'tools'),
      '@': resolve(import.meta.dirname, 'src/renderer/src')
    }
  },
  test: {
    environment: 'node',
    // Tests never call the real API: the network allow-list's tests and the
    // OpenAI client's tests only ever talk to the local fake server.
    env: { STUDIO_TEST: '1' },
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          include: UNIT_INCLUDE,
          exclude: UNIT_EXCLUDE,
          // Every studio-test-* folder a test makes in %TEMP% is removed (even
          // after a late store save), and the run fails if any is left behind.
          setupFiles: ['tests/temp-cleanup.ts'],
          globalSetup: ['tests/temp-global-setup.ts'],
          sequence: { groupOrder: 0 },
          testTimeout: 30_000
        }
      },
      {
        // Each browser test file starts its own Vite server and Chromium; one
        // file at a time, after the Node tests, so a busy machine can't make a
        // menu miss a timeout. They share one pre-bundled dependency cache.
        extends: true,
        test: {
          name: 'browser',
          include: [BROWSER_TESTS],
          globalSetup: ['tests/browser-global-setup.ts'],
          env: { TEMP: BROWSER_TEMP, TMP: BROWSER_TEMP, TMPDIR: BROWSER_TEMP },
          fileParallelism: false,
          sequence: { groupOrder: 1 },
          testTimeout: 30_000,
          hookTimeout: 120_000,
          expect: { poll: { timeout: 10_000 } }
        }
      }
    ]
  }
})
