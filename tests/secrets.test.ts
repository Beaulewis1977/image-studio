// Key storage (CLAUDE.md hard rule 2): encrypted, never in plain text (not
// even when encryption is unavailable), shown masked, never in the log.

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { keyProblem, maskKey, SecretsService } from '../src/main/services/secrets'
import { fixturesKeyBox } from '../src/main/fixtures'
import { log, redact, setLogDir } from '../src/main/core/logger'
import { makeTemp, removeTemp, testKeyBox } from './helpers'

const KEY = 'sk-proj-Q7vR2mN8xL4kP9sT1wY6zA3bC5dE0fG'

let dir: string
beforeEach(async () => {
  dir = await makeTemp('secrets')
})
afterEach(async () => {
  await removeTemp(dir)
})

describe('SecretsService', () => {
  it('stores the key encrypted: the file never holds it, in any form', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    const status = await s.set('api', KEY)
    expect(status.api?.masked).toBe('sk-proj-…E0fG')
    const text = await readFile(join(dir, 'secrets.json'), 'utf8')
    expect(text).not.toContain(KEY)
    expect(text).not.toContain(KEY.slice(8, 24))
    expect(text).not.toContain(Buffer.from(KEY).toString('base64').slice(0, 20))
    expect(await s.get('api')).toBe(KEY)
  })

  it('reads the key back after a restart (decrypting it)', async () => {
    const box = testKeyBox()
    const a = new SecretsService(join(dir, 'secrets.json'), [dir], box)
    await a.load()
    await a.set('api', KEY)
    const b = new SecretsService(join(dir, 'secrets.json'), [dir], box)
    await b.load()
    expect(b.status().api?.masked).toBe(maskKey(KEY))
    expect(await b.get('api')).toBe(KEY)
  })

  it('saves nothing when Windows can’t encrypt (never plain text)', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox({ available: false }))
    await s.load()
    await expect(s.set('api', KEY)).rejects.toThrow(/never stored in plain text/)
    await expect(readFile(join(dir, 'secrets.json'), 'utf8')).rejects.toThrow()
  })

  it('a key that can’t be decrypted here is reported, not used', async () => {
    const a = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await a.load()
    await a.set('api', KEY)
    const other = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await other.load()
    expect(await other.get('api')).toBeNull()
    expect(other.status().unreadable).toEqual(['api'])
  })

  it('removes a key', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.set('admin', KEY)
    await s.remove('admin')
    expect(s.status().admin).toBeNull()
    expect(await s.get('admin')).toBeNull()
  })

  it('refuses things that aren’t keys', () => {
    expect(keyProblem('')).toBeTruthy()
    expect(keyProblem('sk-short')).toMatch(/whole key/)
    expect(keyProblem('pk-abcdefghijklmnopqrstu')).toMatch(/sk-/)
    expect(keyProblem('sk-abc def ghijklmnopqrstuvw')).toMatch(/spaces/)
    expect(keyProblem(KEY)).toBeNull()
  })

  it('a hand-edited secrets.json with junk is ignored safely', async () => {
    await writeFile(join(dir, 'secrets.json'), JSON.stringify({ keys: { api: { enc: 5 } } }))
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    expect(s.status().api).toBeNull()
  })
})

describe('fixtures mode keys', () => {
  it('only fake keys are accepted (a real key is never stored without real encryption)', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], fixturesKeyBox)
    await s.load()
    await expect(s.set('api', KEY)).rejects.toThrow(/fake keys/)
    await s.set('api', 'sk-fake-ok-abcdefghijklmnop')
    expect(await s.get('api')).toBe('sk-fake-ok-abcdefghijklmnop')
  })
})

describe('the log', () => {
  it('never contains a saved key', async () => {
    setLogDir(join(dir, 'logs'))
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.set('api', KEY)
    log.warn(`Request failed for ${KEY}`, new Error(`bad key ${KEY}`))
    log.info(`Authorization: Bearer ${KEY}`)
    await log.flush()
    setLogDir(undefined)
    const text = await readFile(join(dir, 'logs', 'main.log'), 'utf8')
    expect(text).not.toContain(KEY)
    expect(text).toContain('[redacted]')
    expect(redact(`x ${KEY} y`)).not.toContain(KEY)
  })
})
