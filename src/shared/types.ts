// Types shared by the main process, the preload script and the renderer.
// Pure types and constants: no Node, no DOM, no React.

import type { ModelRef, OptionValue } from './providers/types'
import { DEFAULT_EDIT_SETTINGS, type EditSettings } from './edits'
import {
  DEFAULT_EXPORT_FIELDS,
  DEFAULT_GALLERY_SETTINGS,
  type ExportField,
  type GallerySettings
} from './gallery'

export type ThemePref = 'light' | 'dark' | 'system'

/** How a message is sent: through a chat model with the image tool, or straight to the Images API. */
export type GenerationMode = 'chat' | 'direct'

/** Common option values (each model's capability map says which it takes). */
export type ImageQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type ImageFormat = 'png' | 'webp' | 'jpeg' | 'gif' | 'svg'
export type ImageBackground = 'auto' | 'opaque' | 'transparent'
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type MetadataExport = 'none' | 'sidecar' | 'png-text'

/**
 * Options for generated images. Settings → Generation defaults holds the
 * global ones; projects (Phase 5) and sessions override them. Every model
 * takes only what its capability map allows (the rest is adjusted to the
 * nearest value it has when a message is sent).
 */
export interface GenerationDefaults {
  /** The image model the chat uses when it makes something (any provider). */
  imageModel: ModelRef
  /** The video model (from Phase 9; null: none chosen). */
  videoModel: ModelRef | null
  /** `auto`, a standard size (`1024x1024`) or a custom `WIDTHxHEIGHT` where the model allows it. */
  size: string
  quality: string
  /** 1–10 images per request. */
  count: number
  format: string
  background: string
  mode: GenerationMode
  /** Stream partial previews while an image is generated. */
  stream: boolean
  /** 0–3 partial previews (each costs extra output tokens). */
  partialImages: number
  /** The model's own options by id (e.g. OpenAI's compression, moderation, complexity). */
  extras: Record<string, OptionValue>
}

export interface ChatModelSettings {
  /** The chat model (any provider). */
  model: ModelRef
  /** `default` sends no effort (the model's own default). */
  reasoningEffort: string
  /** Added to every chat-mode request (before project instructions). */
  systemInstructions: string
}

/** The spending gate (Phase 2). Phase 5 adds monthly budgets and credits on top. */
export interface SpendingSettings {
  /** Ask before sending anything estimated above this (USD). Every message shows its estimate. */
  askAboveUsd: number
  /** A hard stop for the day (your PC's calendar day). Off by default. */
  dailyCap: { enabled: boolean; usd: number }
}

export interface AdvancedSettings {
  /**
   * Chat replies run as resumable background responses that the provider
   * keeps (OpenAI: `store: true`, kept at least 30 days), so a reply survives
   * the app closing or crashing, and is never paid for twice. Off: nothing is
   * kept at the provider, an interrupted reply is lost (and may still have been
   * charged), and every turn sends the whole conversation again.
   */
  resumableChats: boolean
}

/** The pickers' favorites and recent models (refKey strings, `provider:model`). */
export interface PickerSettings {
  favorites: string[]
  recent: string[]
}

export interface LibrarySettings {
  /** Where images are saved. null: the default, Pictures\Image Studio. */
  folder: string | null
  /** File name pattern, e.g. `{project}/{date}_{title}_{n}`. The extension is added. */
  namePattern: string
  autoSave: boolean
  /** Metadata saved with each image: none, a sidecar .json, or text inside the PNG (others: a sidecar). */
  metadata: MetadataExport
  /** Export's defaults (Phase 4): the metadata kind and its fields. */
  export: ExportSettings
}

export interface ExportSettings {
  metadata: MetadataExport
  fields: ExportField[]
}

export interface DataSettings {
  /** Empty the Trash of items older than this many days. 0: never (the default). */
  trashRetentionDays: number
}

export interface WindowBounds {
  width: number
  height: number
  x?: number
  y?: number
  maximized?: boolean
}

export const SETTINGS_VERSION = 2

export interface AppSettings {
  /** 2 since Phase 2 (models became provider + model). A backup of version 1 is kept. */
  schemaVersion: number
  theme: ThemePref
  /** Open the screen that was shown when the app closed. */
  restoreLastView: boolean
  /** UI language. Only English for now. */
  language: 'en'
  generation: GenerationDefaults
  chat: ChatModelSettings
  spending: SpendingSettings
  advanced: AdvancedSettings
  /** Edits & references (Phase 3): location removal, reference size, variations. */
  edits: EditSettings
  pickers: PickerSettings
  library: LibrarySettings
  /** Settings → Gallery (Phase 4). */
  gallery: GallerySettings
  data: DataSettings
  /** The first-run setup was finished or skipped. */
  onboarded: boolean
  window?: WindowBounds
}

export const DEFAULT_IMAGE_MODEL: ModelRef = { provider: 'openai', model: 'gpt-image-2.6-sunburst' }
export const DEFAULT_CHAT_MODEL: ModelRef = { provider: 'openai', model: 'gpt-6.2-sol' }

export const DEFAULT_NAME_PATTERN = '{project}/{date}_{title}_{n}'

export const DEFAULT_SETTINGS: AppSettings = {
  schemaVersion: SETTINGS_VERSION,
  theme: 'system',
  restoreLastView: true,
  language: 'en',
  generation: {
    imageModel: DEFAULT_IMAGE_MODEL,
    videoModel: null,
    size: 'auto',
    quality: 'auto',
    count: 1,
    format: 'png',
    background: 'auto',
    mode: 'chat',
    stream: true,
    partialImages: 2,
    extras: { compression: 100, moderation: 'auto', complexity: 'high' }
  },
  chat: {
    model: DEFAULT_CHAT_MODEL,
    reasoningEffort: 'default',
    systemInstructions: ''
  },
  spending: { askAboveUsd: 0.5, dailyCap: { enabled: false, usd: 5 } },
  advanced: { resumableChats: true },
  edits: { ...DEFAULT_EDIT_SETTINGS },
  pickers: { favorites: [], recent: [] },
  library: {
    folder: null,
    namePattern: DEFAULT_NAME_PATTERN,
    autoSave: true,
    metadata: 'sidecar',
    export: { metadata: 'sidecar', fields: [...DEFAULT_EXPORT_FIELDS] }
  },
  gallery: { ...DEFAULT_GALLERY_SETTINGS },
  data: { trashRetentionDays: 0 },
  onboarded: false
}

/** Facts about this run of the app, for the renderer. */
export interface AppInfo {
  version: string
  /** Fixtures mode: sample data and the fake OpenAI server; never the real API. */
  fixtures: boolean
  platform: string
  dataDir: string
  libraryDir: string
  logsDir: string
  /** Windows can encrypt saved keys (safeStorage). Without it no key is saved. */
  encryptionAvailable: boolean
  /** The API the app talks to (https://api.openai.com/v1, or the fake server in fixtures mode). */
  apiBase: string
  /** The fake second provider is on (tests and `--fixtures --fake-providers` only). */
  fakeProviders: boolean
}

export type KeyKind = 'api' | 'admin'

/** What the renderer may know about a saved key: never the key itself. */
export interface KeyInfo {
  kind: KeyKind
  /** e.g. `sk-proj-…a1B2`. */
  masked: string
  addedAt: number
}

export interface KeyStatus {
  encryptionAvailable: boolean
  api: KeyInfo | null
  admin: KeyInfo | null
  /** A key is saved but can't be decrypted on this PC (e.g. a copied profile). */
  unreadable: KeyKind[]
}

/** The last connection test. */
export interface ConnectionResult {
  ok: boolean
  at: number
  /** How many models the key can use. */
  modelCount?: number
  error?: { kind: string; title: string; message: string }
  /** The key changed while this test ran: the result is for the old key and must not be shown. */
  superseded?: boolean
}

export interface StorageUsage {
  dataBytes: number
  libraryBytes: number
  trashBytes: number
  thumbsBytes: number
}
