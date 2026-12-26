// An in-memory window.studio for the browser tests: the real settings
// validation and model catalog (the OpenAI provider's, in the common terms the
// window sees; plus the fake second provider with `fakeProviders`), sample
// projects and chats, a small chat simulator (streaming replies, the queue,
// Stop, interrupted replies and Retry), a Trash, and a call log the tests
// read. No Electron, no disk, no network.

import type { PrintItem } from '../../src/shared/api'
import { billingFixture } from './stub-billing'
import { batchApi, newBatchStub, type BatchStubState } from './stub-batch'
import { filesApi, newFilesStub, type FilesStubState } from './stub-files'
import type { AttachResult, ModelsState, PendingCheck, StudioApi } from '../../src/shared/api'
import type { Endpoint } from '../../src/shared/endpoints'
import type { FileCardContent } from '../../src/shared/file-tools'
import type { ChatChange, Draft, InputPlan, Message, SessionActivity } from '../../src/shared/chat'
import type {
  Asset,
  PresetReference,
  Project,
  RecipePreset,
  Session,
  StylePreset,
  TrashItem
} from '../../src/shared/entities'
import type { ImageFacts } from '../../src/shared/edits'
import { pushRecent } from '../../src/shared/picker'
import {
  refKey,
  type Catalog,
  type ModelInfo,
  type ModelRef
} from '../../src/shared/providers/types'
import { buildCatalog } from '../../src/main/providers/openai/catalog'
import { catalogInfo } from '../../src/main/providers/openai/model-info'
import { applySettingsPatch } from '../../src/shared/settings-schema'
import { restoreSize } from '../../src/shared/print'
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type ConnectionResult,
  type KeyStatus
} from '../../src/shared/types'
import { FAKE_MODELS } from '../../tools/fake-openai/models'
import type { StubOptions } from './types'
import type { FfmpegStatus } from '../../src/shared/ffmpeg'
import { OUTPUTS, type ConvertJob, type OutputFormat } from '../../src/shared/recipe'
import { FFMPEG_PIN } from '../../src/shared/ffmpeg-pin'
import { sampleGallery, stubGalleryApi, type GalleryStubState } from './stub-gallery'
import { lineageTree } from '../../src/main/edits/lineage'
import { stubPhoneApi } from './stub-phone'
import { BUILTIN_SKILL_FILES } from '../../src/main/skills/builtin'
import {
  copyName,
  inputProblem,
  parseSkill,
  skillTitle,
  type SkillInfo
} from '../../src/shared/skills'

/** The fake second provider's models (as tools/fake-provider-b/provider.ts describes them). */
const FAKECO: ModelInfo[] = [
  {
    ref: { provider: 'fakeco', model: 'fakeco-chat-1' },
    label: 'Fakeco Chat 1',
    blurb: 'Test chat model',
    known: true,
    chat: { streaming: true, functionTools: true, imageInput: true }
  },
  {
    ref: { provider: 'fakeco', model: 'fakeco-image-pro' },
    label: 'Fakeco Image Pro',
    blurb: 'Test image model: edits',
    known: true,
    thirdParty: { vendor: 'Fake Labs (test only)' },
    image: {
      generate: true,
      edit: true,
      mask: false,
      maxInputImages: 4,
      maxPartialImages: 0,
      style: 'job',
      qualities: [],
      sizes: { presets: ['1:1', '16:9', '9:16'] },
      formats: ['png'],
      backgrounds: ['auto'],
      maxCount: 4,
      extras: [
        {
          id: 'style',
          kind: 'choice',
          label: 'Style',
          choices: [
            { value: 'vivid', label: 'Vivid' },
            { value: 'natural', label: 'Natural' }
          ],
          default: 'vivid'
        }
      ]
    },
    priceHint: '2 credits / megapixel'
  },
  {
    ref: { provider: 'fakeco', model: 'fakeco-video-1' },
    label: 'Fakeco Video 1',
    blurb: 'Test video model',
    known: true,
    video: {
      durations: [4, 8],
      resolutions: ['720p'],
      aspectRatios: ['16:9'],
      audio: false,
      imageToVideo: true,
      extras: []
    }
  }
]

function stubCatalog(hasKey: boolean, fake: boolean, custom = false): Catalog {
  const fetchedAt = Date.now()
  const openai = catalogInfo(
    buildCatalog(FAKE_MODELS, new Date(), fetchedAt),
    () => '$2 in · $10 out / 1M tokens'
  )
  return {
    providers: [
      { id: 'openai', label: 'OpenAI', kind: 'builtin', hasKey, ...(hasKey ? { fetchedAt } : {}) },
      // Google Gemini is always registered (Phase 9a); no key in the stub, so no models.
      { id: 'google', label: 'Google Gemini', kind: 'builtin', hasKey: false },
      // Anthropic too (1.13.0).
      { id: 'anthropic', label: 'Anthropic', kind: 'builtin', hasKey: false },
      ...(fake
        ? [
            {
              id: 'fakeco',
              label: 'Fakeco',
              kind: 'aggregator' as const,
              hasKey: true,
              testOnly: true,
              fetchedAt
            }
          ]
        : []),
      ...(custom
        ? [{ id: 'custom-1', label: 'My server', kind: 'custom' as const, hasKey: true, fetchedAt }]
        : [])
    ],
    models: [...openai, ...(fake ? FAKECO : [])]
  }
}

/** What View code shows here (1.14.0). */
const SVG_CODE =
  '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__ran = 1</script><img src=x onerror="window.__ran = 1"/></svg>'

export type { StubOptions }

export interface StubState {
  calls: { name: string; args: unknown[] }[]
  /** The Batch page's jobs, rows and chunks (Phase 15; stub-batch.ts). */
  batch: BatchStubState
  /** Approved folders and their files (Phase 12a; stub-files.ts). */
  files: FilesStubState
  /** File cards' content by card id (Phase 12b), as the main process holds it. */
  filePreviews?: Record<string, FileCardContent>
  /** The chats' messages (by session). */
  chats: Record<string, Message[]>
  settings: AppSettings
  keys: KeyStatus
  trash: TrashItem[]
  failSettings: boolean
  /** What the next "Attach images" dialog picks (file names; see stubAttach). */
  nextAttach: string[]
  /** While set, estimateImageAction waits here until the test lets it through. */
  estimateHold: (() => void)[] | null
  /** The model the tests' generated images (gen-N) say they were made with (none by default). */
  genImageRef: ModelRef | null
  /** Tests: take a note off a reply, as the app does when it no longer applies (1.7.2). */
  takeOffNotice?: (sid: string, id: string, text: string) => void
  /** Tests: save a message as the app does (a card shown again, 1.10.2), and tell the window. */
  putMessage?: (sid: string, m: Message) => void
  /** Picks wait (unanswered) until the test releases them. */
  attachHold: (() => void)[] | null
  /**
   * With startRefreshing: the models refresh at start stays under way until
   * the test ends it here (no timer, so a check that it's under way can't race it).
   */
  endModelsRefresh: () => void
  /** With customProvider: you removed "My server" (its key goes; the models list says so). */
  removeCustomProvider: () => void
  /**
   * With layersReply: what the app does once the reply has every image: each
   * image's cost is written, then the reply is done (1.8.3).
   */
  finishLayers?: () => void
  /** The gallery's images, collections and file states (see stub-gallery.ts). */
  gallery: GalleryStubState
  /** Saved conversions (Phase 7b). */
  convertPresets: RecipePreset[]
  /** While set, a conversion preview waits here until the test lets it through. */
  previewHold: (() => void)[] | null
  /** Your custom endpoints (Phase 10a). */
  endpoints: Endpoint[]
  /**
   * While set, saving an endpoint waits here until the test lets it through
   * (called with true: that save fails, as a write that failed would).
   */
  endpointHold: ((fail?: boolean) => void)[] | null
  /** The same for saving settings (1.9.0, round 3: overlapping saves). */
  settingsHold: ((fail?: boolean) => void)[] | null
  /** Settings → Skills (Phase 14a): the built-in skills (from the build) and yours. */
  skills: SkillInfo[]
  /** Texts "What was sent" points to, by SHA. */
  texts: Record<string, string>
  /** The last draft the composer asked an estimate for (what it would send). */
  lastEstimate?: Draft
  /** Images a test has "moved to the Trash": getAsset finds nothing (Phase 14b). */
  goneAssets?: string[]
  /** The 'unchecked' drawing has been checked (its still picture was asked for; 1.14.0). */
  drawChecked?: boolean
  /** While set, send waits here (after it's logged) until the test lets it through. */
  sendHold?: (() => void)[] | null
  /** While set, getAsset waits here until the test lets it through. */
  assetHold?: (() => void)[] | null
  /** While set, sendDefaults waits here (after it's logged) until the test lets it through. */
  defaultsHold?: (() => void)[] | null
  /** The style presets (Phase 14c: a test can give one a template). */
  presets: StylePreset[]
  /** Save for print (Phase 14c): what printPlan answers per image, the names taken in the picked folder. */
  printItems?: Record<string, PrintItem>
  printTaken?: string[]
  /** While set, printSave waits here (after it's logged) until the test lets it through. */
  printHold?: (() => void)[] | null
  /** Show in folder fails with this message. */
  printShowFails?: string
  /** While set, printPlan waits here (after it's logged) until the test lets it through. */
  planHold?: (() => void)[] | null
  /** While set, phoneStatus waits here until the test lets it through (Settings → Phone "Checking…"). */
  phoneStatusHold?: (() => void)[] | null
  /** raceRefresh: the first models() answer, held until the test lets it go (after the refresh's event). */
  firstModelsHeld?: (() => void) | null
}

/** The real built-in skills, as the stub lists them (Phase 14a). */
function builtinSkills(): SkillInfo[] {
  return [...BUILTIN_SKILL_FILES].flatMap(([name, text]) => {
    const r = parseSkill(text, name)
    if (!r.ok) return []
    return [
      {
        name,
        description: r.skill.description,
        ...(r.skill.version ? { version: r.skill.version } : {}),
        title: skillTitle(name, r.skill.body),
        body: r.skill.body,
        builtin: true,
        enabled: true,
        sha256: `sha-${name}`
      }
    ]
  })
}

/** A 1 × 1 PNG: what a preview shows in the stub. */
const ONE_PX_PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  ),
  (c) => c.charCodeAt(0)
)

const NOW = Date.now()
const H = 3_600_000

const presets: StylePreset[] = [
  {
    id: 'pr-photo',
    name: 'Product photo',
    projectId: null,
    text: 'studio lighting, white background, sharp focus',
    position: 'after',
    options: {
      image: {
        size: '1024x1024',
        quality: 'high',
        count: 1,
        format: 'png',
        background: 'auto',
        partialImages: 2,
        extras: {}
      }
    },
    order: 0,
    createdAt: NOW - 50 * H,
    updatedAt: NOW - 50 * H
  },
  {
    id: 'pr-brand',
    name: 'Brand style',
    projectId: 'p-brand',
    text: 'flat illustration, deep green and cream',
    position: 'after',
    order: 1,
    createdAt: NOW - 50 * H,
    updatedAt: NOW - 50 * H
  }
]

const projects: Project[] = [
  {
    id: 'p-brand',
    name: 'Brand kit',
    color: 'violet',
    order: 0,
    createdAt: NOW - 90 * H,
    updatedAt: NOW - H,
    pinned: true
  },
  {
    id: 'p-book',
    name: 'Picture book',
    color: 'amber',
    order: 1,
    createdAt: NOW - 90 * H,
    updatedAt: NOW - 2 * H
  }
]

const sessions: Session[] = [
  {
    id: 's-1',
    title: 'Mascot: friendly fox',
    projectId: 'p-brand',
    createdAt: NOW - 50 * H,
    updatedAt: NOW - 2 * H,
    messageCount: 6,
    costUsd: 0.21
  },
  {
    id: 's-2',
    title: 'Chapter 1: the lantern',
    projectId: 'p-book',
    createdAt: NOW - 50 * H,
    updatedAt: NOW - 3 * H,
    messageCount: 4
  },
  {
    id: 's-3',
    title: 'Cozy reading nook',
    projectId: null,
    createdAt: NOW - 20 * H,
    updatedAt: NOW - H / 2,
    messageCount: 8
  },
  {
    id: 's-4',
    title: 'Isometric city block',
    projectId: null,
    createdAt: NOW - 20 * H,
    updatedAt: NOW - 5 * H,
    messageCount: 3,
    pinned: true
  },
  {
    id: 's-5',
    title: 'Pixel art swords',
    projectId: null,
    createdAt: NOW - 400 * H,
    updatedAt: NOW - 300 * H,
    messageCount: 2,
    archived: true
  }
]

const PIN = FFMPEG_PIN
const PINNED: FfmpegStatus['pinned'] = {
  version: PIN.version,
  bytes: PIN.bytes,
  sha256: PIN.sha256,
  host: 'github.com',
  redirectHost: PIN.redirectHosts[0],
  license: PIN.license,
  sourceUrl: PIN.sourceUrl,
  buildUrl: PIN.buildUrl,
  licenseUrl: PIN.licenseUrl
}
function ffmpegReady(source: 'download' | 'own'): FfmpegStatus {
  return {
    state: 'ready',
    source,
    path: 'C:\\Users\\alex\\AppData\\Roaming\\ImageStudio\\tools\\ffmpeg\\n9.0.2-39-g7adfbe40dc\\bin\\ffmpeg.exe',
    version: PIN.version,
    license: 'LGPL-3.0',
    encoders: { gif: true, webp: true, h264: true, vp9: true, av1: true },
    checkedAt: Date.now(),
    pinned: PINNED
  }
}

export function installStubApi(opts: StubOptions = {}): StubState {
  // An older preset (a 14b build before templates moved to 14c): img-3 as its
  // template, with a saved mask.
  if (opts.presetFrame && !presets.some((x) => x.id === 'pr-frame'))
    presets.push({
      id: 'pr-frame',
      name: 'Frame',
      projectId: null,
      text: '',
      position: 'after',
      references: [{ assetId: 'img-3', role: 'edit', maskId: 'mask-frame' } as PresetReference],
      order: presets.length,
      createdAt: NOW - 50 * H,
      updatedAt: NOW - 50 * H
    })
  // A preset with an image and a skill (Phase 14b review).
  if (opts.presetKit && !presets.some((x) => x.id === 'pr-kit'))
    presets.push({
      id: 'pr-kit',
      name: 'Kit',
      projectId: null,
      text: '',
      position: 'after',
      options: { skills: ['exact-text'] },
      references: [{ assetId: 'img-3', purpose: 'style' }],
      order: presets.length,
      createdAt: NOW - 50 * H,
      updatedAt: NOW - 50 * H
    })
  const convertListeners = new Set<(j: ConvertJob) => void>()
  // Conversions of the tests' animation (anim-1): its MP4 (anim-9), and any
  // a test makes with Convert… (anim-10, anim-11…).
  const conversions = new Map<string, { format: OutputFormat; createdAt: number }>([
    ['anim-9', { format: 'mp4', createdAt: Date.now() - 1000 }]
  ])
  const ffmpeg = {
    status:
      opts.ffmpeg === 'ready'
        ? ffmpegReady('download')
        : ({ state: 'none', pinned: PINNED } as FfmpegStatus),
    listeners: new Set<() => void>(),
    emit(): void {
      for (const l of this.listeners) l()
    }
  }
  // Billing → Still being checked: one old enough to resolve, one too recent.
  const pendingChecks: PendingCheck[] = [
    {
      jobId: 'job-old',
      sessionId: sessions[0]?.id ?? 's-1',
      sessionTitle: 'Kite at dawn',
      provider: 'openai',
      model: 'gpt-6.2-sol',
      at: NOW - 9 * 24 * H,
      heldUsd: 0.42,
      why: 'cancel',
      canResolve: true
    },
    {
      jobId: 'job-new',
      sessionId: sessions[0]?.id ?? 's-1',
      sessionTitle: 'Kite at dawn',
      provider: 'openai',
      model: 'gpt-6.2-sol',
      at: NOW - 2 * 24 * H,
      heldUsd: 0.1,
      why: 'images',
      canResolve: false
    }
  ]
  if (opts.presetTemplate) {
    const p = presets.find((x) => x.id === 'pr-photo')
    if (p) p.template = { assetId: 'img-1', maskId: 'mask-1' }
  }
  const state: StubState = {
    presets,
    convertPresets: [],
    previewHold: null,
    endpoints: [],
    endpointHold: null,
    skills: builtinSkills(),
    texts: {
      'sha-helper-instructions': 'You write one image prompt for the user.',
      'sha-tc': 'Skill: transparent-cutouts'
    },
    calls: [],
    nextAttach: [],
    estimateHold: null,
    genImageRef: null,
    attachHold: null,
    endModelsRefresh: () => undefined,
    removeCustomProvider: () => undefined,
    gallery: {
      ...sampleGallery(sessions, NOW, opts.galleryImages ?? 0),
      ...(opts.renameBusy ? { renameBusy: true } : {}),
      ...(opts.renameEffect ? { renameEffect: opts.renameEffect } : {}),
      ...(opts.renameEffectError ? { renameEffectError: opts.renameEffectError } : {}),
      ...(opts.renameHold ? { renameHold: [] } : {})
    },
    settings: {
      ...structuredClone(DEFAULT_SETTINGS),
      onboarded: opts.onboarded ?? !opts.noKey,
      ...(opts.batchJob ? { batch: { folder: 'C:\\Users\\alex\\Documents\\Recipe batches' } } : {})
    },
    batch: newBatchStub(!!opts.batchJob),
    files: newFilesStub(!!opts.fileFolders),
    keys: {
      encryptionAvailable: true,
      api: opts.noKey ? null : { kind: 'api', masked: '••••test', addedAt: NOW - H },
      admin: null,
      unreadable: [],
      providers: opts.noKey
        ? {}
        : {
            openai: {
              keys: [{ id: 'k1', name: 'Key 1', masked: '••••test', addedAt: NOW - H }],
              active: 'k1'
            }
          }
    },
    trash: [
      {
        id: 't-1',
        entries: [
          {
            kind: 'image',
            record: {
              id: 'a-9',
              path: 'C:\\lib\\.trash\\t-1\\harbor.png',
              name: 'Moonlit harbor',
              format: 'png',
              createdAt: NOW - 9 * H
            }
          }
        ],
        files: [
          { from: 'C:\\lib\\harbor.png', to: 'C:\\lib\\.trash\\t-1\\harbor.png', bytes: 4096 }
        ],
        label: 'Image “Moonlit harbor”',
        trashedAt: NOW - 3 * H
      },
      {
        id: 't-2',
        entries: [
          {
            kind: 'session',
            record: {
              id: 's-9',
              title: 'Old logo ideas',
              projectId: null,
              createdAt: 0,
              updatedAt: 0,
              messageCount: 1
            }
          }
        ],
        files: [],
        label: 'Chat “Old logo ideas”',
        trashedAt: NOW - 30 * H
      }
    ],
    failSettings: false,
    settingsHold: null,
    chats: {
      's-3': [
        {
          id: 'm-u1',
          // An "Animate SVG" message (branching from it keeps that).
          animate: { sourceId: null },
          sessionId: 's-3',
          role: 'user',
          createdAt: NOW - H,
          updatedAt: NOW - H,
          status: 'done',
          text: 'A cozy reading nook by a rainy window'
        },
        {
          id: 'm-a1',
          sessionId: 's-3',
          role: 'assistant',
          createdAt: NOW - H + 1,
          updatedAt: NOW - H + 1,
          status: 'interrupted',
          charged: 'maybe',
          text: 'Here’s a warm, quiet nook with',
          replyTo: 'm-u1',
          items: []
        },
        ...(opts.codeDrawing
          ? [
              {
                id: 'm-a9',
                sessionId: 's-3',
                role: 'assistant' as const,
                createdAt: NOW - H + 2,
                updatedAt: NOW - H + 2,
                status: 'done' as const,
                text: 'A sunny beach.',
                replyTo: 'm-u1',
                items: [
                  {
                    type: 'image' as const,
                    key: 'draw#0',
                    at: 0,
                    status: 'done' as const,
                    assetId: 'draw-1',
                    model: { provider: 'anthropic', model: 'claude-haiku-5-5' },
                    prompt: 'Draw a sunny beach'
                  }
                ]
              }
            ]
          : []),
        ...(opts.clipCard
          ? [
              {
                id: 'm-a2',
                sessionId: 's-3',
                role: 'assistant' as const,
                createdAt: NOW - H + 2,
                updatedAt: NOW - H + 2,
                status: 'done' as const,
                text: 'Your video is on its way.',
                replyTo: 'm-u1',
                items: [
                  {
                    type: 'tool' as const,
                    key: 'fc9',
                    at: 0,
                    name: 'create_video',
                    label: 'Create video',
                    icon: 'clapperboard' as const,
                    status: 'running' as const,
                    detached: true,
                    startedAt: Date.now() - 65_000,
                    model: { provider: 'google', model: 'gemini-omni-1.2-flash' },
                    prompt: 'A paper boat on a pond'
                  }
                ]
              }
            ]
          : []),
        ...(opts.oneImageReply
          ? [
              {
                id: 'm-a3',
                sessionId: 's-3',
                role: 'assistant' as const,
                createdAt: NOW - H + 3,
                updatedAt: NOW - H + 3,
                status: 'done' as const,
                text: 'Here it is.',
                replyTo: 'm-u1',
                items: [
                  {
                    type: 'image' as const,
                    key: 'call_1#0',
                    at: 0,
                    status: 'done' as const,
                    assetId: 'img-2'
                  }
                ]
              }
            ]
          : []),
        ...(opts.replyText !== undefined
          ? [
              {
                id: 'm-a4',
                sessionId: 's-3',
                role: 'assistant' as const,
                createdAt: NOW - H + 4,
                updatedAt: NOW - H + 4,
                status: 'done' as const,
                text: opts.replyText,
                replyTo: 'm-u1',
                items: []
              }
            ]
          : [])
      ]
    }
  }
  let connection: ConnectionResult | null = opts.noKey
    ? null
    : { ok: true, at: NOW - 60_000, modelCount: FAKE_MODELS.length }
  let catalog: Catalog | null = opts.noKey
    ? null
    : stubCatalog(true, !!opts.fakeProviders, !!opts.customProvider)
  let pending: { token: string; ids: string[] } | null = null
  let refreshing = !!opts.startRefreshing || !!opts.raceRefresh
  // Models you hid (1.9.0) are marked, as the main process's registry does.
  const marked = (c: Catalog | null): Catalog | null => {
    const hidden = new Set(state.settings.models?.hidden ?? [])
    return c && hidden.size
      ? {
          ...c,
          models: c.models.map((m) =>
            hidden.has(`${m.ref.provider}:${m.ref.model}`) ? { ...m, hidden: true } : m
          )
        }
      : c
  }
  const models = (): ModelsState => ({ catalog: marked(catalog), refreshing })
  const modelListeners = new Set<
    (s: { models: ModelsState; connection: ConnectionResult | null }) => void
  >()
  const endRefresh = (): void => {
    if (!refreshing) return
    refreshing = false
    for (const l of modelListeners) l({ models: models(), connection })
  }
  // Both wait for the test to end the refresh (stub.endModelsRefresh); the
  // race test's first answer is also held until the test lets it go.
  state.endModelsRefresh = endRefresh
  state.removeCustomProvider = () => {
    if (!catalog) return
    catalog = {
      ...catalog,
      providers: catalog.providers.map((p) =>
        p.id === 'custom-1' ? { ...p, hasKey: false, removed: { labels: {} } } : p
      )
    }
    for (const l of modelListeners) l({ models: models(), connection })
  }
  let firstModelsCall = true
  const log = (name: string, ...args: unknown[]): void => {
    state.calls.push({ name, args })
  }

  // ─── The chat simulator ──────────────────────────────────────────────
  const chatListeners = new Set<(c: ChatChange) => void>()
  const sessionListeners = new Set<() => void>()
  const busy = new Map<string, { assistantId: string; timer: number | undefined }>()
  const paused = new Set<string>()
  const activity: Record<string, SessionActivity> = {}
  let n = 0
  const msgs = (sid: string): Message[] => (state.chats[sid] ??= [])
  if (opts.queuedReply) {
    msgs('s-3').push({
      id: 'm-a5',
      sessionId: 's-3',
      role: 'assistant',
      createdAt: NOW - H + 5,
      updatedAt: NOW - H + 5,
      status: 'streaming',
      text: '',
      replyTo: 'm-u1',
      items: [],
      notices: [opts.queuedReply]
    })
    busy.set('s-3', { assistantId: 'm-a5', timer: undefined })
  }
  const emit = (sid: string, changed: Message[], removed?: string[]): void => {
    const c: ChatChange = {
      sessionId: sid,
      messages: changed,
      ...(removed ? { removed } : {}),
      queuePaused: paused.has(sid),
      busy: busy.has(sid)
    }
    for (const l of chatListeners) l(c)
  }
  const put = (sid: string, m: Message): Message => {
    const list = msgs(sid)
    const i = list.findIndex((x) => x.id === m.id)
    if (i >= 0) list[i] = m
    else list.push(m)
    emit(sid, [m])
    return m
  }
  state.putMessage = (sid, m) => void put(sid, m)
  state.takeOffNotice = (sid, id, text) => {
    const cur = msgs(sid).find((m) => m.id === id)
    if (cur) put(sid, { ...cur, notices: (cur.notices ?? []).filter((n) => n !== text) })
  }
  const setActivity = (sid: string, a: SessionActivity | null): void => {
    if (a) activity[sid] = a
    else delete activity[sid]
    for (const l of sessionListeners) l()
  }
  const reply = (sid: string, user: Message): void => {
    const a: Message = {
      id: `m-a${++n}`,
      sessionId: sid,
      role: 'assistant',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: 'streaming',
      text: '',
      replyTo: user.id,
      ...(user.helper
        ? {
            helper: true as const,
            // What the helper's request sent (Phase 14b): its instructions and skills.
            sent: {
              instructions: 'sha-helper-instructions',
              skills: [{ name: 'transparent-cutouts', how: 'auto' as const, sha256: 'sha-tc' }]
            }
          }
        : {}),
      items: []
    }
    put(sid, { ...user, status: 'done', queueOrder: undefined, createdAt: Date.now() - 1 })
    put(sid, a)
    const words =
      (user.helper
        ? 'A small green frog sticker, flat colours, thick outline.\nSettings: Background → Transparent, Format → PNG'
        : opts.slowReplies
          ? 'Here is a long reply that streams slowly so the queue can be tested. '
          : 'Here you go. '
      ).match(/\S+\s*/g) ?? []
    let i = 0
    const job = { assistantId: a.id, timer: undefined as number | undefined }
    busy.set(sid, job)
    setActivity(sid, 'busy')
    const tick = (): void => {
      const cur = msgs(sid).find((m) => m.id === a.id)!
      if (i < words.length) {
        put(sid, { ...cur, text: cur.text + words[i++] })
        job.timer = window.setTimeout(tick, opts.slowReplies ? 150 : 20)
        return
      }
      put(sid, { ...cur, status: 'done', cost: { lines: [], usd: 0.0123, unknown: false } })
      busy.delete(sid)
      setActivity(sid, 'finished')
      emit(sid, [])
      pump(sid)
    }
    job.timer = window.setTimeout(tick, 20)
  }
  const queued = (sid: string): Message[] =>
    msgs(sid)
      .filter((m) => m.status === 'queued' || m.status === 'waiting')
      .sort((a, b) => (a.queueOrder ?? 0) - (b.queueOrder ?? 0))
  const pump = (sid: string): void => {
    if (busy.has(sid) || paused.has(sid)) return
    const next = queued(sid)[0]
    if (next) reply(sid, next)
  }
  const stopNow = (sid: string): void => {
    const b = busy.get(sid)
    if (!b) return
    window.clearTimeout(b.timer)
    busy.delete(sid)
    const cur = msgs(sid).find((m) => m.id === b.assistantId)
    // As the app: a reply stopped after it was sent may have been charged.
    if (cur) put(sid, { ...cur, status: 'stopped', charged: 'maybe' })
    setActivity(sid, null)
  }
  const defaults = () => ({
    mode: state.settings.generation.mode,
    chatModel: state.settings.chat.model,
    imageModel: state.settings.generation.imageModel,
    videoModel: state.settings.generation.videoModel,
    image: {
      size: state.settings.generation.size,
      quality: state.settings.generation.quality,
      count: state.settings.generation.count,
      format: state.settings.generation.format,
      background: state.settings.generation.background,
      partialImages: state.settings.generation.partialImages,
      extras: state.settings.generation.extras
    },
    reasoningEffort: state.settings.chat.reasoningEffort,
    stream: state.settings.generation.stream
  })

  // ─── Attachments (Phase 3) ─────────────────────────────────────────
  const stubAssets = new Map<string, Asset>()

  // A reply still saving its images (1.8.3: a Google reply with several):
  // both are saved, but their costs are written only once it has every one.
  if (opts.layersReply) {
    const layer = (i: number): Asset => ({
      id: `layer-${i}`,
      path: `C:\\Users\\alex\\Pictures\\Image Studio\\Split into layers_${i}.png`,
      name: 'Split into layers',
      width: 1024,
      height: 1024,
      bytes: 900_000 + i,
      format: 'png',
      mime: 'image/png',
      prompt: 'Split this image into separate layers as PNGs',
      imageModel: 'gemini-nano-banana-3',
      imageRef: { provider: 'google', model: 'gemini-nano-banana-3' },
      options: { size: '1:1', count: 1, format: 'png', background: 'auto' },
      sessionId: 's-3',
      messageId: 'm-a6',
      createdAt: NOW - H + 6,
      source: 'generated',
      sent: {
        mode: 'direct',
        promptFrom: 'direct',
        estimate: { lines: [], usd: 0.043, unknown: false, estimated: true }
      }
    })
    for (const i of [1, 2]) stubAssets.set(`layer-${i}`, layer(i))
    msgs('s-3').push({
      id: 'm-a6',
      sessionId: 's-3',
      role: 'assistant',
      createdAt: NOW - H + 6,
      updatedAt: NOW - H + 6,
      status: 'streaming',
      text: '',
      replyTo: 'm-u1',
      items: [1, 2].map((i) => ({
        type: 'image' as const,
        key: `layers#${i}`,
        at: 0,
        status: 'done' as const,
        assetId: `layer-${i}`
      }))
    })
    busy.set('s-3', { assistantId: 'm-a6', timer: undefined })
    state.finishLayers = () => {
      for (const i of [1, 2]) {
        const a = stubAssets.get(`layer-${i}`)!
        const share = { lines: [], usd: 0.037186875, unknown: false }
        stubAssets.set(a.id, { ...a, cost: share, costUsd: share.usd })
      }
      busy.delete('s-3')
      const cur = msgs('s-3').find((m) => m.id === 'm-a6')!
      put('s-3', { ...cur, status: 'done', updatedAt: Date.now() })
    }
  }
  /** A file name → an attach result: "heic" refused; "gps" has location; "big" needs a smaller copy; "gif" a PNG copy. */
  /** A text file or PDF attached to discuss (Phase 11). */
  const stubDoc = (name: string): AttachResult => {
    const id = `doc${++n}`
    const pdf = /\.pdf$/i.test(name)
    const doc = {
      kind: pdf ? ('pdf' as const) : ('text' as const),
      mime: pdf ? 'application/pdf' : 'text/plain',
      bytes: 2048,
      ...(pdf ? {} : { chars: 2000 })
    }
    const asset: Asset = {
      id,
      path: `C:\\Users\\alex\\AppData\\Roaming\\ImageStudio\\uploads\\${id}.${pdf ? 'pdf' : 'txt'}`,
      name: name.replace(/\.[a-z]+$/i, ''),
      originalName: name,
      format: pdf ? 'pdf' : 'txt',
      media: 'document',
      doc,
      createdAt: Date.now(),
      source: 'upload'
    }
    stubAssets.set(id, asset)
    return { ok: true, asset, doc }
  }
  const stubAttach = (name: string): AttachResult => {
    if (/heic/i.test(name))
      return {
        ok: false,
        name,
        error: 'HEIC/HEIF photos can’t be used yet. Save it as JPEG or PNG first.'
      }
    const id = `up${++n}`
    const facts: ImageFacts = {
      mime: /gif/i.test(name) ? 'image/gif' : 'image/png',
      // "huge": an 8K image (1.10.0: over 40 MP).
      width: /huge/i.test(name) ? 8192 : /big/i.test(name) ? 6000 : 1024,
      height: /huge/i.test(name) ? 8192 : /big/i.test(name) ? 4000 : 768,
      bytes: /big/i.test(name) ? 30_000_000 : 400_000,
      metadata: /gps/i.test(name)
        ? [
            { kind: 'EXIF', label: 'Camera: PhoneCo' },
            { kind: 'EXIF', label: 'Location (GPS)', location: true }
          ]
        : [],
      location: /gps/i.test(name)
    }
    const asset: Asset = {
      id,
      path: `C:\\Users\\alex\\AppData\\Roaming\\ImageStudio\\uploads\\${id}.png`,
      name: name.replace(/\.[a-z]+$/i, ''),
      originalName: name,
      format: 'png',
      createdAt: Date.now(),
      source: 'upload',
      // As the app records an upload: its size on the record too.
      width: facts.width,
      height: facts.height,
      facts
    }
    stubAssets.set(id, asset)
    let noLocation: Asset | undefined
    if (facts.location && state.settings.edits.removeLocation) {
      noLocation = {
        ...asset,
        id: `${id}-noloc`,
        facts: { ...facts, location: false, metadata: [facts.metadata[0]] },
        derivedFrom: { assetId: id, changes: ['no-location'] }
      }
      stubAssets.set(noLocation.id, noLocation)
    }
    return { ok: true, asset, facts, ...(noLocation ? { noLocation } : {}) }
  }
  /** The tray's plan, like the main process makes it (a few rules, enough for the tests). */
  const stubInputs = (draft: Draft): { inputs?: InputPlan[]; inputProblem?: string } => {
    const list = draft.attachments ?? []
    if (!list.length) return {}
    const inputs: InputPlan[] = list.map((a) => {
      const send = stubAssets.get(a.sendAssetId ?? a.assetId)
      const f = send?.facts
      const copied =
        !!send?.derivedFrom && send.derivedFrom.changes.some((c) => c !== 'no-location')
      const needs: InputPlan['needs'] = []
      if (!copied && f?.mime === 'image/gif')
        needs.push({ change: 'png', why: 'GIF goes as a PNG copy.' })
      if (!copied && (f?.bytes ?? 0) > 15_000_000)
        needs.push({ change: 'smaller', why: 'It’s over 15 MB.', width: 3000, height: 2000 })
      return {
        assetId: a.assetId,
        role: a.role,
        send: {
          assetId: send?.id ?? a.assetId,
          mime: f?.mime ?? 'image/png',
          width: f?.width ?? 0,
          height: f?.height ?? 0,
          bytes: f?.bytes ?? 0
        },
        needs,
        ...(stubAssets.get(a.assetId)?.facts?.location
          ? { location: f?.location ? ('kept' as const) : ('removed' as const) }
          : {}),
        metadata: f?.metadata ?? []
      }
    })
    const max = draft.mode === 'direct' ? 16 : 16
    return {
      inputs,
      ...(list.length > max ? { inputProblem: `This model takes at most ${max} images.` } : {}),
      ...(inputs.some((i) => i.needs.length)
        ? { inputProblem: 'An attached image needs a copy first (send again to OK it).' }
        : {})
    }
  }

  /** A provider's keys with `active` in use; OpenAI's in-use key mirrored to `api`. */
  const withActive = (provider: string, p: KeyStatus['providers'][string]): KeyStatus => {
    const providers = { ...state.keys.providers, [provider]: p }
    const o = providers.openai
    const inUse = o?.keys.find((k) => k.id === o.active)
    return {
      ...state.keys,
      providers,
      api: inUse ? { kind: 'api', masked: inUse.masked, addedAt: inUse.addedAt } : null
    }
  }
  const addStubKey = (provider: string, name: string, key: string): KeyStatus => {
    const p = state.keys.providers[provider] ?? { keys: [], active: null }
    const id = `k${p.keys.length + 1}-${Date.now()}`
    const masked = key.length < 12 ? '••••' : `••••${key.slice(-4)}`
    state.keys = withActive(provider, {
      keys: [...p.keys, { id, name, masked, addedAt: Date.now() }],
      active: id
    })
    return state.keys
  }
  const dropStubKey = (provider: string, id: string): void => {
    const p = state.keys.providers[provider]
    if (!p) return
    state.keys = withActive(provider, {
      keys: p.keys.filter((k) => k.id !== id),
      active: p.active === id ? null : p.active
    })
    if (provider === 'openai' && p.active === id) {
      catalog = null
      connection = null
    }
  }
  const phoneApi = stubPhoneApi(log, { tailscale: opts.tailscale })
  const galleryApi = stubGalleryApi(
    state.gallery,
    () => projects,
    () => sessions,
    log,
    {
      add: (item) => {
        state.trash = [item, ...state.trash]
      },
      list: () => state.trash,
      set: (items) => {
        state.trash = items
      }
    }
  )
  const api: StudioApi = {
    ...filesApi(state.files, log, { image: stubAttach, doc: stubDoc }),
    // A file card's content (Phase 12b): the test sets it by card id.
    aiFilePreview: async (card: string) => {
      log('aiFilePreview', card)
      return state.filePreviews?.[card] ?? null
    },
    ...batchApi(
      state.batch,
      log,
      () => state.settings,
      (v) => {
        state.settings = v
      },
      () => state.presets,
      {
        list: () => state.trash,
        set: (items) => {
          state.trash = items
        }
      }
    ),
    releaseImageMemory: () => undefined,
    restorePrintSize: async (size) => {
      log('restorePrintSize', size)
      const print = state.settings.print
      state.settings = applySettingsPatch(state.settings, {
        print: { ...print, sizes: restoreSize(print.sizes, size, () => crypto.randomUUID()) }
      })
      return state.settings
    },
    printPlan: async (ids, print) => {
      log('printPlan', ids, print)
      const hold = state.planHold
      if (hold) await new Promise<void>((r) => hold.push(r))
      return ids.map(
        (id) =>
          state.printItems?.[id] ?? {
            id,
            name: id,
            fileName: `${id}.png`,
            from: { width: 816, height: 1120 },
            to: { width: 815, height: 1110 },
            ppi: 300,
            print: print?.name ?? 'Ezra card',
            how: 'trim' as const,
            cut: { x: 1, y: 10 }
          }
      )
    },
    printFolder: async (ids) => {
      log('printFolder', ids)
      return { token: 'folder-1', folder: 'Cards', taken: state.printTaken ?? [] }
    },
    printSave: async (token, ids, o) => {
      log('printSave', token, ids, o)
      const hold = state.printHold
      if (hold) await new Promise<void>((r) => hold.push(r))
      return {
        saved: ids.map((id, i) => ({ id, name: `${id}.png`, token: `saved-${i}` })),
        skipped: []
      }
    },
    printOpen: async (token) => {
      log('printOpen', token)
    },
    printShow: async (token) => {
      log('printShow', token)
      if (state.printShowFails) throw new Error(state.printShowFails)
    },
    ...galleryApi,
    ...phoneApi,
    phoneStatus: async () => {
      const hold = state.phoneStatusHold
      if (hold) await new Promise<void>((r) => hold.push(r))
      return phoneApi.phoneStatus()
    },
    getInfo: async () => ({
      version: '0.1.0',
      fixtures: true,
      platform: 'win32',
      dataDir: 'C:\\Users\\alex\\AppData\\Roaming\\ImageStudio',
      libraryDir: 'C:\\Users\\alex\\Pictures\\Image Studio',
      logsDir: 'C:\\Users\\alex\\AppData\\Roaming\\ImageStudio\\logs',
      encryptionAvailable: true,
      apiBase: 'http://127.0.0.1:1/v1',
      fakeProviders: !!opts.fakeProviders
    }),
    getSettings: async () => state.settings,
    updateSettings: async (patch) => {
      log('updateSettings', patch)
      const held = state.settingsHold
      if (held && (await new Promise<boolean>((r) => held.push((fail) => r(!!fail)))))
        throw new Error('Couldn’t write settings.json')
      if (state.failSettings) throw new Error('Couldn’t write settings.json')
      const before = JSON.stringify(state.settings.models)
      state.settings = applySettingsPatch(state.settings, patch)
      // Hidden models or new models' prices changed: the pickers hear it (as from main).
      if (JSON.stringify(state.settings.models) !== before)
        for (const l of modelListeners) l({ models: models(), connection })
      return state.settings
    },
    setTheme: async () => undefined,
    keyStatus: async () => state.keys,
    setKey: async (kind, key) => {
      log('setKey', kind)
      if (!key.startsWith('sk-')) throw new Error('OpenAI keys start with “sk-”.')
      if (kind === 'admin') {
        state.keys = {
          ...state.keys,
          admin: { kind, masked: `••••${key.slice(-4)}`, addedAt: Date.now() }
        }
        return state.keys
      }
      const n = (state.keys.providers.openai?.keys.length ?? 0) + 1
      return addStubKey('openai', `Key ${n}`, key)
    },
    removeKey: async (kind) => {
      log('removeKey', kind)
      if (kind === 'admin') {
        state.keys = { ...state.keys, admin: null }
        return state.keys
      }
      const o = state.keys.providers.openai
      if (o?.active) dropStubKey('openai', o.active)
      return state.keys
    },
    addKey: async (provider, name, key) => {
      log('addKey', provider)
      return addStubKey(provider, name, key)
    },
    useKey: async (provider, id) => {
      log('useKey', provider)
      const p = state.keys.providers[provider]
      if (p) state.keys = withActive(provider, { ...p, active: id })
      return state.keys
    },
    renameKey: async (provider, id, name) => {
      log('renameKey', provider)
      const p = state.keys.providers[provider]
      if (p)
        state.keys = withActive(provider, {
          ...p,
          keys: p.keys.map((k) => (k.id === id ? { ...k, name } : k))
        })
      return state.keys
    },
    deleteKey: async (provider, id) => {
      log('deleteKey', provider)
      dropStubKey(provider, id)
      return state.keys
    },
    testConnection: async () => {
      log('testConnection')
      catalog = stubCatalog(true, !!opts.fakeProviders, !!opts.customProvider)
      connection = { ok: true, at: Date.now(), modelCount: FAKE_MODELS.length }
      return connection
    },
    lastConnection: async () => connection,
    endpoints: async () => {
      log('endpoints')
      return state.endpoints.filter((e) => !e.removed)
    },
    addEndpoint: async (input) => {
      log('addEndpoint', input)
      if (!/^(https:\/\/|http:\/\/localhost)/.test(input.base))
        throw new Error('Only https:// addresses (or http://localhost for a server on this PC).')
      const e: Endpoint = {
        id: `custom-${state.endpoints.length + 1}`,
        name: input.name,
        base: input.base.replace(/\/+$/, ''),
        streamUsage: true,
        maxTokensField: 'max_tokens',
        termsUrl: null,
        models: [],
        pricesSaved: null,
        removed: false,
        createdAt: Date.now()
      }
      state.endpoints = [...state.endpoints, e]
      return e
    },
    updateEndpoint: async (id, patch) => {
      log('updateEndpoint', id, patch)
      const hold = state.endpointHold
      if (hold && (await new Promise<boolean>((r) => hold.push((fail) => r(!!fail)))))
        throw new Error('Couldn’t save endpoints.json')
      const e = { ...state.endpoints.find((x) => x.id === id)!, ...patch }
      state.endpoints = state.endpoints.map((x) => (x.id === id ? e : x))
      return e
    },
    removeEndpoint: async (id) => {
      log('removeEndpoint', id)
      state.endpoints = state.endpoints.map((x) => (x.id === id ? { ...x, removed: true } : x))
      return state.endpoints.filter((e) => !e.removed)
    },
    endpointModels: async (id) => {
      log('endpointModels', id)
      return { ok: true, ids: ['fake-chat-mini', 'fake-image-1', 'glm-5.2:cloud'] }
    },
    models: async () => {
      const snapshot = models()
      // The race: the first answer was taken before the refresh ended, and arrives
      // after its event (held until the test lets it go: stub.firstModelsHeld).
      if (opts.raceRefresh && firstModelsCall) {
        firstModelsCall = false
        await new Promise<void>((r) => (state.firstModelsHeld = r))
      }
      return snapshot
    },
    refreshModels: async () => models(),
    providerNotes: async () => [],
    providerDates: async () => [
      {
        provider: 'openai',
        label: 'OpenAI',
        capabilities: '2026-11-18',
        prices: '2026-11-18',
        sources: ['https://developers.openai.com/api/docs/pricing']
      }
    ],
    pickedModel: async (kind, ref) => {
      log('pickedModel', kind, ref)
      state.settings = {
        ...state.settings,
        pickers: {
          ...state.settings.pickers,
          recent: pushRecent(state.settings.pickers.recent, ref)
        }
      }
    },
    setFavorite: async (ref, on) => {
      log('setFavorite', ref, on)
      const k = refKey(ref)
      const favorites = on
        ? [...state.settings.pickers.favorites.filter((f) => f !== k), k]
        : state.settings.pickers.favorites.filter((f) => f !== k)
      state.settings = { ...state.settings, pickers: { ...state.settings.pickers, favorites } }
      return state.settings
    },
    // Copies, as over IPC (the window sees each change as a new list).
    listProjects: async () => projects.map((p) => ({ ...p })),
    renameProject: async (id, name) => {
      log('renameProject', id, name)
      const p = projects.find((x) => x.id === id)!
      p.name = name
      return p
    },
    pinProject: async (id, pinned) => {
      log('pinProject', id, pinned)
      const p = projects.find((x) => x.id === id)!
      p.pinned = pinned
      return p
    },
    archiveProject: async (id, archived) => {
      log('archiveProject', id, archived)
      const p = projects.find((x) => x.id === id)!
      p.archived = archived
      return p
    },
    createProject: async (name, patch) => {
      log('createProject', name, patch)
      const p: Project = {
        id: `p-new${++n}`,
        name,
        color: 'violet',
        icon: 'folder',
        order: Math.min(0, ...projects.map((x) => x.order)) - 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...(patch ?? {})
      }
      projects.push(p)
      return { ...p }
    },
    updateProject: async (id, patch) => {
      log('updateProject', id, patch)
      const p = projects.find((x) => x.id === id)!
      Object.assign(p, patch)
      return { ...p }
    },
    reorderProjects: async (ids) => {
      log('reorderProjects', ids)
      ids.forEach((id, i) => {
        const p = projects.find((x) => x.id === id)
        if (p) p.order = i
      })
    },
    billingSummary: async () => billingFixture(state.settings),
    costsStatus: async () => ({
      available: false,
      org: null,
      project: null,
      error: null,
      refreshing: false
    }),
    refreshCosts: async () => {
      log('refreshCosts')
      return { available: false, org: null, project: null, error: null, refreshing: false }
    },
    matchBalance: async (usd) => {
      log('matchBalance', usd)
      return state.settings
    },
    pendingChecks: async () => pendingChecks.map((c) => ({ ...c })),
    backupSize: async () => ({
      files: 42,
      bytes: 3_400_000,
      libraryFiles: 120,
      libraryBytes: 250_000_000,
      libraryTooBig: false
    }),
    createBackup: async (includeLibrary) => {
      log('createBackup', includeLibrary)
      return { name: 'Image Studio backup 2026-11-24.zip', files: 42, bytes: 3_400_000 }
    },
    chooseBackup: async () => {
      log('chooseBackup')
      return {
        token: 't-1',
        name: 'Image Studio backup 2026-11-20.zip',
        manifest: {
          appVersion: '1.0.0',
          createdAt: NOW - 96 * H,
          files: 40,
          bytes: 3_000_000,
          libraryFiles: 0,
          libraryBytes: 0
        }
      }
    },
    importBackup: async (token) => {
      log('importBackup', token)
      return { keepAs: 'ImageStudio-before-import-2026-11-24' }
    },
    priceTables: async () => [
      {
        provider: 'openai',
        checked: '2026-11-18',
        sources: ['https://developers.openai.com/api/docs/pricing'],
        entries: [
          {
            model: 'gpt-6.2-sol',
            unit: 'input_token',
            usd: 2,
            per: 1_000_000,
            longContext: { aboveTokens: 272_000, usd: 4 }
          },
          { model: 'gpt-6.2-sol', unit: 'output_token', usd: 10, per: 1_000_000 },
          { model: 'gpt-image-2.6-sunburst', unit: 'image_output_token', usd: 30, per: 1_000_000 }
        ]
      }
    ],
    resolvePendingCheck: async (jobId) => {
      log('resolvePendingCheck', jobId)
      const i = pendingChecks.findIndex((c) => c.jobId === jobId)
      if (i < 0 || !pendingChecks[i].canResolve) throw new Error('Not resolvable')
      pendingChecks.splice(i, 1)
    },
    listPresets: async () => presets.map((x) => ({ ...x })),
    listSkills: async () => ({
      skills: state.skills.map((x) => ({ ...x })),
      problems: []
    }),
    saveSkill: async (s, mode) => {
      log('saveSkill', s, mode)
      const p = inputProblem(s)
      if (p) throw new Error(p)
      const old = state.skills.find((x) => x.name === s.name)
      if (old?.builtin)
        throw new Error('A built-in skill has this name: pick another (or duplicate it to edit).')
      if (mode === 'new' && old) throw new Error('You already have a skill with this name.')
      const next: SkillInfo = {
        name: s.name,
        description: s.description.trim(),
        ...(s.version ? { version: s.version } : {}),
        title: skillTitle(s.name, s.body),
        body: s.body.trim(),
        builtin: false,
        enabled: old?.enabled ?? true,
        sha256: `sha-${s.name}-${Date.now()}`
      }
      if (old) Object.assign(old, next)
      else state.skills.push(next)
      return { ...next }
    },
    setSkillEnabled: async (name, on) => {
      log('setSkillEnabled', name, on)
      const x = state.skills.find((s) => s.name === name)
      if (x) x.enabled = on
    },
    duplicateSkill: async (name) => {
      log('duplicateSkill', name)
      const src = state.skills.find((s) => s.name === name)!
      const copy: SkillInfo = {
        ...src,
        name: copyName(name, (n) => state.skills.some((s) => s.name === n)),
        builtin: false,
        enabled: true
      }
      state.skills.push(copy)
      if (src.builtin) src.enabled = false
      return { ...copy }
    },
    trashSkill: async (name) => {
      log('trashSkill', name)
      const i = state.skills.findIndex((s) => s.name === name)
      const [x] = state.skills.splice(i, 1)
      const item: TrashItem = {
        id: `t-skill-${name}`,
        entries: [{ kind: 'skill', record: { id: name, name, text: x.body } }],
        files: [],
        label: `Skill “${name}”`,
        trashedAt: Date.now()
      }
      state.trash = [item, ...state.trash]
      return item
    },
    sentText: async (sha) => state.texts[sha] ?? null,
    previewInstructions: async (projectId) => {
      log('previewInstructions', projectId)
      const list = state.skills
        .filter((s) => s.enabled)
        .map((s) => `- ${s.name}: ${s.description}`)
        .join('\n')
      return `Use the image generation tool when the user asks for an image.\n\nOther image skills you can read with the load_skill tool:\n${list}`
    },
    addStarterPresets: async () => {
      log('addStarterPresets')
      const added: string[] = []
      for (const name of ['Draft', 'Final', 'Text-heavy', 'Cutout', 'Small edit'])
        if (!presets.some((x) => x.projectId === null && x.name === name)) {
          presets.push({
            id: `pr-${name}`,
            name,
            projectId: null,
            text: '',
            position: 'after',
            options: { image: { quality: 'low' } as never },
            order: presets.length,
            createdAt: Date.now(),
            updatedAt: Date.now()
          })
          added.push(name)
        }
      return { added, skipped: [] }
    },
    savePreset: async (p) => {
      log('savePreset', p)
      const old = p.id ? presets.find((x) => x.id === p.id) : undefined
      // As the app: a template left out stays; null removes it (Phase 14c).
      const { template, ...rest } = p
      const keep = template === undefined ? old?.template : (template ?? undefined)
      const next: StylePreset = {
        order: presets.length,
        createdAt: Date.now(),
        ...(old ?? {}),
        ...rest,
        template: keep,
        id: p.id ?? `pr-new${++n}`,
        updatedAt: Date.now()
      }
      if (old) Object.assign(old, next)
      else presets.push(next)
      return { ...next }
    },
    trashPreset: async (id) => {
      log('trashPreset', id)
      const i = presets.findIndex((x) => x.id === id)
      const [x] = presets.splice(i, 1)
      return {
        id: `t-${id}`,
        entries: [{ kind: 'preset', record: x }],
        files: [],
        label: `Preset “${x.name}”`,
        trashedAt: Date.now()
      }
    },
    trashProject: async (id) => {
      log('trashProject', id)
      const i = projects.findIndex((x) => x.id === id)
      const [p] = projects.splice(i, 1)
      return {
        id: `t-${id}`,
        entries: [{ kind: 'project', record: p }],
        files: [],
        label: `Project “${p.name}”`,
        trashedAt: Date.now()
      }
    },
    listSessions: async () => sessions.map((s) => ({ ...s })),
    sessionActivity: async () => ({ ...activity }),
    createSession: async (projectId) => {
      log('createSession', projectId)
      const s: Session = {
        id: `s-new${++n}`,
        title: 'New chat',
        projectId: projectId ?? null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messageCount: 0
      }
      sessions.push(s)
      return s
    },
    renameSession: async (id, title) => {
      log('renameSession', id, title)
      const s = sessions.find((x) => x.id === id)!
      s.title = title
      return s
    },
    pinSession: async (id, pinned) => {
      log('pinSession', id, pinned)
      const s = sessions.find((x) => x.id === id)!
      s.pinned = pinned
      return s
    },
    archiveSession: async (id, archived) => {
      const s = sessions.find((x) => x.id === id)!
      s.archived = archived
      return s
    },
    moveSession: async (id, projectId) => {
      log('moveSession', id, projectId)
      const s = sessions.find((x) => x.id === id)!
      s.projectId = projectId
      return s
    },
    branchSession: async (id, messageId, before) => {
      log('branchSession', id, messageId, before)
      const src = sessions.find((x) => x.id === id)!
      const s: Session = {
        ...src,
        id: `s-br${++n}`,
        title: `${src.title} (branch)`,
        titleEdited: true
      }
      sessions.push(s)
      const all = msgs(id)
      const i = messageId ? all.findIndex((m) => m.id === messageId) : -1
      const upto = i < 0 ? all : all.slice(0, before ? i : i + 1)
      state.chats[s.id] = upto.map((m) => ({ ...m, sessionId: s.id }))
      return s
    },
    setSessionOptions: async (id, overrides) => {
      log('setSessionOptions', id, overrides)
      const s = sessions.find((x) => x.id === id)!
      s.overrides = overrides
      return s
    },
    trashSession: async (id) => {
      log('trashSession', id)
      const i = sessions.findIndex((x) => x.id === id)
      const [s] = sessions.splice(i, 1)
      const item: TrashItem = {
        id: `t-${id}`,
        entries: [{ kind: 'session', record: s }],
        files: [],
        label: `Chat “${s.title}”`,
        trashedAt: Date.now()
      }
      state.trash.push(item)
      return item
    },
    searchSessions: async (q) => {
      const ql = q.toLowerCase()
      const titles = sessions
        .filter((s) => s.title.toLowerCase().includes(ql))
        .map((s) => ({ sessionId: s.id, title: s.title, snippet: null }))
      // Words inside a message: a hit at that message (like the real search).
      const inMessages = sessions.flatMap((s) => {
        const m = msgs(s.id).find((x) => x.text.toLowerCase().includes(ql))
        return m
          ? [{ sessionId: s.id, title: s.title, snippet: m.text.slice(0, 60), messageId: m.id }]
          : []
      })
      return [...titles, ...inMessages]
    },
    openChat: async (sid) => ({
      sessionId: sid,
      messages: [...msgs(sid)],
      queuePaused: paused.has(sid),
      busy: busy.has(sid)
    }),
    sendDefaults: async (sid) => {
      log('sendDefaults', sid)
      const hold = state.defaultsHold
      if (hold) await new Promise<void>((r) => hold.push(r))
      return defaults()
    },
    estimate: async (_sid, draft) => ({
      // The helper's own estimate (Phase 14b) isn't what Send would send.
      ...(draft.helper ? null : (state.lastEstimate = draft), stubInputs(draft)),
      cost: {
        lines: [],
        usd: draft.mode === 'direct' ? 0.04 : 0.05,
        unknown: false,
        estimated: true
      },
      models:
        draft.mode === 'direct' ? 'Direct' : draft.mode === 'general' ? 'General' : 'Chat · Create',
      // "Animate SVG" (Phase 7b): its worst case, and a cheaper chat model.
      ...(draft.animate
        ? {
            animate: {
              worstUsd: 1.6,
              cheaper: {
                ref: { provider: 'openai', model: 'gpt-6.2-astra' },
                label: 'GPT-6.2 Astra',
                worstUsd: 0.4
              }
            }
          }
        : {}),
      // A chat model you hid (1.9.0): the main process's refusal, as a stop.
      ...(draft.mode !== 'direct' &&
      (state.settings.models?.hidden ?? []).includes(
        `${draft.chatModel.provider}:${draft.chatModel.model}`
      )
        ? {
            confirm: {
              reason: 'model-unavailable' as const,
              estimateUsd: 0.05,
              blocked: true,
              message: `${draft.chatModel.model} is hidden or not available: pick another model.`
            }
          }
        : state.settings.spending.askAboveUsd < 0.05
          ? {
              confirm: {
                reason: 'over-limit' as const,
                estimateUsd: 0.05,
                message: 'About $0.05, over your limit.'
              }
            }
          : {})
    }),
    send: async (sid, draft: Draft) => {
      log('send', sid, draft.text, {
        mode: draft.mode,
        reasoningEffort: draft.reasoningEffort,
        chatModel: draft.chatModel,
        image: draft.image,
        ...(draft.attachments ? { attachments: draft.attachments } : {}),
        ...(draft.files ? { files: draft.files } : {}),
        ...(draft.codeDrawing !== undefined ? { codeDrawing: draft.codeDrawing } : {}),
        ...(draft.drawFrom ? { drawFrom: draft.drawFrom } : {}),
        ...(draft.preset ? { preset: draft.preset } : {}),
        ...(draft.animate ? { animate: draft.animate } : {}),
        ...(draft.helper ? { helper: true } : {}),
        ...(draft.helperLayer ? { helperLayer: draft.helperLayer } : {}),
        ...(draft.promptBy ? { promptBy: draft.promptBy } : {}),
        ...(draft.print ? { print: draft.print } : {}),
        ...(draft.again ? { again: draft.again } : {}),
        ...(draft.skills ? { skills: draft.skills } : {})
      })
      const hold = state.sendHold
      if (hold) await new Promise<void>((r) => hold.push(r))
      const {
        text,
        attachments,
        files: fileIds,
        action: _x,
        animate: _a,
        helper,
        helperLayer,
        promptBy: _p,
        again: _g,
        preset,
        ...send
      } = draft
      void _p
      void _g
      const files = (fileIds ?? []).flatMap((id) => {
        const a = stubAssets.get(id)
        return a?.doc
          ? [
              {
                assetId: id,
                name: a.originalName ?? a.name,
                kind: a.doc.kind,
                bytes: a.doc.bytes
              }
            ]
          : []
      })
      void _x
      void _a
      const order = Math.max(0, ...queued(sid).map((m) => m.queueOrder ?? 0)) + 1
      const m: Message = {
        id: `m-u${++n}`,
        sessionId: sid,
        role: 'user',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        status: 'queued',
        text,
        send,
        ...(attachments?.length ? { attachments } : {}),
        ...(files.length ? { files } : {}),
        ...(helper ? { helper: true as const } : {}),
        ...(helper && helperLayer ? { helperLayer } : {}),
        ...(preset ? { preset } : {}),
        queueOrder: order
      }
      put(sid, m)
      const s = sessions.find((x) => x.id === sid)
      if (s && s.title === 'New chat') s.title = text.split(' ').slice(0, 6).join(' ')
      pump(sid)
      return m
    },
    stop: async (sid) => {
      log('stop', sid)
      if (queued(sid).length) paused.add(sid)
      stopNow(sid)
      emit(sid, [])
    },
    stopClip: async (sid, mid, key) => {
      log('stopClip', sid, mid, key)
      const m = msgs(sid).find((x) => x.id === mid)
      const item = m?.items?.find((i) => i.key === key)
      if (!m || item?.type !== 'tool' || item.status !== 'running') return false
      put(sid, {
        ...m,
        items: m.items!.map((i) => (i.key === key ? { ...item, status: 'cancelled' } : i))
      })
      emit(sid, [])
      return true
    },
    keepOutsideMask: async (id) => {
      log('keepOutsideMask', id)
      const src = state.gallery.images.find((a) => a.id === id)
      if (!src?.lineage?.maskId || src.lineage.kind === 'keep') throw new Error('Not a masked edit')
      const had = state.gallery.images.find(
        (a) => a.lineage?.kind === 'keep' && a.lineage.parentId === src.id
      )
      if (had)
        return {
          keptId: had.id,
          checked: had.kept?.checked ?? 0,
          comparedWith: had.kept?.comparedWith ?? ('sent' as const),
          already: true as const
        }
      const kept = {
        ...src,
        id: `${src.id}-kept`,
        name: `${src.name} (kept)`,
        lineage: { kind: 'keep' as const, parentId: src.id, inputIds: [src.id] },
        kept: { checked: 1536, comparedWith: 'sent' as const, resized: false }
      }
      state.gallery.images.push(kept)
      return { keptId: kept.id, checked: 1536, comparedWith: 'sent' as const }
    },
    keepInfo: async (id) => {
      const a = state.gallery.images.find((x) => x.id === id)
      if (a?.lineage?.kind !== 'mask') return { masked: false }
      const kept = state.gallery.images.find(
        (x) => x.lineage?.kind === 'keep' && x.lineage.parentId === id
      )
      return {
        masked: true,
        ...(kept
          ? {
              keptId: kept.id,
              checked: kept.kept?.checked ?? 0,
              comparedWith: kept.kept?.comparedWith ?? 'sent'
            }
          : {})
      }
    },
    stopAndSendNow: async (sid, id) => {
      log('stopAndSendNow', sid, id)
      const m = msgs(sid).find((x) => x.id === id)!
      const first = Math.min(...queued(sid).map((x) => x.queueOrder ?? 0)) - 1
      put(sid, { ...m, status: 'queued', queueOrder: first })
      paused.delete(sid)
      stopNow(sid)
      pump(sid)
    },
    editQueued: async (sid, id, text) => {
      log('editQueued', sid, id, text)
      const m = msgs(sid).find((x) => x.id === id)!
      put(sid, { ...m, text })
    },
    removeQueued: async (sid, id) => {
      log('removeQueued', sid, id)
      state.chats[sid] = msgs(sid).filter((x) => x.id !== id)
      emit(sid, [], [id])
    },
    resumeQueue: async (sid) => {
      log('resumeQueue', sid)
      paused.delete(sid)
      emit(sid, [])
      pump(sid)
    },
    // 1.10.2: the card an OK names is recorded too (when it names one).
    confirm: async (sid, id, key, ok, card) =>
      log('confirm', sid, id, key, ok, ...(card === undefined ? [] : [card])),
    retry: async (sid, id) => {
      log('retry', sid, id)
      const a = msgs(sid).find((x) => x.id === id)!
      if (a.charged === 'maybe' && !a.confirm) {
        put(sid, {
          ...a,
          confirm: {
            reason: 'may-charge-again',
            estimateUsd: 0.05,
            message: 'The first try may already have been charged.'
          }
        })
        return
      }
      const user = msgs(sid).find((x) => x.id === a.replyTo)!
      put(sid, { ...a, confirm: undefined })
      reply(sid, user)
    },
    confirmRetry: async (sid, id, ok, card) => {
      log('confirmRetry', sid, id, ok, ...(card === undefined ? [] : [card]))
      const a = msgs(sid).find((x) => x.id === id)!
      if (!ok) {
        put(sid, { ...a, confirm: undefined })
        return
      }
      const user = msgs(sid).find((x) => x.id === a.replyTo)!
      put(sid, { ...a, confirm: undefined, charged: undefined })
      reply(sid, user)
    },
    markSeen: async (sid) => {
      if (activity[sid] === 'finished' || activity[sid] === 'failed') setActivity(sid, null)
    },
    getAsset: async (id) => {
      const hold = state.assetHold
      if (hold) await new Promise<void>((r) => hold.push(r))
      if (state.goneAssets?.includes(id)) return null
      // 'unchecked': an animated SVG from before 1.14.0, whose record says nothing
      // until its still picture has been asked for (stub.drawChecked).
      const drawChecked = opts.codeDrawing !== 'unchecked' || !!state.drawChecked
      if (id === 'draw-1')
        return {
          id,
          path: 'C:\\Users\\alex\\Pictures\\Image Studio\\Sunny beach.svg',
          libraryRoot: 'C:\\Users\\alex\\Pictures\\Image Studio',
          name: 'Sunny beach',
          format: 'svg',
          mime: 'image/svg+xml',
          width: 400,
          height: 300,
          prompt: 'Draw a sunny beach',
          sessionId: 's-3',
          createdAt: NOW,
          tool: { name: 'draw_svg', source: { kind: 'app' as const } },
          ...(drawChecked
            ? { svgDrawn: { check: 1, sha256: 'x', ok: opts.codeDrawing !== 'heavy' } }
            : {}),
          ...(opts.codeDrawing === 'ok' || !drawChecked ? {} : { animated: true, durationMs: 3000 })
        }
      const a = stubAssets.get(id) ?? state.gallery.images.find((x) => x.id === id)
      if (a) return a
      // Animated GIFs in the tests' chats (Phase 7).
      if (/^anim-\d+$/.test(id))
        return {
          id,
          path: `C:\\Users\\alex\\Pictures\\Image Studio\\${id}.gif`,
          name: 'A kite looping',
          format: 'gif',
          mime: 'image/gif',
          width: 1024,
          height: 1024,
          ...(conversions.has(id)
            ? {
                format: OUTPUTS[conversions.get(id)!.format].ext,
                mime: OUTPUTS[conversions.get(id)!.format].mime,
                ...(OUTPUTS[conversions.get(id)!.format].media === 'video'
                  ? { media: 'video' as const }
                  : { animated: true, frames: 9 }),
                durationMs: 1800,
                lineage: { kind: 'convert' as const, parentId: 'anim-1', inputIds: ['anim-1'] },
                options: { convert: { output: { format: conversions.get(id)!.format } } }
              }
            : { animated: true, frames: 9, durationMs: 1800, plays: 0 }),
          prompt: 'a kite looping',
          createdAt: Date.now() - 1000
        }
      // Generated images in the tests' chats: gen-1 → gen-2 (an edit).
      if (!/^gen-\d+$/.test(id)) return null
      return {
        id,
        path: `C:\\Users\\alex\\Pictures\\Image Studio\\${id}.png`,
        name: id === 'gen-1' ? 'A red fox' : 'A red fox at night',
        format: 'png',
        width: 1024,
        height: 1024,
        prompt: id === 'gen-1' ? 'a red fox' : 'make it night',
        createdAt: Date.now() - (id === 'gen-1' ? 2000 : 1000),
        ...(state.genImageRef ? { imageRef: state.genImageRef } : {}),
        ...(id === 'gen-2'
          ? {
              parentId: 'gen-1',
              // A built-in tool edit: its source is the app's guess (Regenerate asks first).
              lineage: {
                kind: 'edit' as const,
                parentId: 'gen-1',
                inputIds: ['gen-1'],
                inferred: true
              }
            }
          : {})
      }
    },
    attachFiles: async (kind, left) => {
      log('attachFiles', kind ?? 'images', left)
      if (state.attachHold) await new Promise<void>((r) => state.attachHold!.push(r))
      return state.nextAttach.splice(0).map(kind === 'files' ? stubDoc : stubAttach)
    },
    attachBytes: async (bytes, name) => {
      log('attachBytes', bytes.byteLength, name)
      return stubAttach(name ?? 'Pasted image')
    },
    noLocationCopy: async (id) => {
      log('noLocationCopy', id)
      const a = stubAssets.get(id)
      if (!a) return null
      const copy = { ...a, id: `${id}-noloc`, facts: { ...a.facts!, location: false } }
      stubAssets.set(copy.id, copy)
      return { ok: true, asset: copy, facts: copy.facts! }
    },
    addImageCopy: async (id, bytes, changes) => {
      log('addImageCopy', id, bytes.byteLength, changes)
      const a = stubAssets.get(id)!
      const copy = {
        ...a,
        id: `${id}-copy${++n}`,
        derivedFrom: { assetId: id, changes },
        facts: { ...a.facts!, mime: 'image/png', location: false, metadata: [] }
      }
      stubAssets.set(copy.id, copy)
      return { ok: true, asset: copy, facts: copy.facts }
    },
    saveLayer: async (kind, id, bytes) => {
      log('saveLayer', kind, id, bytes.byteLength)
      const layer = {
        id: `${kind}-${++n}`,
        path: 'x',
        name: kind,
        format: 'png',
        createdAt: Date.now(),
        source: kind,
        layerFor: id
      }
      stubAssets.set(layer.id, layer)
      return layer
    },
    imageBytes: async (id) => {
      log('imageBytes', id)
      // A 64×48 image (the mask editor paints at the image's size).
      const c = new OffscreenCanvas(64, 48)
      const g = c.getContext('2d')!
      g.fillStyle = '#4a7'
      g.fillRect(0, 0, 64, 48)
      const blob = await c.convertToBlob({ type: 'image/png' })
      return new Uint8Array(await blob.arrayBuffer())
    },
    lineage: async (id) => {
      if (state.gallery.images.some((x) => x.id === id))
        return lineageTree(state.gallery.images, id)
      // An animation and its MP4 conversion (Phase 7).
      if (id === 'anim-1' || conversions.has(id))
        return {
          root: {
            assetId: 'anim-1',
            name: 'A kite looping',
            source: 'generated' as const,
            createdAt: Date.now() - 2000,
            children: [...conversions].map(([cid, c]) => ({
              assetId: cid,
              name: `A kite looping (${OUTPUTS[c.format].ext.toUpperCase()})`,
              kind: 'convert' as const,
              source: 'generated' as const,
              createdAt: c.createdAt,
              children: []
            }))
          },
          path: id === 'anim-1' ? ['anim-1'] : ['anim-1', id],
          count: 1 + conversions.size
        }
      if (!/^gen-[12]$/.test(id)) return null
      const t = Date.now()
      return {
        root: {
          assetId: 'gen-1',
          name: 'A red fox',
          source: 'generated' as const,
          createdAt: t - 2000,
          children: [
            {
              assetId: 'gen-2',
              name: 'A red fox at night',
              kind: 'edit' as const,
              source: 'generated' as const,
              createdAt: t - 1000,
              children: []
            }
          ]
        },
        path: id === 'gen-1' ? ['gen-1'] : ['gen-1', 'gen-2'],
        count: 2
      }
    },
    estimateImageAction: async () => {
      const hold = state.estimateHold
      if (hold) await new Promise<void>((r) => hold.push(r))
      return {
        cost: { lines: [], usd: 0.02, unknown: false, estimated: true },
        models: 'Direct'
      }
    },
    runImageAction: async (sid, base, action, o) => {
      log('runImageAction', sid, action, o ?? {})
      return api.send(sid, {
        ...base,
        mode: 'direct',
        text: `${action.kind} of ${action.sourceId}`
      })
    },
    copyImage: async (id) => log('copyImage', id),
    svgCode: async (id) => {
      log('svgCode', id)
      return { code: SVG_CODE, cut: false }
    },
    showImageInFolder: async (id) => log('showImageInFolder', id),
    saveImageCopy: async (id) => {
      log('saveImageCopy', id)
      return null
    },
    listTrash: async () => state.trash,
    restoreFromTrash: async (ids, only) => {
      log('restoreFromTrash', ids, ...(only ? [only] : []))
      // A batch job comes back to the Batch page (1.8.1).
      for (const t of state.trash)
        if (ids.includes(t.id))
          for (const j of state.batch.jobs) if (j.trashed?.item === t.id) delete j.trashed
      return galleryApi.restoreItems(ids, only)
    },
    prepareDelete: async (ids) => {
      log('prepareDelete', ids)
      const chosen = ids === 'all' ? state.trash : state.trash.filter((t) => ids.includes(t.id))
      pending = { token: `tok-${state.calls.length}`, ids: chosen.map((t) => t.id) }
      return {
        token: pending.token,
        items: chosen.length,
        files: chosen.reduce((n, t) => n + t.files.length, 0),
        bytes: chosen.reduce((n, t) => n + t.files.reduce((m, f) => m + f.bytes, 0), 0),
        batchJobs: chosen.filter((t) => t.entries.some((e) => e.kind === 'batchJob')).length,
        expiresAt: Date.now() + 120_000
      }
    },
    deleteForever: async (token) => {
      log('deleteForever', token)
      if (!pending || pending.token !== token)
        throw new Error('Deleting for good needs a fresh confirmation.')
      const ids = pending.ids
      pending = null
      if (opts.deleteFails) {
        const labels = state.trash.filter((t) => ids.includes(t.id)).map((t) => t.label)
        return { deleted: 0, unavailable: [], failed: labels }
      }
      // A batch job is only marked removed (1.8.1): nothing of it is deleted.
      for (const j of state.batch.jobs)
        if (j.trashed && ids.includes(j.trashed.item)) {
          delete j.trashed
          j.removed = { at: Date.now() }
        }
      state.trash = state.trash.filter((t) => !ids.includes(t.id))
      return { deleted: ids.length, unavailable: [], failed: [] }
    },
    chooseLibraryFolder: async () => null,
    openFolder: async (which) => log('openFolder', which),
    storageUsage: async () => ({
      dataBytes: 120_000,
      libraryBytes: 52_000_000,
      trashBytes: 4096,
      thumbsBytes: 0
    }),
    openExternal: async (url) => log('openExternal', url),
    copyText: async (text) => log('copyText', text),
    closeWindow: async () => undefined,
    ffmpegStatus: async () => ffmpeg.status,
    ffmpegCheck: async () => ffmpeg.status,
    ffmpegInstall: async () => {
      log('ffmpegInstall')
      ffmpeg.status = {
        ...ffmpeg.status,
        state: 'installing',
        progress: { step: 'download', received: 0, total: PIN.bytes }
      }
      ffmpeg.emit()
      ffmpeg.status = ffmpegReady('download')
      ffmpeg.emit()
      return ffmpeg.status
    },
    ffmpegCancel: async () => log('ffmpegCancel'),
    ffmpegUseOwn: async () => {
      log('ffmpegUseOwn')
      ffmpeg.status = {
        ...ffmpegReady('own'),
        path: 'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
        license: 'GPL-3.0'
      }
      ffmpeg.emit()
      return ffmpeg.status
    },
    ffmpegRemove: async () => {
      log('ffmpegRemove')
      ffmpeg.status = { state: 'none', pinned: ffmpeg.status.pinned }
      ffmpeg.emit()
      return ffmpeg.status
    },
    convertStart: async (recipe) => {
      log('convertStart', recipe)
      const job: ConvertJob = {
        id: `cv-${state.calls.length}`,
        state: 'running',
        progress: 0.4,
        label: OUTPUTS[recipe.output.format].label,
        inputs: recipe.inputs,
        startedAt: Date.now()
      }
      for (const l of convertListeners) l(job)
      setTimeout(() => {
        const assetId = `anim-${9 + conversions.size}`
        if (recipe.inputs[0] === 'anim-1')
          conversions.set(assetId, { format: recipe.output.format, createdAt: Date.now() })
        for (const l of convertListeners) l({ ...job, state: 'done', progress: 1, assetId })
      }, 200)
      return job
    },
    convertCancel: async (id) => log('convertCancel', id),
    convertJobs: async () => [],
    convertPrepare: async (ids) => {
      log('convertPrepare', ids)
      const list = await Promise.all(ids.map((id) => api.getAsset(id)))
      return list.filter((a): a is NonNullable<typeof a> => !!a)
    },
    convertPreview: async (recipe, id) => {
      log('convertPreview', { recipe, id })
      if (state.previewHold) await new Promise<void>((r) => state.previewHold!.push(r))
      return { bytes: ONE_PX_PNG, mime: 'image/png' }
    },
    convertCancelPreview: async (id) => log('convertCancelPreview', id),
    convertAddAudio: async () => {
      log('convertAddAudio')
      return null
    },
    convertPresets: async () => [...state.convertPresets],
    saveConvertPreset: async (p) => {
      log('saveConvertPreset', p)
      const saved = {
        id: p.id ?? `cp-${state.convertPresets.length + 1}`,
        name: p.name,
        recipe: p.recipe,
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
      state.convertPresets = [...state.convertPresets.filter((x) => x.id !== saved.id), saved]
      return saved
    },
    trashConvertPreset: async (id) => {
      log('trashConvertPreset', id)
      const gone = state.convertPresets.find((x) => x.id === id)
      state.convertPresets = state.convertPresets.filter((x) => x.id !== id)
      return {
        id: `t-${id}`,
        entries: gone ? [{ kind: 'recipePreset' as const, record: gone }] : [],
        files: [],
        label: `Conversion preset “${gone?.name ?? id}”`,
        trashedAt: Date.now()
      }
    },
    onConvertChanged: (cb) => {
      convertListeners.add(cb)
      return () => convertListeners.delete(cb)
    },
    onFfmpegChanged: (cb) => {
      ffmpeg.listeners.add(cb)
      return () => ffmpeg.listeners.delete(cb)
    },
    onModelsChanged: (cb) => {
      modelListeners.add(cb)
      return () => modelListeners.delete(cb)
    },
    onChatChanged: (cb) => {
      chatListeners.add(cb)
      return () => chatListeners.delete(cb)
    },
    onPartial: () => () => undefined,
    onSessionsChanged: (cb) => {
      sessionListeners.add(cb)
      return () => sessionListeners.delete(cb)
    },
    onNavigate: () => () => undefined
  }
  window.studio = api
  ;(window as unknown as { stub: StubState }).stub = state
  return state
}
