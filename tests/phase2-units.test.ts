// Phase 2's building blocks: cost math for every pricing unit (and unknown
// prices), OpenAI's image token formula, the spending gate, the network
// policy (user-entered hosts, result-download grants) and the result
// downloader, the SSE parser, the settings upgrade (with its backup), the
// session log (saved as it streams), and the provider contract every provider
// passes against its fake server.

import { readFile, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { costOf, priceUsd, type PriceTable } from '../src/shared/pricing'
import { gate } from '../src/shared/gate'
import { DEFAULT_SETTINGS, SETTINGS_VERSION } from '../src/shared/types'
import type { UsageLine } from '../src/shared/providers/types'
import { checkUserBase, DownloadGrants, guardFetch, policyAllows } from '../src/main/core/net-guard'
import { downloadResult } from '../src/main/net/downloader'
import { parseSse } from '../src/main/net/sse'
import {
  imageOutputTokens,
  estimateImage,
  openaiPrices,
  LONG_CONTEXT_TOKENS
} from '../src/main/providers/openai/prices'
import { SettingsService } from '../src/main/services/settings'
import { SessionLog, messagesPath } from '../src/main/chat/session-log'
import type { OpContext, Provider } from '../src/main/providers/types'
import {
  startFakeco,
  FakecoProvider,
  FAKECO_KEY,
  type FakecoServer
} from '../tools/fake-provider-b'
import { chatHarness, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'

const ref = { provider: 'p', model: 'm' }
const line = (
  unit: UsageLine['unit'],
  quantity: number,
  extra: Partial<UsageLine> = {}
): UsageLine => ({
  category: 'chat',
  model: ref,
  unit,
  quantity,
  ...extra
})

describe('cost math', () => {
  const table: PriceTable = {
    provider: 'p',
    checked: '2026-11-18',
    sources: [],
    creditUsd: 0.01,
    entries: [
      {
        model: 'm',
        unit: 'input_token',
        usd: 2,
        per: 1_000_000,
        longContext: { aboveTokens: 272_000, usd: 4 }
      },
      { model: 'm', unit: 'image', usd: 0.04, per: 1 },
      { model: 'm', unit: 'second', usd: 0.1, per: 1 },
      { model: 'm', unit: 'megapixel', credits: 2, per: 1 }
    ]
  }
  it('prices tokens, images, seconds, megapixels and credits', () => {
    expect(priceUsd(line('input_token', 500_000), table)).toBeCloseTo(1, 10)
    expect(priceUsd(line('image', 3), table)).toBeCloseTo(0.12, 10)
    expect(priceUsd(line('second', 8), table)).toBeCloseTo(0.8, 10)
    expect(priceUsd(line('megapixel', 1.5), table)).toBeCloseTo(0.03, 10) // 1.5 MP × 2 credits × $0.01
  })
  it('uses the long-context price above the threshold', () => {
    expect(priceUsd(line('input_token', 300_000, { contextTokens: 300_000 }), table)).toBeCloseTo(
      1.2,
      10
    )
  })
  it('a dated snapshot uses its family’s price', () => {
    expect(
      priceUsd({ ...line('image', 1), model: { provider: 'p', model: 'm-2026-09-08' } }, table)
    ).toBeCloseTo(0.04, 10)
  })
  it('an unknown price is unknown, never $0', () => {
    const c = costOf([line('image', 1), line('output_token', 10)], { p: table })
    expect(c).toMatchObject({ usd: 0.04, unknown: true })
    expect(c.lines[1].usd).toBeNull()
    expect(costOf([line('image', 1)], {}).unknown).toBe(true)
    // Credits without a rate can't be priced.
    expect(priceUsd(line('megapixel', 1), { ...table, creditUsd: undefined })).toBeNull()
  })
  it('an estimate stays marked as one', () => {
    expect(costOf([line('image', 1, { estimated: true })], { p: table }).estimated).toBe(true)
  })
})

describe('OpenAI image tokens (the guide’s calculator, read 2026-11-18)', () => {
  it('gives the calculator’s numbers', () => {
    // 2.6: tiles 16 at 1024² → 196 × 4.2 (low) = 823.2, rounded up: billed 824 (1.6.1)
    expect(imageOutputTokens('gpt-image-2.6-sunburst', 1024, 1024, 'low')).toBe(824)
    expect(imageOutputTokens('gpt-image-2.6-flare', 1024, 1024, 'high')).toBe(1756)
    expect(imageOutputTokens('gpt-image-2.5-sunburst', 1024, 1024, 'medium')).toBe(439)
    expect(imageOutputTokens('gpt-image-2', 1024, 1024, 'medium')).toBe(1756)
    // Older models: the guide's table.
    expect(imageOutputTokens('gpt-image-1.5', 1024, 1536, 'high')).toBe(6240)
    expect(imageOutputTokens('gpt-image-2.6-sunburst', 1024, 1024, 'auto')).toBeNull()
  })
  it('an estimate counts every image and each partial preview (100 tokens)', () => {
    const lines = estimateImage(
      'gpt-image-2.6-sunburst',
      { size: '1024x1024', quality: 'low', count: 2, partialImages: 2, extras: {} },
      40,
      0
    )!
    expect(lines.find((l) => l.unit === 'image_output_token')?.quantity).toBe((824 + 200) * 2)
    // The prompt: a token per character, plus the request's framing (16).
    expect(lines.find((l) => l.unit === 'image_text_input_token')?.quantity).toBe(40 + 16)
    const c = costOf(lines, { openai: openaiPrices() })
    expect(c.unknown).toBe(false)
    expect(c.usd).toBeCloseTo((2048 * 30 + 56 * 5) / 1e6, 8)
  })
  it('chat prices include the long-context tier', () => {
    const t = openaiPrices()
    const sol = { provider: 'openai', model: 'gpt-6.2-sol' }
    expect(
      priceUsd(
        {
          category: 'chat',
          model: sol,
          unit: 'output_token',
          quantity: 1e6,
          contextTokens: LONG_CONTEXT_TOKENS + 1
        },
        t
      )
    ).toBe(15)
    expect(
      priceUsd(
        { category: 'chat', model: sol, unit: 'output_token', quantity: 1e6, contextTokens: 1000 },
        t
      )
    ).toBe(10)
  })
})

describe('the spending gate', () => {
  const spending = {
    ...DEFAULT_SETTINGS.spending,
    askAboveUsd: 0.5,
    dailyCap: { enabled: false, usd: 5 }
  }
  const est = (usd: number, unknown = false) => ({ lines: [], usd, unknown })
  const today = { spent: 0, reserved: 0 }
  it('asks only over the limit, for an unknown price, or for video', () => {
    expect(gate({ estimate: est(0.49), spending, today })).toBeNull()
    expect(gate({ estimate: est(0.51), spending, today })?.reason).toBe('over-limit')
    expect(gate({ estimate: est(0.01, true), spending, today })?.reason).toBe('unknown-price')
    expect(gate({ estimate: est(0.01), spending, today, video: true })?.reason).toBe('video')
    expect(gate({ estimate: est(0.01), spending, today, mayChargeAgain: true })?.reason).toBe(
      'may-charge-again'
    )
  })
  it('the daily cap counts today’s spend and what’s under way, and can’t be confirmed past', () => {
    const cap = { ...spending, dailyCap: { enabled: true, usd: 1 } }
    expect(
      gate({ estimate: est(0.2), spending: cap, today: { spent: 0.5, reserved: 0.2 } })
    ).toBeNull()
    const over = gate({ estimate: est(0.2), spending: cap, today: { spent: 0.7, reserved: 0.2 } })
    expect(over).toMatchObject({ reason: 'daily-cap', blocked: true })
    expect(
      gate({
        estimate: est(0.2),
        spending: { ...cap, dailyCap: { enabled: false, usd: 1 } },
        today: { spent: 9, reserved: 0 }
      })
    ).toBeNull()
  })
})

describe('network policy and result downloads', () => {
  let fc: FakecoServer
  beforeEach(async () => {
    fc = await startFakeco()
  })
  afterEach(async () => {
    await fc.close()
  })
  it('a base you enter must be HTTPS (or http on this PC), without credentials or query', () => {
    expect(checkUserBase('https://my-foundry.example.com/openai/')).toBe(
      'https://my-foundry.example.com/openai'
    )
    expect(checkUserBase('http://localhost:11434/v1')).toBe('http://localhost:11434/v1')
    expect(() => checkUserBase('http://example.com/v1')).toThrow(/https/)
    expect(() => checkUserBase('https://u:p@example.com')).toThrow(/user name/)
    expect(() => checkUserBase('https://example.com/v1?key=x')).toThrow(/after \?/)
    expect(() => checkUserBase('ftp://example.com')).toThrow(/https/)
  })
  it('only granted URLs (HTTPS; loopback only for the fakes) may be downloaded, and grants expire', () => {
    let now = 0
    const g = new DownloadGrants(false, () => now)
    expect(() => g.grant('http://cdn.example.com/x.png')).toThrow()
    expect(() => g.grant('http://127.0.0.1:9/x.png')).toThrow()
    g.grant('https://cdn.example.com/x.png', 1000)
    const policy = { bases: ['https://api.openai.com/v1'], grants: g }
    expect(policyAllows('https://cdn.example.com/x.png', policy)).toBe(true)
    expect(policyAllows('https://cdn.example.com/other.png', policy)).toBe(false)
    now = 2000
    expect(policyAllows('https://cdn.example.com/x.png', policy)).toBe(false)
  })
  it('downloads without any key, never follows a redirect, and caps the size', async () => {
    const g = new DownloadGrants(true)
    const url = `${fc.base.replace('/v2', '')}/files/job_test_0.png`
    await expect(downloadResult(url, g, { maxBytes: 1e6 })).rejects.toMatchObject({
      kind: 'blocked'
    })
    g.grant(url)
    const got = await downloadResult(url, g, { maxBytes: 1e6 })
    expect(got.contentType).toBe('image/png')
    expect(fc.calls.at(-1)).toMatchObject({ keyed: false, authorization: false })
    fc.setScenario('redirect')
    await expect(downloadResult(url, g, { maxBytes: 1e6 })).rejects.toMatchObject({
      kind: 'redirect'
    })
    fc.setScenario('big')
    await expect(downloadResult(url, g, { maxBytes: 1e6 })).rejects.toMatchObject({
      kind: 'too_large'
    })
  })
  it('the guarded fetch refuses anything outside the policy', async () => {
    const f = guardFetch(fetch, () => ({ bases: [fc.base], grants: new DownloadGrants(true) }))
    await expect(f('https://example.com/')).rejects.toThrow(/allow-list/)
  })
})

describe('SSE parser', () => {
  const stream = (chunks: string[]): ReadableStream<Uint8Array> =>
    new ReadableStream({
      start(c) {
        for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch))
        c.close()
      }
    })
  it('handles chunks split anywhere, CRLF, comments and multi-line data', async () => {
    const text =
      ': keepalive\r\nevent: a\r\ndata: {"x":1}\r\n\r\ndata: line1\ndata: line2\n\nevent: b\ndata: é\n\n'
    for (const size of [1, 2, 3, 7, text.length]) {
      const chunks: string[] = []
      for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size))
      const out = []
      for await (const e of parseSse(stream(chunks))) out.push(e)
      expect(out).toEqual([
        { event: 'a', data: '{"x":1}' },
        { data: 'line1\nline2' },
        { event: 'b', data: 'é' }
      ])
    }
  })
  it('reads a very long line in many chunks', async () => {
    const big = 'x'.repeat(3_000_000)
    const chunks = [
      `data: ${big.slice(0, 10)}`,
      ...Array.from({ length: 299 }, (_, i) => big.slice(10 + i * 10_000, 10 + (i + 1) * 10_000)),
      `${big.slice(10 + 299 * 10_000)}\n\n`
    ]
    const out = []
    for await (const e of parseSse(stream(chunks))) out.push(e)
    expect(out[0].data.length).toBe(3_000_000)
  })
})

describe('settings upgrade (v1 → v2)', () => {
  let dir: string
  beforeEach(async () => {
    dir = await makeTemp('settings-v2')
  })
  afterEach(async () => {
    await removeTemp(dir)
  })
  const v1 = {
    theme: 'dark',
    generation: {
      imageModel: 'gpt-image-2.5-flare',
      size: '1536x864',
      quality: 'high',
      count: 2,
      format: 'webp',
      compression: 80,
      background: 'auto',
      moderation: 'low',
      complexity: 'medium',
      mode: 'chat',
      stream: true,
      partialImages: 1
    },
    chat: { model: 'gpt-6.2-astra', reasoningEffort: 'high', systemInstructions: 'Be brief.' },
    onboarded: true
  }
  it('keeps every choice, moves model-only options into extras, and keeps a backup of the old file', async () => {
    const path = join(dir, 'settings.json')
    await writeFile(path, JSON.stringify(v1))
    const s = new SettingsService(path, [dir])
    const v = await s.load()
    expect(v.schemaVersion).toBe(SETTINGS_VERSION)
    expect(v.generation.imageModel).toEqual({ provider: 'openai', model: 'gpt-image-2.5-flare' })
    expect(v.chat.model).toEqual({ provider: 'openai', model: 'gpt-6.2-astra' })
    expect(v.generation.extras).toEqual({
      compression: 80,
      moderation: 'low',
      complexity: 'medium'
    })
    expect(v.generation).toMatchObject({
      size: '1536x864',
      quality: 'high',
      count: 2,
      format: 'webp'
    })
    expect(v.chat.systemInstructions).toBe('Be brief.')
    expect(v.spending).toEqual(DEFAULT_SETTINGS.spending)
    const backup = JSON.parse(await readFile(join(dir, 'settings.v1-backup.json'), 'utf8'))
    expect(backup).toEqual(v1)
    expect(JSON.parse(await readFile(path, 'utf8')).schemaVersion).toBe(SETTINGS_VERSION)
  })
  it('version 2 → 3 (Phase 5): keeps every choice, adds budgets and credits, and keeps a backup', async () => {
    const path = join(dir, 'settings.json')
    const v2 = {
      ...structuredClone(DEFAULT_SETTINGS),
      schemaVersion: 2,
      theme: 'dark',
      spending: { askAboveUsd: 0.25, dailyCap: { enabled: true, usd: 1 } }
    }
    await writeFile(path, JSON.stringify(v2))
    const v = await new SettingsService(path, [dir]).load()
    expect(v.schemaVersion).toBe(SETTINGS_VERSION)
    expect(v.theme).toBe('dark')
    expect(v.spending).toEqual({
      ...DEFAULT_SETTINGS.spending,
      askAboveUsd: 0.25,
      dailyCap: { enabled: true, usd: 1 }
    })
    expect(v.spending.providers.openai.credit).toMatchObject({ enabled: false, monthlyUsd: 100 })
    expect(JSON.parse(await readFile(join(dir, 'settings.v2-backup.json'), 'utf8'))).toEqual(v2)
    expect(JSON.parse(await readFile(path, 'utf8')).schemaVersion).toBe(SETTINGS_VERSION)
  })
  it('version 3 → 4 (Phase 6): keeps every choice, adds the phone companion off, and keeps a backup', async () => {
    const path = join(dir, 'settings.json')
    const { phone: _phone, animation: _animation, ...rest } = structuredClone(DEFAULT_SETTINGS)
    const v3 = { ...rest, schemaVersion: 3, theme: 'dark' }
    await writeFile(path, JSON.stringify(v3))
    const v = await new SettingsService(path, [dir]).load()
    expect(v.schemaVersion).toBe(SETTINGS_VERSION)
    expect(v.theme).toBe('dark')
    expect(v.phone).toEqual({
      enabled: false,
      port: 47822,
      httpsPort: 8444,
      readOnly: false,
      confirmOnPc: true,
      push: false
    })
    expect(JSON.parse(await readFile(join(dir, 'settings.v3-backup.json'), 'utf8'))).toEqual(v3)
  })
  it('version 4 → 5 (Phase 7): keeps every choice (GIF frames too), adds conversion defaults, keeps a backup', async () => {
    const path = join(dir, 'settings.json')
    const { animation: _animation, ...rest } = structuredClone(DEFAULT_SETTINGS)
    const v4 = {
      ...rest,
      schemaVersion: 4,
      theme: 'dark',
      generation: {
        ...rest.generation,
        format: 'gif',
        extras: { ...rest.generation.extras, frameCount: 4, frameDuration: 120 }
      }
    }
    await writeFile(path, JSON.stringify(v4))
    const v = await new SettingsService(path, [dir]).load()
    expect(v.schemaVersion).toBe(5)
    expect(v.theme).toBe('dark')
    expect(v.generation.format).toBe('gif')
    expect(v.generation.extras).toMatchObject({ frameCount: 4, frameDuration: 120 })
    expect(v.animation).toEqual({
      format: 'webp',
      fps: 0,
      width: 0,
      plays: 0,
      repeat: 1,
      webpQuality: 80,
      webpLossless: false,
      frameMs: 200
    })
    expect(JSON.parse(await readFile(join(dir, 'settings.v4-backup.json'), 'utf8'))).toEqual(v4)
  })
  it('never overwrites an earlier backup', async () => {
    const path = join(dir, 'settings.json')
    await writeFile(join(dir, 'settings.v1-backup.json'), 'an older backup')
    await writeFile(path, JSON.stringify(v1))
    await new SettingsService(path, [dir]).load()
    expect(await readFile(join(dir, 'settings.v1-backup.json'), 'utf8')).toBe('an older backup')
    expect((await readdir(dir)).sort()).toEqual([
      'settings.json',
      'settings.v1-backup (2).json',
      'settings.v1-backup.json'
    ])
  })
})

describe('session log (saved as it streams)', () => {
  let dir: string
  beforeEach(async () => {
    dir = await makeTemp('session-log')
  })
  afterEach(async () => {
    await removeTemp(dir)
  })
  it('folds puts, text and removals; a reply still arriving comes back interrupted; a torn line costs only itself', async () => {
    const path = messagesPath(dir, 's1')
    const log = await SessionLog.open(path, () => [dir])
    const t = Date.now()
    log.put({
      id: 'u',
      sessionId: 's1',
      role: 'user',
      createdAt: t,
      updatedAt: t,
      status: 'done',
      text: 'hi'
    })
    log.put({
      id: 'a',
      sessionId: 's1',
      role: 'assistant',
      createdAt: t + 1,
      updatedAt: t + 1,
      status: 'streaming',
      text: '',
      items: []
    })
    log.appendText('a', 'Hel')
    log.appendText('a', 'lo')
    log.put({
      id: 'q',
      sessionId: 's1',
      role: 'user',
      createdAt: t + 2,
      updatedAt: t + 2,
      status: 'queued',
      text: 'later'
    })
    log.remove('q')
    await log.close()
    await writeFile(path, (await readFile(path, 'utf8')) + '{"t":"text","id":"a","d":"TORN')
    const again = await SessionLog.open(path, () => [dir])
    expect(again.list().map((m) => [m.id, m.status, m.text])).toEqual([
      ['u', 'done', 'hi'],
      ['a', 'interrupted', 'Hello']
    ])
    await again.close()
  })
})

/** The provider contract: every provider passes these against its fake server. */
function contract(
  name: string,
  make: () => Promise<{
    provider: Provider
    close(): Promise<void>
    chatModel: string
    imageModel: string
    /** Its video model (absent: it makes no video, e.g. OpenAI). */
    videoModel?: string
  }>
) {
  describe(`provider contract: ${name}`, () => {
    let p: Awaited<ReturnType<typeof make>>
    beforeEach(async () => {
      p = await make()
    })
    afterEach(async () => {
      await p.close()
    })
    it('describes its models in the common terms, with a dated price table', () => {
      const models = p.provider.models()
      expect(models.length).toBeGreaterThan(0)
      expect(models.every((m) => m.ref.provider === p.provider.info.id)).toBe(true)
      expect(models.some((m) => m.chat)).toBe(true)
      expect(models.some((m) => m.image)).toBe(true)
      expect(p.provider.prices().checked).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })
    it('streams a chat reply, with usage it can price', async () => {
      const deltas: string[] = []
      const out = await p.provider.chat!.run(
        {
          model: p.chatModel,
          instructions: '',
          context: [{ key: 'u', role: 'user', text: 'hello there', images: [] }],
          tools: [],
          resumable: false
        },
        {
          signal: new AbortController().signal,
          emit: (e) => e.type === 'text' && deltas.push(e.delta),
          onJob: async () => undefined
        }
      )
      expect(out.status).toBe('completed')
      expect(deltas.join('')).toMatch(/hello there/i)
      const cost = costOf(out.usage, { [p.provider.info.id]: p.provider.prices() })
      expect(cost.unknown).toBe(false)
      expect(cost.usd).toBeGreaterThan(0)
    })
    it('makes an image (bytes or a URL it returned), with usage it can price', async () => {
      const jobs: string[] = []
      const out = await p.provider.image!.run(
        {
          model: p.imageModel,
          prompt: 'a red fox',
          options: { count: 1, partialImages: 0, extras: {}, size: undefined },
          inputs: []
        },
        { signal: new AbortController().signal, onJob: async (h) => void jobs.push(h.id) }
      )
      expect(out.results).toHaveLength(1)
      expect(['bytes', 'url']).toContain(out.results[0].kind)
      // A job-style provider says its job id before anything else (so it can be resumed).
      if (out.results[0].kind === 'url') expect(jobs).toHaveLength(1)
      const cost = costOf(out.usage, { [p.provider.info.id]: p.provider.prices() })
      expect(cost.unknown).toBe(false)
      expect(cost.usd).toBeGreaterThan(0)
    })
    it('an estimate exists for its image models', () => {
      const lines = p.provider.estimate.image?.(
        p.imageModel,
        { count: 1, partialImages: 0, extras: {}, size: '1024x1024', quality: 'medium' },
        20,
        0
      )
      expect(lines?.length).toBeGreaterThan(0)
    })
    it('makes a video: its job id first, then the clip, priced; checked again by its id where the provider keeps it', async () => {
      if (!p.videoModel) return
      const m = p.provider.models().find((x) => x.ref.model === p.videoModel)!
      expect(m.video).toBeTruthy()
      const options = {
        duration: m.video!.defaultDuration ?? m.video!.durations[0],
        resolution: m.video!.resolutions[0],
        aspectRatio: m.video!.aspectRatios[0],
        extras: {}
      }
      expect(p.provider.estimate.video?.(p.videoModel, options, 20, 0)?.length).toBeGreaterThan(0)
      const order: string[] = []
      let handle: Parameters<OpContext['onJob']>[0] | undefined
      const out = await p.provider.video!.run(
        { model: p.videoModel, prompt: 'a red fox running', options, inputs: [] },
        {
          signal: new AbortController().signal,
          onJob: async (h) => {
            handle = h
            order.push('job')
          }
        }
      )
      order.push('result')
      expect(order).toEqual(['job', 'result'])
      expect(out.results).toHaveLength(1)
      const cost = costOf(out.usage, { [p.provider.info.id]: p.provider.prices() })
      expect(cost.unknown).toBe(false)
      expect(cost.usd).toBeGreaterThan(0)
      expect(out.usage.every((l) => l.category === 'video')).toBe(true)
      // Picked up again by its id (nothing is sent again), where the provider
      // keeps its jobs; Gemini keeps nothing for video (store: false, Phase 9b).
      if (p.provider.info.id === 'google') expect(p.provider.video!.resume).toBeUndefined()
      else {
        expect(p.provider.video!.resume).toBeTruthy()
        const again = await p.provider.video!.resume!(handle!, {
          signal: new AbortController().signal,
          onJob: async () => undefined
        })
        expect(again.results).toHaveLength(1)
      }
    })
  })
}

let ch: ChatHarness | undefined
contract('OpenAI', async () => {
  ch = await chatHarness('contract-openai')
  return {
    provider: ch.registry.get('openai')!,
    chatModel: 'gpt-6.2-sol',
    imageModel: 'gpt-image-2.6-flare',
    close: async () => ch!.close()
  }
})
contract('Fakeco (the fake second provider)', async () => {
  const server = await startFakeco()
  return {
    provider: new FakecoProvider({ base: server.base, key: FAKECO_KEY }),
    chatModel: 'fakeco-chat-1',
    imageModel: 'fakeco-image-pro',
    videoModel: 'fakeco-video-1',
    close: () => server.close()
  }
})
contract('Google Gemini (Phase 9a; video 9b)', async () => {
  ch = await chatHarness('contract-gemini')
  return {
    provider: ch.registry.get('google')!,
    chatModel: 'gemini-3.5-flash-lite',
    imageModel: 'gemini-3.1-flash-lite-image',
    videoModel: 'gemini-omni-1.2-flash',
    close: async () => ch!.close()
  }
})
