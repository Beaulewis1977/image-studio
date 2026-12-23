// Key storage (CLAUDE.md hard rule 2): encrypted, never in plain text (not
// even when encryption is unavailable), shown masked, never in the log.

import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { keyFingerprint, keyProblem, maskKey, SecretsService } from '../src/main/services/secrets'
import {
  FIXTURES_ADMIN_KEY,
  FIXTURES_KEY,
  fixturesKeyBox,
  seedFixtureKey
} from '../src/main/fixtures'
import { log, redact, setLogDir } from '../src/main/core/logger'
import { FAKE_ANTHROPIC_KEY } from '../tools/fake-anthropic/server'
import { FAKE_GEMINI_KEY } from '../tools/fake-gemini/server'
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
    expect(status.api?.masked).toBe('••••E0fG')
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

describe('several keys per provider (Phase 9a)', () => {
  const GKEY = 'AIzaSyD-fake-google-key-0123456789abcd'
  const GKEY2 = 'AIzaSyD-fake-google-key-second-key-wxyz'

  it('upgrades a 1.0 file: its key becomes OpenAI’s “Key 1”, in use, and the Admin key stays', async () => {
    const box = testKeyBox()
    // A 1.0 file, written the 1.0 way (keys.api / keys.admin only).
    const enc = (await box.encrypt(KEY)).toString('base64')
    const encA = (await box.encrypt(`${KEY}admin`)).toString('base64')
    const { keyFingerprint } = await import('../src/main/services/secrets')
    await writeFile(
      join(dir, 'secrets.json'),
      JSON.stringify({
        version: 1,
        keys: {
          api: { enc, fp: keyFingerprint(KEY), masked: maskKey(KEY), addedAt: 5, v: 2 },
          admin: {
            enc: encA,
            fp: keyFingerprint(`${KEY}admin`),
            masked: 'sk-…dmin',
            addedAt: 6,
            v: 2
          }
        }
      })
    )
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], box)
    await s.load()
    const st = s.status()
    expect(st.providers.openai.keys).toEqual([
      { id: 'k1', name: 'Key 1', masked: maskKey(KEY), addedAt: 5 }
    ])
    expect(st.providers.openai.active).toBe('k1')
    expect(st.api?.masked).toBe(maskKey(KEY))
    // A mask saved by 1.0 shows only its last four characters (review of PR #32).
    expect(st.admin?.masked).toBe('••••dmin')
    expect(await s.get('api')).toBe(KEY)
    expect(await s.get('admin')).toBe(`${KEY}admin`)
  })

  it('a batch job’s own key: by its fingerprint, whichever key is in use; the same key added again is found (Phase 15)', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.add('openai', 'Personal', KEY)
    const personal = s.keyRef('openai')!
    expect(personal).toMatchObject({ name: 'Personal' })
    expect(personal.fp).toHaveLength(16)
    expect(JSON.stringify(personal)).not.toContain(KEY.slice(8))
    // Another key in use: the job's own key is still the one it gets.
    await s.add('openai', 'Work', 'sk-proj-SECONDkeyQ7vR2mN8xL4kP9sT1wY6z')
    expect(s.keyRef('openai')?.name).toBe('Work')
    expect(s.keyRef('openai', personal.fp)).toEqual(personal)
    expect(await s.getByFp('openai', personal.fp)).toBe(KEY)
    // Not that fingerprint, or removed: none.
    expect(await s.getByFp('openai', 'ffffffffffffffff')).toBeNull()
    await s.delete('openai', personal.id)
    expect(s.keyRef('openai', personal.fp)).toBeNull()
    expect(await s.getByFp('openai', personal.fp)).toBeNull()
    // The same key added again (a new id): found by its fingerprint.
    await s.add('openai', 'Personal again', KEY)
    expect(s.keyRef('openai', personal.fp)).toMatchObject({
      fp: personal.fp,
      name: 'Personal again'
    })
    expect(await s.getByFp('openai', personal.fp)).toBe(KEY)
  })

  it('keeps the 1.0 shape in step, so an older version still finds OpenAI’s key in use', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.add('openai', 'Personal', KEY)
    const second = 'sk-proj-SECONDkeyQ7vR2mN8xL4kP9sT1wY6z'
    const st = await s.add('openai', 'Work', second)
    let file = JSON.parse(await readFile(join(dir, 'secrets.json'), 'utf8'))
    expect(file.keys.api.masked).toBe(maskKey(second))
    const personal = st.providers.openai.keys.find((k) => k.name === 'Personal')!
    await s.use('openai', personal.id)
    file = JSON.parse(await readFile(join(dir, 'secrets.json'), 'utf8'))
    expect(file.keys.api.masked).toBe(maskKey(KEY))
    expect(await s.get('api')).toBe(KEY)
  })

  it('a provider has several named keys; the newest is in use until you switch', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    const changes: string[] = []
    s.onChange((p) => changes.push(p))
    await s.add('google', 'Personal', GKEY)
    const st = await s.add('google', 'Second project', GKEY2)
    expect(st.providers.google.keys.map((k) => k.name)).toEqual(['Personal', 'Second project'])
    expect(await s.get('api', 'google')).toBe(GKEY2)
    await s.use('google', st.providers.google.keys[0].id)
    expect(await s.get('api', 'google')).toBe(GKEY)
    expect(changes).toEqual(['google', 'google', 'google'])
    // Google's keys never become OpenAI's.
    expect(s.has('api')).toBe(false)
    expect(s.status().api).toBeNull()
    expect(s.status().providers.google.keys[0].masked).toBe('••••abcd')
  })

  it('removing the key in use leaves none in use: never switches to another key on its own', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.add('google', 'A', GKEY)
    const st = await s.add('google', 'B', GKEY2)
    const b = st.providers.google.keys[1]
    const after = await s.delete('google', b.id)
    expect(after.providers.google.active).toBeNull()
    expect(after.providers.google.keys.map((k) => k.name)).toEqual(['A'])
    expect(s.has('api', 'google')).toBe(false)
    expect(await s.get('api', 'google')).toBeNull()
  })

  it('refuses the same key twice, a duplicate name, and an empty name', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.add('google', 'A', GKEY)
    await expect(s.add('google', 'B', GKEY)).rejects.toThrow(/saved already/)
    await expect(s.add('google', 'a', GKEY2)).rejects.toThrow(/name is saved already/)
    await expect(s.add('google', '   ', GKEY2)).rejects.toThrow(/name/)
    await expect(s.add('Not a provider!', 'A', GKEY2)).rejects.toThrow(/Unknown provider/)
  })

  it('renames a key', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    const st = await s.add('google', 'A', GKEY)
    const r = await s.rename('google', st.providers.google.keys[0].id, '  Main   project ')
    expect(r.providers.google.keys[0].name).toBe('Main project')
  })

  it('“set api” (the first-run setup) adds Key 1, Key 2… and uses the newest', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.set('api', KEY)
    const st = await s.set('api', 'sk-proj-SECONDkeyQ7vR2mN8xL4kP9sT1wY6z')
    expect(st.providers.openai.keys.map((k) => k.name)).toEqual(['Key 1', 'Key 2'])
    await s.remove('api')
    expect(s.status().providers.openai.keys.map((k) => k.name)).toEqual(['Key 1'])
    expect(s.status().api).toBeNull()
  })

  it('no key, of any provider, is in the file in readable form', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    await s.add('google', 'A', GKEY)
    await s.add('openai', 'B', KEY)
    const text = await readFile(join(dir, 'secrets.json'), 'utf8')
    for (const k of [GKEY, KEY]) {
      expect(text).not.toContain(k)
      expect(text).not.toContain(k.slice(6, 22))
    }
  })

  it('after the upgrade, OpenAI’s key stays through saves and restarts, and 1.0 can still read the key in use', async () => {
    const box = testKeyBox()
    const { keyFingerprint } = await import('../src/main/services/secrets')
    const enc = (await box.encrypt(KEY)).toString('base64')
    const encA = (await box.encrypt(`${KEY}admin`)).toString('base64')
    await writeFile(
      join(dir, 'secrets.json'),
      JSON.stringify({
        version: 1,
        keys: {
          api: { enc, fp: keyFingerprint(KEY), masked: maskKey(KEY), addedAt: 5, v: 2 },
          admin: {
            enc: encA,
            fp: keyFingerprint(`${KEY}admin`),
            masked: 'sk-…dmin',
            addedAt: 6,
            v: 2
          }
        }
      })
    )
    const a = new SecretsService(join(dir, 'secrets.json'), [dir], box)
    await a.load()
    // 1.1 saves the file (a Google key added), then the app restarts.
    await a.add('google', 'Gemini', GKEY)
    await a.flush()
    const b = new SecretsService(join(dir, 'secrets.json'), [dir], box)
    await b.load()
    expect(b.status().providers.openai.keys.map((k) => k.name)).toEqual(['Key 1'])
    expect(await b.get('api')).toBe(KEY)
    expect(await b.get('admin')).toBe(`${KEY}admin`)
    expect(await b.get('api', 'google')).toBe(GKEY)
    // Read the way 1.0 reads it: keys.api and keys.admin, decrypted as they are.
    const file = JSON.parse(await readFile(join(dir, 'secrets.json'), 'utf8'))
    const read10 = async (k: { enc: string; v: number }): Promise<string> => {
      expect(k.v).toBe(2)
      return (await box.decrypt(Buffer.from(k.enc, 'base64'))).result
    }
    expect(await read10(file.keys.api)).toBe(KEY)
    expect(file.keys.api.fp).toBe(keyFingerprint(KEY))
    expect(await read10(file.keys.admin)).toBe(`${KEY}admin`)
    // Only secrets.json holds keys: no second key file.
    expect((await readdir(dir)).filter((f) => f.startsWith('secrets'))).toEqual(['secrets.json'])
  })

  it('Google keys don’t need OpenAI’s “sk-” prefix', () => {
    expect(keyProblem(GKEY, 'google')).toBeNull()
    expect(keyProblem(GKEY, 'openai')).toMatch(/sk-/)
    expect(keyProblem('short', 'google')).toMatch(/whole key/)
  })
})

describe('a key pasted into another provider’s field (1.13.0)', () => {
  const CLAUDE = 'sk-ant-api03-Q7vR2mN8xL4kP9sT1wY6zA3b'
  const CLAUDE_ADMIN = 'sk-ant-admin01-Q7vR2mN8xL4kP9sT1wY6z'
  const GOOGLE = 'AIzaSyD-fake-google-key-0123456789abcd'

  it.each([
    ['openai', CLAUDE],
    ['openai', CLAUDE_ADMIN],
    ['openai', GOOGLE],
    ['anthropic', KEY],
    ['anthropic', CLAUDE_ADMIN],
    ['anthropic', GOOGLE],
    ['google', KEY],
    ['google', CLAUDE]
  ])('%s: refused before it’s saved or used', async (provider, key) => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    // What starts the models refresh (index.ts): never told of it.
    let changed = 0
    s.onChange(() => changed++)
    await expect(s.add(provider, 'Mine', key)).rejects.toThrow(/key/)
    if (provider === 'openai') {
      await expect(s.set('api', key)).rejects.toThrow(/key/)
      await expect(s.set('admin', key)).rejects.toThrow(/key/)
    }
    await s.flush()
    expect(changed).toBe(0)
    expect(s.has('api', provider)).toBe(false)
    expect(await s.get('api', provider)).toBeNull()
    expect(await readdir(dir)).toEqual([])
  })

  it('one saved by an older version is never handed out', async () => {
    const box = testKeyBox()
    const { keyFingerprint } = await import('../src/main/services/secrets')
    const enc = (await box.encrypt(CLAUDE)).toString('base64')
    const api = { enc, fp: keyFingerprint(CLAUDE), masked: maskKey(CLAUDE), addedAt: 5, v: 2 }
    await writeFile(join(dir, 'secrets.json'), JSON.stringify({ version: 1, keys: { api } }))
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], box)
    await s.load()
    expect(await s.get('api')).toBeNull()
    expect(await s.get('api')).toBeNull()
  })

  it('your own endpoint on Claude’s API still takes its Claude key', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], testKeyBox())
    await s.load()
    const base = 'https://api.anthropic.com/v1'
    await s.add('custom-abc', 'Key 1', CLAUDE, base)
    expect(await s.getFor('custom-abc', base)).toBe(CLAUDE)
  })
})

describe('fixtures mode keys', () => {
  /** A kept fixtures folder with these Gemini keys, the last one in use (as an older version saved them). */
  async function keptFolder(names: [string, string][]): Promise<SecretsService> {
    const keys = await Promise.all(
      names.map(async ([name, key], i) => ({
        id: `g${i}`,
        name,
        enc: (await fixturesKeyBox.encrypt(key)).toString('base64'),
        fp: keyFingerprint(key),
        masked: maskKey(key),
        addedAt: 1,
        v: 2
      }))
    )
    const google = { keys, active: keys.at(-1)!.id }
    await writeFile(
      join(dir, 'secrets.json'),
      JSON.stringify({ version: 1, keys: {}, providers: { google } })
    )
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], fixturesKeyBox)
    await s.load()
    return s
  }
  const OLD = 'sk-fake-gemini-ok-0123456789abcd'
  const seed = (s: SecretsService): Promise<void> =>
    seedFixtureKey(s, 'google', 'Personal', FAKE_GEMINI_KEY)

  it('a kept folder starts whatever its keys are called (review 2, 4)', async () => {
    const s = await keptFolder([
      ['Personal', OLD],
      ['personal 2', OLD.replace('0123', '4567')],
      ['Mine', OLD.replace('0123', '8901')]
    ])
    await seed(s)
    expect(await s.get('api', 'google')).toBe(FAKE_GEMINI_KEY)
    expect(s.status().providers.google.keys.map((k) => k.name)).toEqual([
      'Personal',
      'personal 2',
      'Mine',
      'Personal 3'
    ])
    // The next start changes nothing.
    await seed(s)
    expect(s.status().providers.google.keys).toHaveLength(4)
  })

  it('the same key saved under another name is used again; one of yours that works stays in use', async () => {
    const s = await keptFolder([
      ['Mine', FAKE_GEMINI_KEY],
      ['Personal', OLD]
    ])
    await seed(s)
    expect(s.status().providers.google.active).toBe('g0')
    const other = FAKE_GEMINI_KEY.replace('0123', '4567')
    await s.add('google', 'Other', other)
    await seed(s)
    expect(await s.get('api', 'google')).toBe(other)
  })

  it('a kept folder with 20 keys starts: none is added (review re-check, 2)', async () => {
    const old = Array.from({ length: 20 }, (_, i): [string, string] => [
      `Key ${i + 1}`,
      OLD.replace('0123', String(1000 + i))
    ])
    // None works any more: all kept, the same one in use.
    let s = await keptFolder(old)
    await seed(s)
    expect(s.status().providers.google.keys.map((k) => k.name)).toEqual(old.map(([n]) => n))
    expect(s.status().providers.google.active).toBe('g19')
    // One of them works: it's used.
    old[7][1] = FAKE_GEMINI_KEY.replace('0123', '4567')
    s = await keptFolder(old)
    await seed(s)
    expect(await s.get('api', 'google')).toBe(old[7][1])
    expect(s.status().providers.google.keys).toHaveLength(20)
  })

  it('every fake key fixtures mode saves is taken in its own field', async () => {
    const s = new SecretsService(join(dir, 'secrets.json'), [dir], fixturesKeyBox)
    await s.load()
    await s.set('api', FIXTURES_KEY)
    await s.set('admin', FIXTURES_ADMIN_KEY)
    await s.add('google', 'Personal', FAKE_GEMINI_KEY)
    await s.add('anthropic', 'Image Studio', FAKE_ANTHROPIC_KEY)
    expect(await s.get('api')).toBe(FIXTURES_KEY)
    expect(await s.get('api', 'google')).toBe(FAKE_GEMINI_KEY)
    expect(await s.get('api', 'anthropic')).toBe(FAKE_ANTHROPIC_KEY)
  })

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
