// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { BROWSER_TEMP } from './tests/browser-temp.ts'

const BROWSER_TESTS = 'tests/**/*.browser.test.ts'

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
    // STUDIO_TEST_RUN: this run's id in its temp folders' names (tests/test-run.ts).
    env: { STUDIO_TEST: '1', STUDIO_TEST_RUN: String(process.pid) },
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          include: ['tests/**/*.test.ts'],
          exclude: [BROWSER_TESTS],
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
          // STUDIO_BROWSER_TEMP: checked before each browser starts (browser-harness.ts).
          env: {
            TEMP: BROWSER_TEMP,
            TMP: BROWSER_TEMP,
            TMPDIR: BROWSER_TEMP,
            STUDIO_BROWSER_TEMP: BROWSER_TEMP
          },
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
