// Types shared by the main process, the preload script and the renderer.
// Pure types and constants: no Node, no DOM, no React.

import type { PrintSize } from './print'
import { DEFAULT_ANIMATION, type AnimationSettings } from './recipe'
import type { ModelRef, OptionValue } from './providers/types'
import type { PriceOverride } from './pricing'
import type { NewModel } from './new-models'
import { DEFAULT_EDIT_SETTINGS, type EditSettings } from './edits'
import {
  DEFAULT_EXPORT_FIELDS,
  DEFAULT_GALLERY_SETTINGS,
  type ExportField,
  type GallerySettings
} from './gallery'
import { DEFAULT_PHONE, type PhoneSettings } from './phone'

export type ThemePref = 'light' | 'dark' | 'system'

/**
 * How a message is sent: through a chat model with the image tool (chat),
 * straight to the Images API (direct), or a text chat with no tools at all
 * (general, Phase 11).
 */
export type GenerationMode = 'chat' | 'direct' | 'general'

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
  /** The video model's options (Phase 9b); each model takes only what its capability map allows. */
  video: VideoOptionValues
}

/**
 * A video's options (Phase 9b): its length (always sent, so the estimate is
 * the price), resolution and aspect ratio. A model that doesn't have a value
 * gets the nearest one it has.
 */
export interface VideoOptionValues {
  /** Seconds. */
  duration: number
  /** e.g. `720p`. */
  resolution: string
  /** e.g. `16:9`. */
  aspectRatio: string
}

/** Phase 9b's defaults (approved 2026-11-28): 5 s, 720p, 16:9. */
export const DEFAULT_VIDEO_OPTIONS: VideoOptionValues = {
  duration: 5,
  resolution: '720p',
  aspectRatio: '16:9'
}

export interface ChatModelSettings {
  /** The chat model (any provider). */
  model: ModelRef
  /** `default` sends no effort (the model's own default). */
  reasoningEffort: string
  /** Added to every chat-mode request (before project instructions). */
  systemInstructions: string
}

/** A monthly budget (Phase 5). */
export interface BudgetLimit {
  enabled: boolean
  usd: number
  /**
   * Off: going over only warns. On: anything that would go over is blocked,
   * unless you confirm that request on the PC ("Send anyway"); a request from
   * the phone waits for that OK on the PC.
   */
  hardStop: boolean
}

/** What a provider's credit pays for, by kind of spend. */
export interface CreditCovers {
  chat: boolean
  image: boolean
  video: boolean
}

/**
 * A provider's prepaid credit (Phase 5; OpenAI: the API credit that comes
 * with a ChatGPT Pro plan). It renews each billing period and never rolls over.
 */
export interface CreditSettings {
  enabled: boolean
  /** The credit each period (USD). */
  monthlyUsd: number
  /** The day of the month it renews (1-31; a shorter month renews on its last day). */
  renewalDay: number
  /**
   * The balance you entered, and when (the first, prorated period; or "Match
   * my balance"). `openaiDayUsd`: what OpenAI's Costs API had reported for that
   * UTC day when you entered it, so that part of the day isn't counted again.
   */
  balance: { usd: number; at: number; openaiDayUsd?: number } | null
  /**
   * You've added paid credits or turned on auto-recharge: past the credit,
   * requests go on and are billed to your card. Off (the default): they fail
   * at the provider once the credit is used up.
   */
  paidFallback: boolean
  covers: CreditCovers
  /**
   * Unused credit carries over to the next period (Google: each monthly
   * grant lasts 12 months). Off (OpenAI's credit): it never rolls over.
   */
  rollsOver: boolean
}

/** One provider's budget and credit. */
export interface ProviderSpending {
  budget: BudgetLimit
  credit: CreditSettings
  /**
   * OpenAI: the API project Image Studio's key belongs to (`proj_...`), to read
   * Image Studio's own spend from the Costs API. null: not set.
   */
  costsProjectId: string | null
  /**
   * Your own prices (Settings → Billing & budget → Price table), used
   * instead of the bundled ones they name (Phase 8; none by default).
   */
  priceOverrides: PriceOverride[]
}

/** The spending gate (Phase 2) with monthly budgets and credits (Phase 5). */
export interface SpendingSettings {
  /** Ask before sending anything estimated above this (USD). Every message shows its estimate. */
  askAboveUsd: number
  /** A hard stop for the day (your calendar day). Off by default; it can't be confirmed past. */
  dailyCap: { enabled: boolean; usd: number }
  /** The time zone for days, months and renewals (IANA, e.g. America/Chicago). null: the PC's. */
  timeZone: string | null
  /** Warn when a budget reaches these shares (%), e.g. [75, 90]. */
  warnAt: number[]
  /** All providers together, per calendar month. */
  overall: BudgetLimit
  /**
   * Video from every provider, per calendar month (Phase 9b): on top of the
   * overall and provider budgets. Video isn't counted or blocked by the daily
   * cap; this is its stop (on by default, $5, hard stop).
   */
  video: BudgetLimit
  /**
   * Batch from spreadsheet (Phase 15), per calendar month: on top of the
   * OpenAI and overall budgets (it counts toward both). Never counted or
   * blocked by the daily cap; this is its stop (on by default, $25, hard
   * stop, no override).
   */
  batch: BudgetLimit
  /**
   * Per provider (by id). Its budget follows its credit's period when the
   * credit is on, else the calendar month.
   */
  providers: Record<string, ProviderSpending>
}

export const DEFAULT_CREDIT: CreditSettings = {
  enabled: false,
  monthlyUsd: 100,
  renewalDay: 1,
  balance: null,
  paidFallback: false,
  covers: { chat: true, image: true, video: true },
  rollsOver: false
}

export const DEFAULT_PROVIDER_SPENDING: ProviderSpending = {
  budget: { enabled: false, usd: 100, hardStop: false },
  credit: DEFAULT_CREDIT,
  costsProjectId: null,
  priceOverrides: []
}

/**
 * Google's (Phase 9a), off until you turn it on: the Google AI Pro plan's $10
 * a month of Developer Program credit, whose grants last 12 months (so it
 * carries over); past it, your Prepay balance (billed to your card).
 */
export const DEFAULT_GOOGLE_SPENDING: ProviderSpending = {
  ...DEFAULT_PROVIDER_SPENDING,
  credit: { ...DEFAULT_CREDIT, monthlyUsd: 10, rollsOver: true, paidFallback: true }
}

/** The video budget's default (Phase 9b, approved 2026-11-28): on, $5 a month, hard stop. */
export const DEFAULT_VIDEO_BUDGET: BudgetLimit = { enabled: true, usd: 5, hardStop: true }

/** The batch budget's default (Phase 15, approved 2026-12-04): on, $25 a month, hard stop. */
export const DEFAULT_BATCH_BUDGET: BudgetLimit = { enabled: true, usd: 25, hardStop: true }

/** A provider's spending settings (the defaults for one not set up yet). */
export function providerSpending(s: SpendingSettings, provider: string): ProviderSpending {
  return s.providers[provider] ?? DEFAULT_PROVIDER_SPENDING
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

export const SETTINGS_VERSION = 5

export interface AppSettings {
  /**
   * 2 since Phase 2 (models became provider + model), 3 since Phase 5 (budgets
   * and credits), 4 since Phase 6 (the phone companion), 5 since Phase 7
   * (conversion defaults). A copy of the old file is kept at each upgrade.
   */
  schemaVersion: number
  theme: ThemePref
  /** Open the screen that was shown when the app closed. */
  restoreLastView: boolean
  /** Open when you sign in to Windows (off by default; Phase 8). */
  openAtLogin: boolean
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
  /** Settings → Phone & remote (Phase 6). Off by default. */
  phone: PhoneSettings
  /** Settings → Video & animation: conversion defaults (Phase 7). */
  animation: AnimationSettings
  /** Settings → Skills (Phase 14a): the skills turned off (built-ins are on until you turn them off). */
  skills: { off: string[] }
  /**
   * Print sizes (Phase 14c): yours (starters only from their button). The
   * folder Save for print last used is kept by the main process only.
   */
  print: { sizes: PrintSize[] }
  /**
   * The Model manager (1.9.0): what you entered for new chat models (by
   * `provider:model`; src/shared/new-models.ts).
   */
  models: {
    added: Record<string, NewModel>
    /** Models you hid (by `provider:model`): never offered, never deleted; Unhide any time. */
    hidden: string[]
  }
  /** Settings → Batch (Phase 15): the main folder batch jobs get their folders in (null: not chosen). */
  batch: {
    folder: string | null
    /** Its real path when it was chosen (a job is made only while it's the same). */
    real?: string | null
  }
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
  openAtLogin: false,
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
    extras: { compression: 100, moderation: 'auto', complexity: 'high' },
    video: { ...DEFAULT_VIDEO_OPTIONS }
  },
  chat: {
    model: DEFAULT_CHAT_MODEL,
    reasoningEffort: 'default',
    systemInstructions: ''
  },
  spending: {
    askAboveUsd: 0.5,
    dailyCap: { enabled: false, usd: 5 },
    timeZone: null,
    warnAt: [75, 90],
    overall: { enabled: false, usd: 100, hardStop: false },
    video: { ...DEFAULT_VIDEO_BUDGET },
    batch: { ...DEFAULT_BATCH_BUDGET },
    providers: {
      openai: DEFAULT_PROVIDER_SPENDING,
      google: DEFAULT_GOOGLE_SPENDING,
      anthropic: DEFAULT_PROVIDER_SPENDING
    }
  },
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
  phone: { ...DEFAULT_PHONE },
  animation: { ...DEFAULT_ANIMATION },
  skills: { off: [] },
  print: { sizes: [] },
  models: { added: {}, hidden: [] },
  batch: { folder: null },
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
  /** This start finished importing a backup: the earlier data's folder (beside the data folder). */
  imported?: { keptAs: string; phoneTurnedOff?: boolean }
}

export type KeyKind = 'api' | 'admin'

/** What the renderer may know about a saved key: never the key itself. */
export interface KeyInfo {
  kind: KeyKind
  /** e.g. `sk-proj-…a1B2`. */
  masked: string
  addedAt: number
}

/** One of a provider's saved keys, as the renderer sees it (never the key itself). */
export interface NamedKeyInfo {
  id: string
  /** Your name for it ("Personal", "Key 1"). */
  name: string
  /** e.g. `sk-proj-…a1B2`, `AIza…a1B2`. */
  masked: string
  addedAt: number
  /** Saved, but it can't be decrypted on this PC. */
  unreadable?: boolean
}

/** A provider's saved keys and which one is in use. */
export interface ProviderKeyStatus {
  keys: NamedKeyInfo[]
  /** The id of the key in use (null: none). */
  active: string | null
}

export interface KeyStatus {
  encryptionAvailable: boolean
  /** OpenAI's key in use. */
  api: KeyInfo | null
  /** OpenAI's Admin key. */
  admin: KeyInfo | null
  /** OpenAI's key in use or Admin key is saved but can't be decrypted on this PC (e.g. a copied profile). */
  unreadable: KeyKind[]
  /** Every provider's saved keys (Settings → Providers & accounts). */
  providers: Record<string, ProviderKeyStatus>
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
