// The provider interface's shared half: what every provider (OpenAI now;
// Gemini, Runway, Atlas Cloud, Microsoft Foundry and custom endpoints later)
// describes about itself and its models, in the same terms. The renderer only
// ever sees these types, never a provider's own (CLAUDE.md, Providers).
//
// Pure types and small helpers: no Node, no DOM, no provider names.
// The operations half (chat, images, jobs) is src/main/providers/types.ts.

export type ProviderId = string

/** A model at a provider: recorded on every message, image, job and cost line. */
export interface ModelRef {
  provider: ProviderId
  model: string
}

export function refKey(r: ModelRef): string {
  return `${r.provider}:${r.model}`
}

export function sameRef(a: ModelRef | null | undefined, b: ModelRef | null | undefined): boolean {
  return !!a && !!b && a.provider === b.provider && a.model === b.model
}

export type ModelKind = 'chat' | 'image' | 'video'

/** builtin: the company's own API. aggregator: passes requests on to other companies. custom: added by you. */
export type ProviderKind = 'builtin' | 'aggregator' | 'custom'

/** Requests go to another company (an aggregator's third-party models, a custom endpoint). */
export interface ThirdPartyInfo {
  /** Who receives the prompt and images ("Kuaishou (Kling) via Runway"). */
  vendor: string
  termsUrl?: string
  privacyUrl?: string
}

/** Where a provider's requests may go (the network allow-list is built from these). */
export interface ProviderHost {
  /** An origin: `https://api.example.com`. */
  origin: string
  /** fixed: from the provider's docs. user: entered in Settings (custom endpoints, Foundry). */
  source: 'fixed' | 'user'
}

/** What the renderer knows about a provider (never its keys). */
export interface ProviderSummary {
  id: ProviderId
  label: string
  kind: ProviderKind
  /** A key is saved (providers without one are hidden from the pickers). */
  hasKey: boolean
  thirdParty?: ThirdPartyInfo
  /** The models list failed (the cached one, if any, is shown). */
  error?: ErrorInfo
  refreshing?: boolean
  fetchedAt?: number
  /** A fake provider for tests and `--fixtures --fake-providers` (never in the packaged app). */
  testOnly?: boolean
  /** A custom endpoint you removed: its models' saved labels (by id), for old messages. */
  removed?: RemovedProvider
}

export interface RemovedProvider {
  labels: Record<string, string>
}

// ─── Options and capabilities ───────────────────────────────────────────

export type OptionValue = string | number | boolean

export interface OptionChoice {
  value: string
  label: string
  hint?: string
  /** May need preview access on the account. */
  preview?: boolean
  /**
   * Picking this value needs other options to have one of these values
   * (e.g. a transparent background needs PNG or WebP), and caps number
   * options (e.g. SVG makes one image).
   */
  requires?: Record<string, string[]>
  limits?: Record<string, number>
}

/** A provider-specific option the composer and Settings draw from its description. */
export type OptionSpec =
  | {
      id: string
      kind: 'choice'
      label: string
      help?: string
      choices: OptionChoice[]
      default: string
      /** Only shown (and sent) when another option has one of these values. */
      when?: Record<string, string[]>
      /** Why it can't be used with this model ("not confirmed in the docs"): shown, never sent. */
      unavailable?: string
      /**
       * Its value names another model of the same provider, used as this
       * (OpenAI's SVG author: a chat model); its default names none. The
       * availability check reads your saved value before it's coerced
       * (1.9.0, round 3 of the review).
       */
      namesModel?: 'chat' | 'image' | 'video'
    }
  | {
      id: string
      kind: 'number'
      label: string
      help?: string
      min: number
      max: number
      step?: number
      default: number
      when?: Record<string, string[]>
      /** Why it can't be used with this model ("not confirmed in the docs"): shown, never sent. */
      unavailable?: string
    }
  | {
      id: string
      kind: 'boolean'
      label: string
      help?: string
      default: boolean
      when?: Record<string, string[]>
      /** Why it can't be used with this model ("not confirmed in the docs"): shown, never sent. */
      unavailable?: string
    }

/** Custom `WIDTHxHEIGHT` sizes a model accepts. */
export interface CustomSizeRules {
  multipleOf: number
  maxEdge: number
  minPixels: number
  maxPixels: number
  /** Long edge / short edge. */
  maxAspect: number
  /** Sizes above this many pixels are marked experimental. */
  experimentalAbovePixels?: number
}

export interface SizeRules {
  /** Sizes offered as presets (`auto`, `1024x1024`, or aspect ratios like `16:9`). */
  presets: string[]
  custom?: CustomSizeRules
}

/** What an image model takes as an input image (edits and references). */
export interface ImageInputLimits {
  /** MIME types it accepts as inputs (anything else is sent as a PNG copy, after you OK it). */
  types: string[]
  /** The largest file per input image, in bytes. */
  maxBytes: number
  /** The most pixels the first image may have when a markup layer goes with it. */
  markupMaxPixels?: number
  /** A mask must have the same file format as the image it applies to. */
  maskSameFormat?: boolean
}

export interface ImageCaps {
  generate: boolean
  edit: boolean
  /** A painted mask says where to change (on the first input image). */
  mask: boolean
  /** A markup layer (a transparent PNG drawn over the first image) guides the edit. Never with a mask. */
  markup?: boolean
  /** Reference / input images per request (0: none). */
  maxInputImages: number
  /** Limits on input images (absent: the app's own conservative ones). */
  inputs?: ImageInputLimits
  /** Output formats that can't be used with a mask or markup (e.g. GIF). */
  noMaskFormats?: string[]
  /** Partial previews while generating (0: none). */
  maxPartialImages: number
  /** sync: one request answers. job: submit, check, download. */
  style: 'sync' | 'job'
  /** Quality values in order, worst to best ([] when the model has none). */
  qualities: string[]
  sizes: SizeRules
  formats: string[]
  backgrounds: string[]
  maxCount: number
  /** Formats that can't stream partial previews. */
  noPreviewFormats?: string[]
  /** Formats that only work for new images (no edits). */
  generateOnlyFormats?: string[]
  /** Formats with transparency. */
  alphaFormats?: string[]
  /** Formats that make one image per request. */
  singleImageFormats?: string[]
  /** Formats that may need preview access. */
  previewFormats?: string[]
  /** Formats the docs don't confirm for this model (shown as unavailable, never sent). */
  unconfirmedFormats?: string[]
  /** Formats the provider refused lately (not in `formats`): why, shown as unavailable. */
  refusedFormats?: Record<string, string>
  /** The model's own extra options (e.g. compression, moderation). */
  extras: OptionSpec[]
  /** Some of these details aren't confirmed by the provider's docs. */
  unconfirmed?: string[]
}

export interface ChatCaps {
  streaming: boolean
  /** The most output tokens one reply can have (the model's documented limit). */
  maxOutputTokens?: number
  /** The model can call the app's own tools (create/edit image, create video). */
  functionTools: boolean
  /** The model can look at images. */
  imageInput: boolean
  /** The model reads PDFs (Phase 11: OpenAI input_file, Gemini document). */
  pdfInput?: boolean
  /**
   * The most input tokens one request can have (the docs' figure, or the
   * context window where no input limit is given): a request with a PDF is
   * bounded by it (Phase 11).
   */
  maxInputTokens?: number
  /** Reasoning effort values the model accepts (absent: no effort setting). */
  efforts?: {
    values: string[]
    default: string
    /** The docs don't list them all (the provider learns from a refusal). */
    unconfirmed?: boolean
    /** The docs don't say which one is the default. */
    defaultUnconfirmed?: boolean
    /** Where they come from (a docs link). */
    source?: string
    /** Values the provider refused for this model, left out until they're tried again. */
    refused?: { value: string; until: number }[]
  }
  /**
   * The provider's own image tool, which this chat model can drive with the
   * same provider's image models (OpenAI: the Responses API image_generation
   * tool). Absent: images go through the app's own tools.
   */
  nativeImageTool?: { imageModels: string[] }
  /**
   * The provider's own hosted tools this chat model can use (they run at the
   * provider, e.g. OpenAI's web search or code sandbox). Types only for now:
   * every entry is absent until an add-on phase builds it (docs/future-addons.md,
   * Add-ons B), the same way the provider interface covered video before video.
   */
  hostedTools?: HostedTools
}

/** One hosted tool a chat model can use (absent: it can't). */
export interface HostedToolCaps {
  /** Where its details were checked (a docs link). */
  source?: string
}

export interface HostedTools {
  webSearch?: HostedToolCaps
  codeInterpreter?: HostedToolCaps
  hostedShell?: HostedToolCaps
  remoteMcp?: HostedToolCaps
}

export interface VideoCaps {
  /** Lengths in seconds. */
  durations: number[]
  /** The length used when none is chosen (else the first of `durations`). */
  defaultDuration?: number
  resolutions: string[]
  /**
   * The longest length at a resolution, where it's shorter than the longest
   * of `durations` (1.10.1: Omni's 1080p and 4K, as the real-data check
   * measured them). coerceVideoOptions applies it to every length.
   */
  longest?: Record<string, number>
  aspectRatios: string[]
  /** It makes sound (Gemini Omni: always; there's no switch). */
  audio: boolean
  imageToVideo: boolean
  /** Input images it takes (a start image or references; absent: 1 when imageToVideo). */
  maxInputImages?: number
  /** Limits on input images (types and size; absent: the app's own conservative ones). */
  inputs?: ImageInputLimits
  /**
   * With exactly two input images (they may be taken as a first and last
   * frame) it's at most this many seconds long (Omni: 10).
   */
  twoImageMaxDuration?: number
  extras: OptionSpec[]
  /** Some of these details aren't confirmed by the provider's docs. */
  unconfirmed?: string[]
}

export interface ModelInfo {
  ref: ModelRef
  label: string
  /** "What it's good at", one short line. */
  blurb: string
  chat?: ChatCaps
  image?: ImageCaps
  video?: VideoCaps
  /** In the provider's capability map (false: a new chat model, 1.9.0: no guessed options). */
  known: boolean
  /** You hid it in Settings (1.9.0): kept for labels and Unhide, never offered or used. */
  hidden?: boolean
  /** A dated snapshot of a model. */
  snapshot?: boolean
  /** Planned shutdown (YYYY-MM-DD). */
  shutdownDate?: string
  recommended?: boolean
  thirdParty?: ThirdPartyInfo
  /** A short price line for the picker ("≈ $0.05 / image · medium 1024²"). */
  priceHint?: string
}

/** Every model of every provider with a key, for the pickers. */
export interface Catalog {
  providers: ProviderSummary[]
  models: ModelInfo[]
  /**
   * Your hidden models as saved (1.9.0; by `provider:model`), whether or not
   * they're in `models`: the pickers and the phone match them by id.
   */
  hidden?: string[]
}

export function findModel(
  catalog: Catalog | null,
  ref: ModelRef | null | undefined
): ModelInfo | undefined {
  if (!catalog || !ref) return undefined
  return catalog.models.find((m) => sameRef(m.ref, ref))
}

// ─── Errors ─────────────────────────────────────────────────────────────

/** Every provider's errors map to these (CLAUDE.md, Providers → errors). */
export type ErrorKind =
  | 'invalid_key'
  | 'permission'
  | 'rate_limit'
  | 'credit_exhausted'
  | 'spend_limit'
  | 'quota'
  | 'moderation'
  | 'bad_request'
  | 'not_found'
  | 'model_retired'
  | 'overloaded'
  | 'server'
  | 'network'
  | 'timeout'
  | 'redirect'
  | 'cancelled'
  | 'blocked'
  | 'budget'
  | 'unknown'

export interface ErrorInfo {
  kind: ErrorKind | string
  status?: number
  code?: string
  /** A short title ("The key was rejected"). */
  title: string
  /** What happened and what to do. Never contains a key. */
  message: string
  /**
   * `message` holds the provider's own words, which may quote the prompt
   * (1.12.1): a tool, image or video card never keeps them (cardError).
   */
  quoted?: true
  /** A retry may work (after retryAfterMs when given). Billing and safety errors never retry. */
  retryable?: boolean
  retryAfterMs?: number
  /** Safety details from the provider, when it sent them. */
  moderation?: { stage?: string; categories?: string[] }
  /** The request field the provider objected to ("reasoning.effort"). */
  param?: string
  /** The request is over at the provider (it failed or was cancelled there): asking again for its result can't work. */
  terminal?: boolean
  /** The model refused one of the options it was sent (`option`: its id, `label`: its name). */
  optionRefused?: { model: string; option: string; label: string }
  /** The chat model refused this reasoning effort; `next` is the nearest one it allows. */
  effortRefused?: { model: string; effort: string; next: string }
  /** A page that helps (the provider's own: the billing page when the credit is used up). */
  link?: { label: string; url: string }
}

// ─── Pricing ────────────────────────────────────────────────────────────

/** What a provider charges for (CLAUDE.md, Providers → pricing units). */
export type PriceUnit =
  | 'input_token'
  | 'cached_input_token'
  | 'cache_write_token'
  | 'cache_write_long_token'
  | 'output_token'
  | 'image_input_token'
  | 'cached_image_input_token'
  | 'image_output_token'
  | 'image_text_input_token'
  | 'cached_image_text_input_token'
  /** Video output tokens (Gemini Omni bills a video as a set number of tokens per second). */
  | 'video_output_token'
  | 'image'
  | 'second'
  | 'megapixel'
  | 'credit'

export type CostCategory = 'chat' | 'image' | 'video'

/** Usage a provider reported (or the app estimated), in the provider's own units. */
export interface UsageLine {
  category: CostCategory
  model: ModelRef
  unit: PriceUnit
  quantity: number
  /** The request's input tokens (long-context prices depend on it). */
  contextTokens?: number
  /** The provider didn't report this: the app estimated it (shown as "estimate"). */
  estimated?: boolean
  /** A bound's line (boundLines in pricing.ts): priced at the most these tokens can cost. */
  atMost?: boolean
}

/** A usage line with its price: usd is null when the price isn't known. */
export interface CostLine extends UsageLine {
  usd: number | null
}

export interface Cost {
  lines: CostLine[]
  /** The sum of the known prices. */
  usd: number
  /** Some lines have no known price (shown as "unknown", never $0). */
  unknown: boolean
  /** An estimate (before sending, or from your earlier usage), not what the provider reported. */
  estimated?: boolean
}

export const ZERO_COST: Cost = { lines: [], usd: 0, unknown: false }
