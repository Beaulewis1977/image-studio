// The models service (connection test, cache), fixtures mode's sample data
// and path masking, Back / Forward history, and the packaging check.

import { copyFile, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { checkApiBase, guardFetch } from '../src/main/core/net-guard'
import { OpenAIClient } from '../src/main/providers/openai/client'
import { createFetcher } from '../src/main/net/http'
import { ModelsService } from '../src/main/providers/openai/models-service'
import { fixturesLayout, prepareFixtures, sampleData } from '../src/main/fixtures'
import {
  createFixturesDisplay,
  fixturesDisplayRules,
  SAMPLE_DATA_DIR,
  SAMPLE_LIBRARY
} from '../src/main/fixtures/display'
import { NavHistory, type NavState } from '../src/renderer/src/lib/nav-history'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'
import { FAKE_MODELS } from '../tools/fake-openai/models'
import { makeTemp, removeTemp } from './helpers'

let dir: string
beforeEach(async () => {
  dir = await makeTemp('services')
})
afterEach(async () => {
  await removeTemp(dir)
})

describe('ModelsService', () => {
  let fake: FakeOpenAI
  let key = 'sk-fake-ok-servicetestservice'
  beforeAll(async () => {
    fake = await startFakeOpenAI({ slowMs: 600 })
  })
  afterAll(async () => {
    await fake.close()
  })
  const service = (path: string): ModelsService => {
    const client = new OpenAIClient({
      base: checkApiBase(fake.base, true),
      fetcher: createFetcher(guardFetch(fetch, () => fake.base)),
      getKey: async () => key
    })
    return new ModelsService(
      path,
      [dir],
      () => client,
      () => new Date('2026-11-17T12:00:00Z')
    )
  }

  it('the connection test reads and caches the models list', async () => {
    const s = service(join(dir, 'models-cache.json'))
    await s.load()
    expect(s.catalog()).toBeNull()
    const r = await s.testConnection()
    expect(r).toMatchObject({ ok: true, modelCount: FAKE_MODELS.length })
    await s.flush()
    const again = service(join(dir, 'models-cache.json'))
    await again.load()
    expect(again.catalog()?.image[0].id).toBe('gpt-image-2.6-sunburst')
    expect(again.lastConnection()?.ok).toBe(true)
  })

  it('a failed test keeps the cached list and says why', async () => {
    const s = service(join(dir, 'models-cache.json'))
    await s.load()
    await s.refresh()
    key = 'sk-fake-invalid_key-servicetest'
    const r = await s.testConnection()
    key = 'sk-fake-ok-servicetestservice'
    expect(r).toMatchObject({ ok: false, error: { kind: 'invalid_key' } })
    expect(s.state().catalog?.image.length).toBeGreaterThan(0)
    await s.flush()
  })

  it('a request for the old key never answers for a new one (PR #1 review)', async () => {
    const s = service(join(dir, 'models-cache.json'))
    await s.load()
    // A slow request with the old key is on its way…
    key = 'sk-fake-slow-oldkeyoldkeyoldkey'
    const old = s.refresh()
    // …when the key is replaced (the app clears the cache), and the new key is tested.
    key = 'sk-fake-invalid_key-newkeynewkey'
    s.clear()
    const r = await s.testConnection()
    expect(r).toMatchObject({ ok: false, error: { kind: 'invalid_key' } })
    // The old answer (success, models) arrives later and is dropped.
    await old
    key = 'sk-fake-ok-servicetestservice'
    expect(s.lastConnection()).toMatchObject({ ok: false, error: { kind: 'invalid_key' } })
    expect(s.catalog()).toBeNull()
    expect(s.state().refreshing).toBe(false)
    await s.flush()
  })
})

describe('ModelsService (second review)', () => {
  let fake: FakeOpenAI
  let key = 'sk-fake-slow-oldkeyoldkeyoldkey'
  beforeAll(async () => {
    fake = await startFakeOpenAI({ slowMs: 500 })
  })
  afterAll(async () => {
    await fake.close()
  })
  it('an old key’s test is marked superseded for its caller, and the window is told when requests end', async () => {
    const client = new OpenAIClient({
      base: checkApiBase(fake.base, true),
      fetcher: createFetcher(guardFetch(fetch, () => fake.base)),
      getKey: async () => key
    })
    const s = new ModelsService(join(dir, 'models-cache.json'), [dir], () => client)
    await s.load()
    const seen: boolean[] = []
    s.onChange(() => seen.push(s.state().refreshing))
    const oldTest = s.testConnection()
    expect(s.state().refreshing).toBe(true)
    key = 'sk-fake-ok-newkeynewkeynewkey'
    s.clear()
    const fresh = await s.testConnection()
    expect(fresh.superseded).toBeUndefined()
    expect(fresh.ok).toBe(true)
    const stale = await oldTest
    expect(stale.superseded).toBe(true)
    // The last thing the window heard: not refreshing.
    expect(seen.at(-1)).toBe(false)
    await s.flush()
  })
})

describe('fixtures folder', () => {
  it('the packaged app (read-only app.asar) keeps fixtures in a writable folder of its own', () => {
    const asar = 'C:\\Program Files\\Image Studio\\resources\\app.asar'
    expect(
      fixturesLayout(asar, {}, 'C:\\Users\\alex\\AppData\\Roaming\\ImageStudio-Fixtures').root
    ).toBe('C:\\Users\\alex\\AppData\\Roaming\\ImageStudio-Fixtures')
    expect(fixturesLayout(asar, {}).root).not.toContain('app.asar')
    expect(fixturesLayout('C:\\code\\image-studio', {}).root).toBe(
      join('C:\\code\\image-studio', '.fixtures-data')
    )
    expect(fixturesLayout(asar, { STUDIO_FIXTURES_DIR: 'D:\\fx' }, 'X').root).toBe('D:\\fx')
  })
})

describe('fixtures mode', () => {
  it('writes sample data once and never overwrites', async () => {
    const layout = fixturesLayout('C:\\nowhere', { STUDIO_FIXTURES_DIR: dir })
    await prepareFixtures(layout, { now: 1_800_000_000_000 })
    const first = await readFile(join(layout.dataDir, 'db', 'projects.json'), 'utf8')
    await prepareFixtures(layout, { now: 1_900_000_000_000 })
    expect(await readFile(join(layout.dataDir, 'db', 'projects.json'), 'utf8')).toBe(first)
    const trash = JSON.parse(await readFile(join(layout.dataDir, 'trash.json'), 'utf8')) as {
      items: { files: { to: string }[] }[]
    }
    expect(await readFile(trash.items[0].files[0].to)).toBeInstanceOf(Buffer)
  })

  it('sample data uses fake names only', () => {
    const data = sampleData({ root: 'R', dataDir: 'R/appdata', libraryDir: 'R/library' }, 0)
    const text = JSON.stringify({ ...data, files: data.files.map(([p]) => p) })
    // This PC's user name never appears; the sample user is alex.
    const user = userInfo().username.toLowerCase()
    if (user.length >= 3) expect(text.toLowerCase()).not.toContain(user)
    expect(text).toContain('Brand kit')
  })

  it('shows its paths as the sample PC’s', () => {
    const root = 'C:\\Users\\someone\\code\\image-studio\\.fixtures-data'
    const show = createFixturesDisplay(
      fixturesDisplayRules(root, 'C:\\Users\\someone\\code\\image-studio', 'C:\\Users\\someone')
    )
    expect(
      show({
        a: `${root}\\appdata\\logs`,
        b: [`${root.replace(/\\/g, '/')}/library/x.png`],
        c: 'C:\\Users\\someone\\Desktop'
      })
    ).toEqual({
      a: `${SAMPLE_DATA_DIR}\\logs`,
      b: [`${SAMPLE_LIBRARY.replace(/\\/g, '/')}/x.png`],
      c: 'C:\\Users\\alex\\Desktop'
    })
  })
})

describe('Back / Forward history', () => {
  const st = (view: NavState['view'], sessionId: string | null = null): NavState => ({
    view,
    sessionId,
    projectId: null,
    settingsSection: null
  })
  it('records moves, goes back and forward, skips gone chats', () => {
    const h = new NavHistory()
    h.record(st('home'), 0)
    h.record(st('session', 'a'), 1000)
    h.record(st('trash'), 2000)
    const valid = (s: NavState): boolean => s.sessionId !== 'gone'
    expect(h.go(-1, valid)?.state).toEqual(st('session', 'a'))
    expect(h.go(1, valid)?.state).toEqual(st('trash'))
    expect(h.go(1, valid)).toBeNull()
    h.record(st('session', 'gone'), 3000)
    h.record(st('settings'), 4000)
    expect(h.go(-1, valid)?.state).toEqual(st('trash'))
  })
  it('quickly stepping through chats is one move', () => {
    const h = new NavHistory()
    h.record(st('session', 'a'), 0)
    h.record(st('session', 'b'), 1000)
    h.record(st('session', 'c'), 1100)
    expect(h.size).toBe(2)
  })
})

describe('packaging', () => {
  const require = createRequire(import.meta.url)
  const { unexpectedEntries, missingLicenses } = require('../scripts/check-asar.cjs') as {
    unexpectedEntries: (l: string[]) => string[]
    missingLicenses: (dir: string) => string[]
  }
  it('app.asar may only hold the built app', () => {
    expect(
      unexpectedEntries([
        '/package.json',
        '/out/main/index.js',
        '/out/renderer/index.html',
        '/resources/icon.png'
      ])
    ).toEqual([])
    expect(
      unexpectedEntries([
        '/out/main/index.js.map',
        '/node_modules/x/index.js',
        '/.env',
        '/out/notes.txt'
      ])
    ).toHaveLength(4)
  })
  it('the license and the notices go next to the app, or the build fails (1.12.1)', async () => {
    const root = resolve(import.meta.dirname, '..')
    const yml = await readFile(join(root, 'electron-builder.yml'), 'utf8')
    const block = /\nextraFiles:\n((?: {2}.*\n)+)/.exec(yml)![1]
    const files = [...block.matchAll(/- from: (\S+)\n {4}to: (\S+)/g)].map((m) => [m[1], m[2]])
    expect(files).toEqual([
      ['LICENSE', 'LICENSE.txt'],
      ['THIRD_PARTY_NOTICES', 'THIRD_PARTY_NOTICES.txt']
    ])
    const packed = await makeTemp('app-licenses')
    try {
      expect(missingLicenses(packed)).toEqual(['LICENSE.txt', 'THIRD_PARTY_NOTICES.txt'])
      for (const [from, to] of files) await copyFile(join(root, from), join(packed, to))
      expect(missingLicenses(packed)).toEqual([])
    } finally {
      await removeTemp(packed)
    }
  })
  it('electron-builder packs only out/ and runs the check', async () => {
    const yml = await readFile(resolve(import.meta.dirname, '..', 'electron-builder.yml'), 'utf8')
    expect(yml).toMatch(/afterPack: scripts\/check-asar\.cjs/)
    expect(yml).toMatch(
      /files:\n {2}- out\/main\/\*\*\n {2}- out\/preload\/\*\*\n {2}- out\/renderer\/\*\*/
    )
  })
})
