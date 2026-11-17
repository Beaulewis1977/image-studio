// Types shared by the main process, the preload script and the renderer.
// Pure types and constants: no Node, no DOM, no React.

export type ThemePref = 'light' | 'dark' | 'system'

/** How a message is sent: through a chat model with the image tool, or straight to the Images API. */
export type GenerationMode = 'chat' | 'direct'

export type ImageQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type ImageFormat = 'png' | 'webp' | 'jpeg' | 'gif' | 'svg'
export type ImageBackground = 'auto' | 'opaque' | 'transparent'
export type ImageModeration = 'auto' | 'low'
export type ImageComplexity = 'low' | 'medium' | 'high'
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type MetadataExport = 'none' | 'sidecar' | 'png-text'

/**
 * Options for a generated image. Settings → Generation defaults holds the
 * global ones; projects (Phase 5) and sessions (Phase 2) override them.
 */
export interface GenerationDefaults {
  /** An image model id from GET /v1/models (e.g. gpt-image-2.6-sunburst). */
  imageModel: string
  /** `auto`, a standard size (`1024x1024`) or a custom `WIDTHxHEIGHT` where the model allows it. */
  size: string
  quality: ImageQuality
  /** 1–10 images per request. */
  count: number
  format: ImageFormat
  /** 0–100, jpeg and webp only. */
  compression: number
  background: ImageBackground
  moderation: ImageModeration
  /** GPT-Image 2.5 / 2.6 only. Omitted from requests for other models. */
  complexity: ImageComplexity
  mode: GenerationMode
  /** Stream partial previews while an image is generated. */
  stream: boolean
  /** 0–3 partial previews (each costs extra output tokens). */
  partialImages: number
}

export interface ChatModelSettings {
  /** A chat model id from GET /v1/models (e.g. gpt-6.2-sol). */
  model: string
  /** `default` sends no reasoning.effort (the model's own default). */
  reasoningEffort: ReasoningEffort | 'default'
  /** Added to every chat-mode request (before project instructions). */
  systemInstructions: string
}

export interface LibrarySettings {
  /** Where images are saved. null: the default, Pictures\Image Studio. */
  folder: string | null
  /** File name pattern, e.g. `{project}/{date}_{title}_{n}`. The extension is added. */
  namePattern: string
  autoSave: boolean
  metadata: MetadataExport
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

export interface AppSettings {
  theme: ThemePref
  /** Open the screen that was shown when the app closed. */
  restoreLastView: boolean
  /** UI language. Only English for now. */
  language: 'en'
  generation: GenerationDefaults
  chat: ChatModelSettings
  library: LibrarySettings
  data: DataSettings
  /** The first-run setup was finished or skipped. */
  onboarded: boolean
  window?: WindowBounds
}

export const DEFAULT_IMAGE_MODEL = 'gpt-image-2.6-sunburst'
export const DEFAULT_CHAT_MODEL = 'gpt-6.2-sol'

export const DEFAULT_NAME_PATTERN = '{project}/{date}_{title}_{n}'

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  restoreLastView: true,
  language: 'en',
  generation: {
    imageModel: DEFAULT_IMAGE_MODEL,
    size: 'auto',
    quality: 'auto',
    count: 1,
    format: 'png',
    compression: 100,
    background: 'auto',
    moderation: 'auto',
    complexity: 'high',
    mode: 'chat',
    stream: true,
    partialImages: 2
  },
  chat: {
    model: DEFAULT_CHAT_MODEL,
    reasoningEffort: 'default',
    systemInstructions: ''
  },
  library: {
    folder: null,
    namePattern: DEFAULT_NAME_PATTERN,
    autoSave: true,
    metadata: 'sidecar'
  },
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
