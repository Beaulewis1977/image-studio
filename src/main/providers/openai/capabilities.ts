// What each OpenAI model can do (the OpenAI provider's capability map).
//
// GET /v1/models only lists model ids (with `created`, `owned_by` and a
// `shutdown_date`): it says nothing about capabilities. So the app keeps this
// map, keyed by the ids /v1/models returns, and only offers models that are
// both listed for the key AND known here. A chat model it doesn't know yet is
// offered only by a strict name rule (isNewChatModel, 1.9.0), as "New" with no
// guessed options; an image model it doesn't know is never offered.
//
// Checked against OpenAI's docs on 2026-11-18:
//   https://developers.openai.com/api/docs/models/all
//   https://developers.openai.com/api/docs/guides/image-generation
//   https://developers.openai.com/api/docs/guides/tools-image-generation
//   https://developers.openai.com/api/reference/resources/images/methods/generate
//   https://developers.openai.com/api/reference/resources/images/methods/edit
//   https://developers.openai.com/api/reference/resources/responses/methods/create
//   https://developers.openai.com/api/docs/guides/reasoning
//   https://developers.openai.com/api/docs/deprecations
// Where the docs disagree (2026-11-18), the entry says so in `unconfirmed`:
//  - GPT-Image 2.6 in the Responses image tool: the reference lists it (and
//    makes it the default); the tool guide lists only up to 2.5 (still so on
//    2026-12-15). The app sends 2.6; if OpenAI refuses it there, the request
//    ends (not charged) and says to pick 2.5 or use Direct mode (1.9.2: no
//    2.6 → 2.5 stand-in).
//  - GIF, SVG and complexity on 2.5: the guide names only 2.6 for them.
//  - SVG on edits: the guide says generations only; the edit reference lists it.
// Edits, masks, markup and inputs re-checked on 2026-11-19 (Phase 3):
//  - /v1/images/edits takes up to 16 images; each `image_url` (a base64 data
//    URL) is at most 20,971,520 characters, so about 15 MB of file.
//  - A mask: "same format and size" as the image, with an alpha channel, on
//    the first image; "entirely prompt-based"; not with GIF output. The docs'
//    example mask is transparent exactly where the image changes.
//  - Markup (a transparent PNG annotation layer): Image API only, first image
//    and layer at most 16,777,216 pixels, never with a mask. The guide names
//    2.5 and 2.6; the reference says "Supports GPT Image 2.5".
//  - input_fidelity: only gpt-image-1.5 (high, low) and gpt-image-1-mini (low);
//    omitted for gpt-image-2; not stated for 2.5, 2.6 or chatgpt-image-latest,
//    so it's never sent to them.
//  - Transparent backgrounds: the reference names 2.5 (and gpt-image-2 in
//    preview); the guide's output section, which covers Sunburst and Flare,
//    includes them. Offered on 2.6 too: a refusal is remembered and Retry
//    sends it without.
//  - Input file types for edits aren't stated; the vision guide lists PNG,
//    JPEG, WebP and non-animated GIF for model inputs. GIF goes as a PNG copy.
// Animated GIF output re-checked on 2026-11-21 (Phase 7):
//  - Only GPT-Image 2.6 Sunburst and Flare ("animated GIF output through the
//    Image API"): output_format "gif" on /v1/images/generations and /edits,
//    frame_count 2–16 (default 9), frame_duration_ms 20–2000 (default 200,
//    rounded to 10 ms). `size` is each frame's (auto, or multiples of 16);
//    frames × frame size × n must fit an unpublished pixel budget. No
//    streaming, partial images, masks or custom output_compression. The
//    reference: "Requires access to the GIF preview for the selected model."
//  - The Responses reference lists gif and the frame fields on the
//    image_generation tool too, but the guide documents GIF only through the
//    Image API, so Chat mode makes GIFs with the app's own image tool.
//  - Billing is per token; nothing says how frames count. The estimate
//    assumes each frame costs like one image of its size and quality.
// Update it when OpenAI adds or changes models.

import type { ImageBackground, ImageFormat, ImageQuality, ReasoningEffort } from '@shared/types'
import type { CustomSizeRules } from '@shared/providers/types'

export type { CustomSizeRules }
export type ImageComplexity = 'low' | 'medium' | 'high'

/** frame_count and frame_duration_ms for GIF output (the Images reference, 2026-11-21). */
export interface GifFrameRules {
  count: { min: number; max: number; default: number }
  durationMs: { min: number; max: number; step: number; default: number }
}

export const GIF_FRAMES: GifFrameRules = {
  count: { min: 2, max: 16, default: 9 },
  durationMs: { min: 20, max: 2000, step: 10, default: 200 }
}

export const CAPABILITIES_CHECKED = '2026-11-21'
export const CAPABILITIES_SOURCES = [
  'https://developers.openai.com/api/docs/models/all',
  'https://developers.openai.com/api/docs/guides/image-generation',
  'https://developers.openai.com/api/docs/guides/tools-image-generation',
  'https://developers.openai.com/api/docs/guides/images-vision',
  'https://developers.openai.com/api/reference/resources/images/methods/generate',
  'https://developers.openai.com/api/reference/resources/images/methods/edit',
  'https://developers.openai.com/api/reference/resources/images/methods/create_variation',
  'https://developers.openai.com/api/docs/guides/reasoning',
  'https://developers.openai.com/api/docs/guides/latest-model',
  'https://developers.openai.com/api/docs/deprecations'
]

/** The longest file one input image may be: a base64 data URL of at most 20,971,520 characters. */
export const MAX_INPUT_BYTES = Math.floor((20_971_520 - 64) / 4) * 3
/** The most pixels the first image and a markup layer may have. */
export const MARKUP_MAX_PIXELS = 16_777_216
/** Input types the app sends as they are (GIF goes as a PNG copy: edits don't list it). */
export const INPUT_TYPES = ['image/png', 'image/jpeg', 'image/webp']

/** The sizes every GPT Image model takes. */
export const STANDARD_SIZES = ['1024x1024', '1536x1024', '1024x1536'] as const

export interface ImageCapabilities {
  family: string
  label: string
  /** Short description for the picker. */
  blurb: string
  qualities: ImageQuality[]
  /** Custom sizes, when allowed. */
  customSize?: CustomSizeRules
  formats: ImageFormat[]
  backgrounds: ImageBackground[]
  /** Transparent backgrounds are a preview feature on this model. */
  transparentPreview?: boolean
  complexity?: ImageComplexity[]
  /** input_fidelity values (only where the docs list them); absent: the parameter is never sent. */
  inputFidelity?: ('low' | 'high')[]
  maxCount: number
  maxPartialImages: number
  maxInputImages: number
  mask: boolean
  /** Markup-guided edits (a transparent annotation layer). */
  markup: boolean
  /** Formats that may need extra access on the account (preview). */
  previewFormats?: ImageFormat[]
  /** Formats only for new images (no edits). */
  generateOnlyFormats?: ImageFormat[]
  /** Animated GIF output's frame options (only where the docs confirm GIF). */
  gifFrames?: GifFrameRules
  /** Details the docs don't confirm for this model (never sent: shown as unavailable). */
  unconfirmed?: string[]
  /** Formats the docs don't confirm for this model: not offered (shown as unavailable). */
  unconfirmedFormats?: ImageFormat[]
  /**
   * Usable in the Responses API image tool. 'unconfirmed': the docs disagree,
   * so the app sends it, and a refusal ends the request (not charged).
   */
  inTool: boolean | 'unconfirmed'
  /** Planned shutdown (also read from /v1/models when it says so). */
  shutdownDate?: string
  recommended?: boolean
}

const SUNBURST_FLARE_SIZE: CustomSizeRules = {
  multipleOf: 16,
  maxEdge: 3840,
  minPixels: 655_360,
  maxPixels: 8_294_400,
  maxAspect: 3
}

const NEW_GEN: Omit<ImageCapabilities, 'family' | 'label' | 'blurb'> = {
  qualities: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
  customSize: SUNBURST_FLARE_SIZE,
  formats: ['png', 'webp', 'jpeg', 'gif', 'svg'],
  previewFormats: ['gif', 'svg'],
  generateOnlyFormats: ['svg'],
  gifFrames: GIF_FRAMES,
  backgrounds: ['auto', 'opaque', 'transparent'],
  complexity: ['low', 'medium', 'high'],
  maxCount: 10,
  maxPartialImages: 3,
  maxInputImages: 16,
  mask: true,
  markup: true,
  inTool: true
}

const OLD_GEN: Omit<ImageCapabilities, 'family' | 'label' | 'blurb'> = {
  qualities: ['auto', 'low', 'medium', 'high'],
  formats: ['png', 'webp', 'jpeg'],
  backgrounds: ['auto', 'opaque', 'transparent'],
  maxCount: 10,
  maxPartialImages: 3,
  maxInputImages: 16,
  mask: true,
  markup: false,
  inTool: true
}

/**
 * The image guide names only GPT-Image 2.6 for GIF, SVG and complexity
 * (2026-11-18): on 2.5 they're never sent (shown as "not confirmed in the docs").
 */
const NOT_CONFIRMED_ON_25: Pick<
  ImageCapabilities,
  | 'formats'
  | 'previewFormats'
  | 'generateOnlyFormats'
  | 'gifFrames'
  | 'unconfirmed'
  | 'unconfirmedFormats'
> = {
  formats: ['png', 'webp', 'jpeg'],
  previewFormats: [],
  generateOnlyFormats: [],
  gifFrames: undefined,
  unconfirmed: ['GIF output', 'SVG output', 'complexity'],
  unconfirmedFormats: ['gif', 'svg']
}

/** This model has this complexity level, confirmed in the docs (only then is it sent). */
export function complexityConfirmed(model: string, level: string): boolean {
  const c = imageCapabilities(model)
  return !!c?.complexity?.includes(level as never) && !c.unconfirmed?.includes('complexity')
}

/** This model takes this input_fidelity value, per the docs (only then is it sent). */
export function fidelityConfirmed(model: string, value: string): boolean {
  return !!imageCapabilities(model)?.inputFidelity?.includes(value as never)
}

/** Image model families, most preferred first. A dated snapshot (`…-2026-09-08`) belongs to its family. */
export const IMAGE_FAMILIES: ImageCapabilities[] = [
  {
    ...NEW_GEN,
    family: 'gpt-image-2.6-sunburst',
    label: 'GPT-Image 2.6 Sunburst',
    blurb: 'Best quality, for detailed work',
    recommended: true,
    inTool: 'unconfirmed'
  },
  {
    ...NEW_GEN,
    family: 'gpt-image-2.6-flare',
    label: 'GPT-Image 2.6 Flare',
    blurb: 'Fast, for quick iterations',
    inTool: 'unconfirmed'
  },
  {
    ...NEW_GEN,
    customSize: { ...SUNBURST_FLARE_SIZE, experimentalAbovePixels: 2560 * 1440 },
    family: 'gpt-image-2.5-sunburst',
    label: 'GPT-Image 2.5 Sunburst',
    blurb: 'Previous generation, detailed',
    ...NOT_CONFIRMED_ON_25
  },
  {
    ...NEW_GEN,
    customSize: { ...SUNBURST_FLARE_SIZE, experimentalAbovePixels: 2560 * 1440 },
    family: 'gpt-image-2.5-flare',
    label: 'GPT-Image 2.5 Flare',
    blurb: 'Previous generation, fast',
    ...NOT_CONFIRMED_ON_25
  },
  {
    ...OLD_GEN,
    family: 'gpt-image-2',
    label: 'GPT-Image 2',
    blurb: 'Deprecated',
    transparentPreview: true,
    shutdownDate: '2027-02-10'
  },
  {
    ...OLD_GEN,
    family: 'gpt-image-1.5',
    label: 'GPT Image 1.5',
    blurb: 'Deprecated',
    inputFidelity: ['low', 'high'],
    shutdownDate: '2026-12-01'
  },
  {
    ...OLD_GEN,
    family: 'chatgpt-image-latest',
    label: 'chatgpt-image-latest',
    blurb: 'Deprecated',
    // The docs list input_fidelity only for gpt-image-1.5 and gpt-image-1-mini
    // (checked 2026-11-19): never sent here.
    shutdownDate: '2026-12-01'
  },
  {
    ...OLD_GEN,
    family: 'gpt-image-1-mini',
    label: 'GPT Image 1 mini',
    blurb: 'Deprecated, low cost',
    inputFidelity: ['low'],
    shutdownDate: '2026-12-01'
  }
]

/** Models that are already shut down: never offered even if a key still lists them. */
export const SHUT_DOWN_MODELS: Record<string, string> = {
  'gpt-image-1': '2026-10-23',
  'dall-e-2': '2026-05-12',
  'dall-e-3': '2026-05-12'
}

export interface ChatCapabilities {
  family: string
  label: string
  blurb: string
  /** reasoning.effort values the model accepts (from its own model page). */
  efforts: ReasoningEffort[]
  /** The default effort (what the model uses when the request sets none). */
  defaultEffort: ReasoningEffort
  /** Where the efforts and default come from (checked EFFORTS_CHECKED). */
  effortsSource: string
  /** The model can call the image_generation tool in the Responses API. */
  imageTool: boolean
  /** false: its page doesn't list streaming (the app sends it in the background and checks until it's done). */
  streaming?: false
  /** "N max output tokens" on its page (128,000 unless it says otherwise). */
  maxOutputTokens?: number
  shutdownDate?: string
  recommended?: boolean
  /**
   * The docs don't list this model's efforts: only what's documented as
   * rejected is left out. If the API refuses one, the app remembers that for
   * a week and offers the nearest allowed value (effort-memory.ts).
   */
  effortsUnconfirmed?: boolean
  /** The docs don't say which effort is the default (the picker just says "Default"). */
  defaultUnconfirmed?: boolean
}

// Each model's efforts and default, from its own page in OpenAI's docs and the
// reasoning guide, checked on EFFORTS_CHECKED:
//   https://developers.openai.com/api/docs/models/<model id>
//   https://developers.openai.com/api/docs/guides/reasoning#reasoning-effort
//   https://developers.openai.com/api/docs/guides/latest-model
// The Responses reference lists every value the API knows: none, minimal,
// low, medium, high, xhigh, max; which ones a model accepts is per model.
export const EFFORTS_CHECKED = '2026-11-18'
const page = (id: string): string => `https://developers.openai.com/api/docs/models/${id}`

// "none, low, medium (default), high, xhigh, and max" (GPT-6 Luna / Sol, GPT-6.1 Terra, GPT-5.6).
const NONE_TO_MAX: ReasoningEffort[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
// "low, medium (default), high, xhigh, and max" (GPT-6.1 Sol; GPT-6 Astra without a stated default).
const LOW_TO_MAX: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']
// "none, low, medium, high and xhigh" (GPT-5.5, 5.4, 5.4 mini, 5.2).
const NONE_TO_XHIGH: ReasoningEffort[] = ['none', 'low', 'medium', 'high', 'xhigh']
// Pro models: "medium, high and xhigh".
const PRO: ReasoningEffort[] = ['medium', 'high', 'xhigh']
// GPT-5: "minimal, low, medium, and high".
const GPT5: ReasoningEffort[] = ['minimal', 'low', 'medium', 'high']

export const CHAT_FAMILIES: ChatCapabilities[] = [
  {
    family: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    blurb: 'Balanced, everyday work',
    // The page says only that `none` is rejected; the model guidance says to
    // use `low` instead of `none` or `minimal`, and to start with `medium`.
    efforts: LOW_TO_MAX,
    defaultEffort: 'medium',
    effortsSource: page('gpt-6.2-sol'),
    imageTool: true,
    recommended: true,
    effortsUnconfirmed: true,
    defaultUnconfirmed: true
  },
  {
    family: 'gpt-6.2-astra',
    label: 'GPT-6.2 Astra',
    blurb: 'Most capable, hardest prompts',
    // As GPT-6.2 Sol: only `none` is documented as rejected.
    efforts: LOW_TO_MAX,
    defaultEffort: 'medium',
    effortsSource: page('gpt-6.2-astra'),
    imageTool: true,
    effortsUnconfirmed: true,
    defaultUnconfirmed: true
  },
  {
    family: 'gpt-6.1-terra',
    label: 'GPT-6.1 Terra',
    blurb: 'Fast and efficient',
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
    effortsSource: page('gpt-6.1-terra'),
    imageTool: true
  },
  {
    family: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    blurb: 'Lowest cost',
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
    effortsSource: page('gpt-6-luna'),
    imageTool: true
  },
  {
    family: 'gpt-6.1-sol',
    label: 'GPT-6.1 Sol',
    blurb: 'Previous generation',
    efforts: LOW_TO_MAX,
    defaultEffort: 'medium',
    effortsSource: page('gpt-6.1-sol'),
    imageTool: true
  },
  {
    family: 'gpt-6-astra',
    label: 'GPT-6 Astra',
    blurb: 'Previous generation',
    // The page lists the values but not the default.
    efforts: LOW_TO_MAX,
    defaultEffort: 'medium',
    effortsSource: page('gpt-6-astra'),
    imageTool: true,
    defaultUnconfirmed: true
  },
  {
    family: 'gpt-6-sol',
    label: 'GPT-6 Sol',
    blurb: 'Previous generation',
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
    effortsSource: page('gpt-6-sol'),
    imageTool: true
  },
  ...(
    [
      ['gpt-5.6-sol', 'GPT-5.6 Sol'],
      ['gpt-5.6-terra', 'GPT-5.6 Terra'],
      ['gpt-5.6-luna', 'GPT-5.6 Luna']
    ] as const
  ).map(([family, label]): ChatCapabilities => ({
    family,
    label,
    blurb: 'Older model',
    efforts: NONE_TO_MAX,
    defaultEffort: 'medium',
    effortsSource: page(family),
    imageTool: true
  })),
  {
    family: 'gpt-5.5',
    label: 'GPT-5.5',
    blurb: 'Older model',
    efforts: NONE_TO_XHIGH,
    defaultEffort: 'medium',
    effortsSource: page('gpt-5.5'),
    imageTool: true
  },
  {
    family: 'gpt-5.5-pro',
    label: 'GPT-5.5 Pro',
    blurb: 'Slower, more precise answers (can take minutes)',
    efforts: PRO,
    defaultEffort: 'high',
    effortsSource: page('gpt-5.5-pro'),
    imageTool: true,
    // Its page doesn't list streaming among its features (2026-11-18): the
    // reply comes whole, once it's done.
    streaming: false
  },
  ...(
    [
      ['gpt-5.4', 'GPT-5.4'],
      ['gpt-5.4-mini', 'GPT-5.4 mini'],
      ['gpt-5.2', 'GPT-5.2']
    ] as const
  ).map(([family, label]): ChatCapabilities => ({
    family,
    label,
    blurb: 'Older model',
    efforts: NONE_TO_XHIGH,
    defaultEffort: 'none',
    effortsSource: page(family),
    imageTool: true
  })),
  {
    family: 'gpt-5.4-pro',
    label: 'GPT-5.4 Pro',
    blurb: 'Older Pro model (can take minutes)',
    efforts: PRO,
    defaultEffort: 'medium',
    effortsSource: page('gpt-5.4-pro'),
    imageTool: true
  },
  {
    family: 'gpt-5.2-pro',
    label: 'GPT-5.2 Pro',
    blurb: 'Older Pro model (can take minutes)',
    // The page lists the values but not the default.
    efforts: PRO,
    defaultEffort: 'medium',
    effortsSource: page('gpt-5.2-pro'),
    imageTool: true,
    defaultUnconfirmed: true
  },
  {
    family: 'gpt-5',
    label: 'GPT-5',
    blurb: 'Deprecated',
    // The page lists the values but not the default.
    efforts: GPT5,
    defaultEffort: 'medium',
    effortsSource: page('gpt-5'),
    defaultUnconfirmed: true,
    // Not in the image tool guide's list of supported models (2026-11-18).
    imageTool: false,
    shutdownDate: '2026-12-11'
  },
  {
    family: 'gpt-5-mini',
    label: 'GPT-5 mini',
    blurb: 'Deprecated',
    // Its page doesn't list efforts: GPT-5's values are offered.
    efforts: GPT5,
    defaultEffort: 'medium',
    effortsSource: page('gpt-5-mini'),
    effortsUnconfirmed: true,
    defaultUnconfirmed: true,
    // Not in the image tool guide's list of supported models (2026-11-18).
    imageTool: false,
    shutdownDate: '2026-12-11'
  },
  {
    family: 'gpt-5-pro',
    label: 'GPT-5 Pro',
    blurb: 'Deprecated Pro model (can take minutes)',
    // "defaults to (and only supports) reasoning.effort: high".
    efforts: ['high'],
    defaultEffort: 'high',
    effortsSource: page('gpt-5-pro'),
    maxOutputTokens: 272_000,
    // Not in the image tool guide's list of supported models (2026-11-18).
    imageTool: false,
    shutdownDate: '2026-12-11'
  }
]

/**
 * The most input tokens one request can have (Phase 11: a request with a PDF
 * is bounded by it), from each model's page, checked 2026-11-30: "Maximum
 * input tokens" where the page gives it, otherwise its context window (the
 * input can't be more). Every chat model's page lists input modalities
 * "text, image", so each reads PDFs ("PDF parsing … requires a model that
 * accepts image inputs": guides/file-inputs).
 */
const INPUT_LIMITS: [RegExp, number][] = [
  [/^gpt-(5\.6|6)(\.\d+)?-/, 922_000],
  [/^gpt-(5|5-mini|5\.4-mini)$/, 272_000],
  [/^gpt-(5-pro|5\.2|5\.2-pro)$/, 400_000],
  [/^gpt-5\.(4|5)(-pro)?$/, 1_050_000]
]

export function maxInputTokens(id: string): number | undefined {
  const f = familyOf(id)
  return INPUT_LIMITS.find(([re]) => re.test(f))?.[1]
}

/** Every chat model's page lists 128,000 max output tokens, except GPT-5 Pro's (272,000). */
export const DEFAULT_MAX_OUTPUT_TOKENS = 128_000

/** A dated snapshot id (`gpt-image-2.5-sunburst-2026-09-08`) → its family id. */
export function familyOf(id: string): string {
  return id.replace(/-\d{4}-\d{2}-\d{2}$/, '')
}

export function imageCapabilities(id: string): ImageCapabilities | undefined {
  const f = familyOf(id)
  return IMAGE_FAMILIES.find((c) => c.family === f)
}

export function chatCapabilities(id: string): ChatCapabilities | undefined {
  const f = familyOf(id)
  return CHAT_FAMILIES.find((c) => c.family === f)
}

/**
 * Words after the version that make a `gpt-…` id something other than an
 * everyday chat model: never offered as a new one.
 */
const NOT_CHAT_WORDS = new Set([
  // OpenAI's pro models (background only, minutes per reply): not offered as new.
  'pro',
  // Every category the plan leaves out (round 1 of review, P2 #13): any part
  // of the id that's one of these excludes it.
  'embedding',
  'embeddings',
  'moderation',
  'tts',
  'transcribe',
  'transcription',
  'audio',
  'realtime',
  'live',
  'translate',
  'image',
  'video',
  'music',
  'lyria',
  'gemma',
  'robotics',
  'computer',
  'search',
  'codex',
  'preview',
  'exp',
  'experimental',
  'latest',
  'healthcare',
  'law',
  'cyber',
  'rosalind',
  'whisper',
  'oss',
  'omni',
  'native',
  'instruct',
  'chat'
])

/**
 * A chat model this map doesn't know yet (1.9.0, the Model manager; approved
 * 2026-12-13). OpenAI's models list says nothing about what a model does (it
 * has only id, created, object, owned_by and shutdown_date:
 * https://developers.openai.com/api/reference/resources/models/methods/list,
 * checked 2026-12-12), so this is a strict name rule, not a guess about
 * options: `gpt-<version>`, at most one word, maybe a date (gpt-7,
 * gpt-6.3-astra, gpt-6.3-astra-2026-12-01), with no shutdown date announced (a
 * retiring model isn't new). Configurations (…-healthcare), pro, codex, audio,
 * realtime and the like, fine-tunes (ft:…) and image models never pass. Such a
 * model gets only what every Responses model takes (no effort, no built-in
 * image tool, no PDFs): see src/shared/new-models.ts.
 */
export function isNewChatModel(id: string, shutdownDate?: string | null): boolean {
  if (shutdownDate) return false
  if (chatCapabilities(id) || imageCapabilities(id)) return false
  if (id in SHUT_DOWN_MODELS || familyOf(id) in SHUT_DOWN_MODELS) return false
  if (!/^gpt-\d+(?:\.\d+)?(?:-[a-z]+)?(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) return false
  return !id.split('-').some((part) => NOT_CHAT_WORDS.has(part))
}
