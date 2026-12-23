// Test helpers: temp folders (studio-test-*, removed by each test and checked
// by temp-global-setup.ts), and a stand-in for Windows encryption.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { KeyBox } from '../src/main/services/secrets'
import { TEST_TEMP_PREFIX } from './test-run'

export async function makeTemp(name: string): Promise<string> {
  // studio-test-<run id>-<name>-…: the checks after the run count this run's only.
  return mkdtemp(join(tmpdir(), `${TEST_TEMP_PREFIX}${name}-`))
}

export async function removeTemp(dir: string | undefined): Promise<void> {
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

/** Real encryption (AES-256-GCM with a random key per box), like DPAPI for the tests. */
export function testKeyBox(opts: { available?: boolean } = {}): KeyBox & { calls: number } {
  const key = randomBytes(32)
  const box = {
    calls: 0,
    available: () => opts.available ?? true,
    encrypt: async (plain: string) => {
      box.calls++
      const iv = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, iv)
      const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), enc])
    },
    decrypt: async (data: Buffer) => {
      const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      d.setAuthTag(data.subarray(12, 28))
      return { result: Buffer.concat([d.update(data.subarray(28)), d.final()]).toString('utf8') }
    }
  }
  return box
}

/** The SVG check of a tool test that isn't about it: every SVG draws in time (1.14.0). */
export const drawsFine = async (): Promise<{ state: 'ok' }> => ({ state: 'ok' })
