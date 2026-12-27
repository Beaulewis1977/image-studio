// A chat service with everything real except the providers' servers: the fake
// OpenAI server, the fake Gemini server and the fake second provider (Fakeco),
// in a temp folder. Tests
// never call a real API. `restart()` makes a fresh service over the same
// files, as the app does after it closes or crashes.

import { join } from 'node:path'
import { vi } from 'vitest'
import type { Draft, Message } from '../src/shared/chat'
import { DEFAULT_PROVIDER_SPENDING, DEFAULT_SETTINGS, type AppSettings } from '../src/shared/types'
import { ChatService, type ChatServiceDeps, type StopTiming } from '../src/main/chat/service'
import { ImageStore } from '../src/main/chat/image-store'
import { JobJournal } from '../src/main/chat/jobs'
import { SpendLedger } from '../src/main/chat/spend'
import {
  checkApiBase,
  DownloadGrants,
  guardFetch,
  type NetPolicy
} from '../src/main/core/net-guard'
import {
  BodyTooLargeError,
  createFetcher,
  createStreamFetcher,
  type Fetcher,
  type StreamFetcher
} from '../src/main/net/http'
import { OpenAIClient } from '../src/main/providers/openai/client'
import { ModelsService } from '../src/main/providers/openai/models-service'
import { OpenAIProvider } from '../src/main/providers/openai/provider'
import { EffortMemory } from '../src/main/providers/openai/effort-memory'
import { ProviderRegistry } from '../src/main/providers/registry'
import { Database } from '../src/main/services/db'
import { UploadStore } from '../src/main/edits/uploads'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'
import { FAKE_GEMINI_KEY, startFakeGemini, type FakeGemini } from '../tools/fake-gemini/server'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { GeminiModels } from '../src/main/providers/gemini/models'
import { GeminiProvider } from '../src/main/providers/gemini/provider'
import {
  FAKE_ANTHROPIC_KEY,
  startFakeAnthropic,
  type FakeAnthropic
} from '../tools/fake-anthropic/server'
import { AnthropicClient } from '../src/main/providers/anthropic/client'
import { AnthropicModels } from '../src/main/providers/anthropic/models'
import { AnthropicProvider } from '../src/main/providers/anthropic/provider'
import {
  FakecoProvider,
  FAKECO_KEY,
  startFakeco,
  type FakecoServer
} from '../tools/fake-provider-b'
import { makeTemp, removeTemp } from './helpers'
import { harnessChanged, until } from './until'
import type { AnyTool } from '../src/main/tools/registry'
import type { ApprovalOverrides } from '../src/main/tools/types'
import type { PhonePolicy, RequestOrigin } from '../src/shared/gate'
import type { SkillStore } from '../src/main/skills/store'

/** Optional extras for the chat service (Step 0's tool tests): more tools, approvals, the round limit. */
export interface HarnessExtras {
  /** The app's version (1.10.2: part of what a waiting card binds; default 'dev'). */
  appVersion?: string
  tools?: AnyTool[]
  approvals?: () => ApprovalOverrides
  maxToolRounds?: number
  /** Settings → Phone & remote (Phase 6). */
  phonePolicy?: () => PhonePolicy
  /** Shorter waits for stopping and quitting. */
  timing?: Partial<StopTiming>
  /** A provider's video once it's saved (Phase 9b: facts and a poster with ffmpeg). */
  describeVideo?: (assetId: string) => Promise<void>
  /** A saved SVG's pixels for the window (1.14.0). */
  svgPixels?: ChatServiceDeps['svgPixels']
  /** How long a clip's stream may go quiet (default 10 s), and may take to start. */
  videoTiming?: { idleMs: number; startMs?: number; maxAnswerBytes?: number }
  /** How the Gemini client times a stream's start (1.10.1: from when the fake has the request). */
  geminiStartTimer?: (fake: FakeGemini) => (ms: number, fire: () => void) => () => void
  /** The image skills (Phase 14a; absent: none). */
  skills?: SkillStore
  /** The keep-outside-the-mask step (Phase 14c; tests can make it throw or wait). */
  keepOutside?: ChatServiceDeps['keepOutside']
  /** Images in the Trash (Phase 14c keep). */
  trashedAssets?: ChatServiceDeps['trashedAssets']
  /** How long a resumed OpenAI reply waits queued before its note (1.7.2; default 2 min). */
  queuedNoteMs?: number
  /** With the Anthropic provider and its fake server (1.13.0); `quietMs`: how long its stream may go quiet. */
  anthropic?: boolean | { quietMs?: number }
  /** What file cards show (Phase 12b), shared with the test. */
  filePreviews?: ChatServiceDeps['filePreviews']
}

/**
 * A held key read (1.9.1): a provider's request waits at its key read, the
 * last await before the final limits check and its POST, until the test
 * releases it.
 */
export interface KeyHold {
  /** A request reached its key read (it waits there). */
  reached: Promise<void>
  release(): void
}

/** Holds a client's key reads while armed (each read waits until released). */
export function keyGate(): { hold(): KeyHold; wait(): Promise<void> } {
  let held: { arrived: () => void; go: Promise<void> } | null = null
  return {
    hold() {
      let arrived!: () => void
      const reached = new Promise<void>((r) => (arrived = r))
      let go!: () => void
      const mine = { arrived, go: new Promise<void>((r) => (go = r)) }
      held = mine
      return {
        reached,
        // A hold armed after this one (for a later request) stays armed.
        release: () => {
          if (held === mine) held = null
          go()
        }
      }
    },
    async wait() {
      const h = held
      if (!h) return
      h.arrived()
      await h.go
    }
  }
}

export interface ChatHarness {
  dir: string
  dataDir: string
  library: string
  fake: FakeOpenAI
  fakeco: FakecoServer
  /** The fake Gemini server (its key picks the scenario: geminiKey). */
  gemini: FakeGemini
  geminiKey: { value: string }
  /** The fake Claude API (only with extras.anthropic). */
  anthropic: FakeAnthropic
  anthropicKey: { value: string }
  settings: AppSettings
  /** The OpenAI key (its sk-fake-<scenario>- prefix picks the fake server's scenario). */
  key: { value: string }
  db: Database
  images: ImageStore
  uploads: UploadStore
  jobs: JobJournal
  spend: SpendLedger
  chat: ChatService
  registry: ProviderRegistry
  efforts: EffortMemory
  openai: OpenAIProvider
  /** OpenAI's models list cache (clear() as when the key changes). */
  openaiModels: ModelsService
  grants: DownloadGrants
  /** Every fetch the providers made went through this policy (as the app's guarded fetch). */
  policy: NetPolicy
  /** Hold the provider's next key reads (its requests wait right before the final check). */
  holdKey(provider: 'openai' | 'google' | 'anthropic'): KeyHold
  /**
   * Hold the image store's file reads (1.10.2): an estimate reading an Animate
   * SVG's source waits there until the test releases it.
   */
  holdReads(): KeyHold
  /**
   * The most an answer read whole (not streamed) may be, for OpenAI and Google
   * (1.9.2): a test sets a few KB to see a reply over the app's own limit
   * without building one that big (the clients still name their own limit).
   */
  answerCap: { value: number }
  /** Choose another library folder (as in Settings → Library & files). */
  setLibrary(dir: string): void
  /**
   * A fresh service over the same files (the app after a restart). `kill`:
   * the old process ends after its close() (replies still running write
   * nothing more); `before`: done to the files while the app is closed.
   */
  restart(o?: { kill?: boolean; before?: () => Promise<void>; version?: string }): Promise<void>
  messages(sid: string): Promise<Message[]>
  /**
   * Your OK on the card showing now (a waiting message, or `key`: a card in
   * its reply), naming that card as the app's buttons do (1.10.2).
   */
  ok(sid: string, messageId: string, key?: string | null, origin?: RequestOrigin): Promise<void>
  /** "Retry anyway" on the Retry card showing now, naming it (1.10.2). */
  okRetry(sid: string, replyId: string, origin?: RequestOrigin): Promise<void>
  /** The id of the card showing now on a message (`key`: a card in its reply). */
  cardOf(sid: string, messageId: string, key?: string | null): Promise<string | undefined>
  /** Wait until the session's reply (and its queue) is done. */
  idle(sid: string, timeout?: number): Promise<Message[]>
  draft(text: string, patch?: Partial<Draft>): Draft
  close(): Promise<void>
}

export const GEMINI_CHAT = { provider: 'google', model: 'gemini-3.5-flash-lite' }
export const GEMINI_IMAGE = { provider: 'google', model: 'gemini-3.1-flash-lite-image' }
export const CLAUDE_CHAT = { provider: 'anthropic', model: 'claude-sonnet-5-6' }
export const CLAUDE_HAIKU = { provider: 'anthropic', model: 'claude-haiku-5-5' }
export const OPENAI_CHAT = { provider: 'openai', model: 'gpt-6.2-sol' }
export const OPENAI_IMAGE = { provider: 'openai', model: 'gpt-image-2.6-sunburst' }
export const FAKECO_CHAT = { provider: 'fakeco', model: 'fakeco-chat-1' }
export const FAKECO_IMAGE = { provider: 'fakeco', model: 'fakeco-image-pro' }
export const FAKECO_LITE = { provider: 'fakeco', model: 'fakeco-image-lite' }
export const FAKECO_VIDEO = { provider: 'fakeco', model: 'fakeco-video-1' }
export const GEMINI_VIDEO = { provider: 'google', model: 'gemini-omni-1.2-flash' }

/** Settings for a test: the spending group may be given in part (the rest are the defaults). */
export type HarnessSettings = Omit<Partial<AppSettings>, 'spending'> & {
  spending?: Partial<AppSettings['spending']>
}

export async function chatHarness(
  name: string,
  patch: HarnessSettings = {},
  extras: HarnessExtras = {}
): Promise<ChatHarness> {
  const dir = await makeTemp(name)
  const dataDir = join(dir, 'data')
  const lib = { value: join(dir, 'library') }
  const fake = await startFakeOpenAI()
  const fakeco = await startFakeco()
  const gemini = await startFakeGemini()
  const anthropic = extras.anthropic ? await startFakeAnthropic() : null
  const settings: AppSettings = {
    ...structuredClone(DEFAULT_SETTINGS),
    ...patch,
    spending: {
      ...DEFAULT_SETTINGS.spending,
      askAboveUsd: 100,
      // Fakeco (the test-only provider) has a credit, so its requests aren't
      // "billed to card" (which asks first); tests of that set their own.
      ...(patch.spending ?? {}),
      providers: {
        ...DEFAULT_SETTINGS.spending.providers,
        fakeco: {
          ...DEFAULT_PROVIDER_SPENDING,
          credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, monthlyUsd: 1_000_000 }
        },
        // Google too (a big credit), so its requests don't ask as "billed to card".
        google: {
          ...DEFAULT_PROVIDER_SPENDING,
          credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, monthlyUsd: 1_000_000 }
        },
        // And Anthropic (1.13.0).
        anthropic: {
          ...DEFAULT_PROVIDER_SPENDING,
          credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, monthlyUsd: 1_000_000 }
        },
        ...(patch.spending?.providers ?? {})
      }
    }
  }
  const key = { value: 'sk-fake-ok-chattestchattest01' }
  const grants = new DownloadGrants(true)
  const policy: NetPolicy = {
    bases: [
      checkApiBase(fake.base, true),
      checkApiBase(fakeco.base, true),
      checkApiBase(gemini.base, true)
    ],
    ...(anthropic ? { anthropic: checkApiBase(anthropic.base, true) } : {}),
    grants
  }
  const guarded = guardFetch(fetch, () => policy)
  const roots = (): string[] => [dataDir, lib.value]
  const gates = { openai: keyGate(), google: keyGate(), anthropic: keyGate() }
  const reads = keyGate()
  const answerCap = { value: Number.POSITIVE_INFINITY }
  const plain = createFetcher(guarded)
  const capped: Fetcher = (url, init, maxBytes) =>
    plain(url, init, Math.min(maxBytes, answerCap.value))
  const client = new OpenAIClient({
    base: checkApiBase(fake.base, true),
    fetcher: capped,
    streamFetcher: createStreamFetcher(guarded),
    getKey: async () => {
      await gates.openai.wait()
      return key.value
    }
  })
  const geminiKey = { value: FAKE_GEMINI_KEY }
  // Google's image answers are read as they arrive (1.10.0): the same cap
  // stops one of them (a JSON answer, not a stream of events) as it would an
  // answer read whole: too large, with its status.
  const geminiStreams = createStreamFetcher(guarded)
  const cappedStreams: StreamFetcher = async (url, init) => {
    const r = await geminiStreams(url, init)
    const cap = answerCap.value
    if (init.headers.Accept !== 'application/json' || !r.body || !Number.isFinite(cap)) return r
    let seen = 0
    const body = r.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, c) {
          seen += chunk.byteLength
          if (seen <= cap) return c.enqueue(chunk)
          const err = new BodyTooLargeError()
          err.status = r.status
          c.error(err)
        }
      })
    )
    return { ...r, body }
  }
  const geminiClient = new GeminiClient({
    base: checkApiBase(gemini.base, true),
    fetcher: capped,
    streamFetcher: cappedStreams,
    getKey: async () => {
      await gates.google.wait()
      return geminiKey.value
    },
    ...(extras.geminiStartTimer ? { startTimer: extras.geminiStartTimer(gemini) } : {})
  })
  const anthropicKey = { value: FAKE_ANTHROPIC_KEY }
  const anthropicClient =
    anthropic &&
    new AnthropicClient({
      base: checkApiBase(anthropic.base, true),
      fetcher: capped,
      streamFetcher: createStreamFetcher(guarded),
      getKey: async () => {
        await gates.anthropic.wait()
        return anthropicKey.value
      },
      ...(typeof extras.anthropic === 'object' ? extras.anthropic : {})
    })
  const h = {
    dir,
    dataDir,
    library: lib.value,
    fake,
    fakeco,
    gemini,
    geminiKey,
    anthropic,
    anthropicKey,
    settings,
    key,
    grants,
    policy,
    holdKey: (provider: 'openai' | 'google' | 'anthropic') => gates[provider].hold(),
    holdReads: () => reads.hold(),
    answerCap
  } as ChatHarness
  // The stores the app flushes when it quits (src/main/index.ts), besides the
  // database: a restart waits for their debounced saves, as the app does.
  let memories: { flush(): Promise<void> }[] = []
  const build = async (): Promise<void> => {
    const models = new ModelsService(join(dataDir, 'models-cache.json'), [dataDir], () => client)
    await models.load()
    await models.refresh()
    const efforts = new EffortMemory(join(dataDir, 'openai-efforts.json'), [dataDir])
    await efforts.load()
    const optionMemory = new EffortMemory(join(dataDir, 'openai-options.json'), [dataDir])
    await optionMemory.load()
    const openai = new OpenAIProvider({
      client: () => client,
      models,
      efforts,
      options: optionMemory,
      hasKey: () => true,
      added: () => settings.models.added,
      ...(extras.queuedNoteMs !== undefined ? { queuedNoteMs: extras.queuedNoteMs } : {})
    })
    const fc = new FakecoProvider({ base: fakeco.base, key: FAKECO_KEY, fetch: guarded })
    const geminiModels = new GeminiModels(
      join(dataDir, 'gemini-models-cache.json'),
      [dataDir],
      () => geminiClient
    )
    await geminiModels.load()
    await geminiModels.refresh()
    const google = new GeminiProvider({
      client: () => geminiClient,
      models: geminiModels,
      hasKey: () => !!geminiKey.value,
      added: () => settings.models.added,
      videoTiming: extras.videoTiming ?? { idleMs: 10_000 }
    })
    const claudeModels =
      anthropicClient &&
      new AnthropicModels(
        join(dataDir, 'anthropic-models-cache.json'),
        [dataDir],
        () => anthropicClient
      )
    await claudeModels?.load()
    await claudeModels?.refresh()
    const claude =
      anthropicClient &&
      claudeModels &&
      new AnthropicProvider({
        client: () => anthropicClient,
        models: claudeModels,
        hasKey: () => !!anthropicKey.value,
        added: () => settings.models.added
      })
    const registry = new ProviderRegistry([openai, fc, google, ...(claude ? [claude] : [])])
    registry.setNewModels(() => settings.models.added)
    registry.setHidden(() => settings.models.hidden)
    // Your own prices, as the app reads them (Settings → Billing & budget).
    registry.setPriceOverrides((id) => settings.spending.providers[id]?.priceOverrides)
    const db = new Database(dataDir, roots())
    await db.load()
    const images = new ImageStore({
      dataDir,
      libraryDir: () => lib.value,
      library: () => settings.library,
      db
    })
    // A held read waits (holdReads); otherwise it goes at once.
    const bytesOf = images.bytesOf.bind(images)
    images.bytesOf = async (...a) => {
      await reads.wait()
      return bytesOf(...a)
    }
    const uploads = new UploadStore({ dataDir, db })
    const jobs = new JobJournal(JobJournal.pathIn(dataDir), roots)
    await jobs.load()
    const spend = new SpendLedger(
      SpendLedger.pathIn(dataDir),
      roots,
      Date.now,
      () => settings.spending
    )
    await spend.load()
    memories = [
      models,
      geminiModels,
      efforts,
      optionMemory,
      ...(claudeModels ? [claudeModels] : [])
    ]
    const chat = new ChatService({
      dataDir,
      roots,
      db,
      registry,
      settings: () => settings,
      images,
      jobs,
      spend,
      grants,
      uploads,
      ...extras
    })
    Object.assign(h, {
      db,
      images,
      uploads,
      jobs,
      spend,
      chat,
      registry,
      efforts,
      openai,
      openaiModels: models
    })
  }
  await build()
  h.restart = async (o = {}) => {
    await h.chat.close()
    if (o.kill) {
      h.chat.killForTests()
      // A killed app writes nothing more. Its journal's resume position saved
      // every 2 s: a stream event that came while close() was flushing armed
      // it again, and it wrote a "running" record after the test had removed
      // its folder (a studio-test-*-ds-late-id-* folder holding only
      // jobs.ndjson). That save is dropped, and no later event arms another.
      const dead = h.jobs as unknown as {
        cursorTimer?: NodeJS.Timeout
        dirtyCursors: Set<string>
        cursor: (id: string, c: string) => void
        writing: Promise<void>
      }
      clearTimeout(dead.cursorTimer)
      dead.cursorTimer = undefined
      dead.dirtyCursors.clear()
      dead.cursor = () => undefined
      // A write it had already queued (one after another) ends before the
      // journal is opened again, so it can't land under the new one or
      // after the folder is removed.
      await dead.writing
    }
    h.images.stop()
    // A crash (kill) loses saves still waiting; a normal quit doesn't.
    if (!o.kill) await Promise.all(memories.map((m) => m.flush()))
    await h.db.flush()
    await o.before?.()
    // Another version of the app starts (an update, 1.10.2).
    if (o.version !== undefined) extras.appVersion = o.version
    await build()
  }
  h.setLibrary = (d) => {
    lib.value = d
    h.library = d
  }
  h.messages = async (sid) => (await h.chat.view(sid)).messages
  h.cardOf = async (sid, id, key = null) => {
    const m = (await h.messages(sid)).find((x) => x.id === id)
    if (!key) return m?.confirm?.card
    const item = m?.items?.find((i) => i.key === key)
    return item?.type === 'tool' ? item.confirm?.card : undefined
  }
  h.ok = async (sid, id, key = null, origin) =>
    h.chat.confirm(sid, id, key, true, origin, await h.cardOf(sid, id, key))
  h.okRetry = async (sid, id, origin) =>
    h.chat.confirmRetry(sid, id, true, origin, await h.cardOf(sid, id))
  h.idle = async (sid, timeout = 15_000) => {
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: idle()'s explicit limit (15 s, or the caller's), not the 1 s default
    await vi.waitFor(
      async () => {
        const v = await h.chat.view(sid)
        if (v.busy || (!v.queuePaused && v.messages.some((m) => m.status === 'queued')))
          throw new Error('busy')
      },
      { timeout, interval: 20 }
    )
    await h.chat.flush()
    return h.messages(sid)
  }
  h.draft = (text, p = {}) => ({
    text,
    mode: 'chat',
    chatModel: OPENAI_CHAT,
    imageModel: OPENAI_IMAGE,
    videoModel: null,
    image: {
      size: '1024x1024',
      quality: 'medium',
      count: 1,
      format: 'png',
      background: 'auto',
      partialImages: 1,
      extras: { moderation: 'auto' }
    },
    reasoningEffort: 'default',
    stream: true,
    ...p
  })
  h.close = async () => {
    // Every reply still under way when a test ends is stopped and waited for
    // until it has really finished (the service's own live replies, not the
    // window's activity: one waiting for your OK on a tool counts too), so
    // nothing writes after this folder is removed (a late write once left a
    // studio-test-* folder behind: CI run 45061006140). One that hasn't
    // finished 20 s after its stop fails the test (its folder is kept for a
    // look) instead of being left running.
    const rts = (h.chat as unknown as { rts: Map<string, { live?: unknown }> }).rts
    const live = (): string[] => [...rts].filter(([, rt]) => rt.live).map(([sid]) => sid)
    let stuck: string[] = []
    if (live().length) {
      // Each reply still running is stopped (again, if one starts meanwhile),
      // checked after every change the harness sees, not on a timer.
      const ended = until(
        'every reply to end after its stop',
        async () => {
          for (const sid of live()) await h.chat.stop(sid).catch(() => undefined)
          return live().length === 0
        },
        harnessChanged(h)
      )
      // The one deliberate limit: a reply still running 20 s after its stop is
      // reported (its folder kept for a look) rather than left running.
      let timer: NodeJS.Timeout | undefined
      // eslint-disable-next-line no-restricted-syntax -- the stuck-reply report's own 20 s limit (a failure report, not a wait)
      const limit = new Promise<'stuck'>((r) => (timer = setTimeout(() => r('stuck'), 20_000)))
      if ((await Promise.race([ended, limit])) === 'stuck') {
        stuck = live()
        // The wait is over: no more checks (or stops), and its signals let go.
        ended.stop()
      }
      clearTimeout(timer)
    }
    await h.chat.close().catch(() => undefined)
    h.images.stop()
    await h.db.flush().catch(() => undefined)
    await fake.close()
    await fakeco.close()
    await gemini.close()
    await anthropic?.close()
    if (stuck.length)
      throw new Error(
        `A reply was still running 20 s after it was stopped (chats ${stuck.join(', ')}); its folder ${dir} was kept`
      )
    await removeTemp(dir)
  }
  return h
}
