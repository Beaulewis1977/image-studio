// What each OpenAI model can do (the OpenAI provider's capability map).
//
// GET /v1/models only lists model ids (with `created`, `owned_by` and a
// `shutdown_date`): it says nothing about capabilities. So the app keeps this
// map, keyed by the ids /v1/models returns, and only offers models that are
// both listed for the key AND known here (or recognisably part of a known
// family, offered with a "not fully known" note).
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
//    makes it the default); the tool guide lists only up to 2.5. The app tries
//    2.6 and falls back to 2.5 Sunburst if the API refuses it (see
//    tool-fallback.ts), re-checking at most weekly.
//  - GIF, SVG and complexity on 2.5: the guide names only 2.6 for them.
//  - SVG on edits: the guide says generations only; the edit reference lists it.
// Update it when OpenAI adds or changes models.

import type { ImageBackground, ImageFormat, ImageQuality, ReasoningEffort } from '@shared/types'
import type { CustomSizeRules } from '@shared/providers/types'

export type { CustomSizeRules }
export type ImageComplexity = 'low' | 'medium' | 'high'

export const CAPABILITIES_CHECKED = '2026-11-18'
export const CAPABILITIES_SOURCES = [
  'https://developers.openai.com/api/docs/models/all',
  'https://developers.openai.com/api/docs/guides/image-generation',
  'https://developers.openai.com/api/docs/guides/tools-image-generation',
  'https://developers.openai.com/api/docs/guides/reasoning',
  'https://developers.openai.com/api/docs/deprecations'
]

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
  /** input_fidelity values; absent: the parameter must be omitted. */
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
  /** Details the docs don't confirm for this model. */
  unconfirmed?: string[]
  /**
   * Usable in the Responses API image tool. 'unconfirmed': the docs disagree,
   * so the app tries it and falls back when refused.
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
    unconfirmed: ['GIF output', 'SVG output', 'complexity']
  },
  {
    ...NEW_GEN,
    customSize: { ...SUNBURST_FLARE_SIZE, experimentalAbovePixels: 2560 * 1440 },
    family: 'gpt-image-2.5-flare',
    label: 'GPT-Image 2.5 Flare',
    blurb: 'Previous generation, fast',
    unconfirmed: ['GIF output', 'SVG output', 'complexity']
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
    inputFidelity: ['low', 'high'],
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
  /** reasoning.effort values the model accepts. */
  efforts: ReasoningEffort[]
  /** The documented default effort. */
  defaultEffort: ReasoningEffort
  /** The model can call the image_generation tool in the Responses API. */
  imageTool: boolean
  shutdownDate?: string
  recommended?: boolean
  /**
   * The effort list isn't spelled out per model in the docs: only what's
   * documented as rejected is left out. The app learns from a 400 (Phase 2).
   */
  effortsUnconfirmed?: boolean
}

// The reasoning guide: GPT-6.2 Astra and Sol reject `none`; values are
// "model-dependent and can include none, minimal, low, medium, high, xhigh, max".
const NO_NONE: ReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const COMMON: ReasoningEffort[] = ['low', 'medium', 'high']

export const CHAT_FAMILIES: ChatCapabilities[] = [
  {
    family: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    blurb: 'Balanced, everyday work',
    efforts: NO_NONE,
    defaultEffort: 'medium',
    imageTool: true,
    recommended: true,
    effortsUnconfirmed: true
  },
  {
    family: 'gpt-6.2-astra',
    label: 'GPT-6.2 Astra',
    blurb: 'Most capable, hardest prompts',
    efforts: NO_NONE,
    defaultEffort: 'medium',
    imageTool: true,
    effortsUnconfirmed: true
  },
  {
    family: 'gpt-6.1-terra',
    label: 'GPT-6.1 Terra',
    blurb: 'Fast and efficient',
    efforts: COMMON,
    defaultEffort: 'medium',
    imageTool: true,
    effortsUnconfirmed: true
  },
  {
    family: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    blurb: 'Lowest cost',
    efforts: COMMON,
    defaultEffort: 'medium',
    imageTool: true,
    effortsUnconfirmed: true
  },
  {
    family: 'gpt-6.1-sol',
    label: 'GPT-6.1 Sol',
    blurb: 'Previous generation',
    // Documented: no `none` or `minimal`, default `medium`.
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    imageTool: true,
    effortsUnconfirmed: true
  },
  {
    family: 'gpt-6-astra',
    label: 'GPT-6 Astra',
    blurb: 'Previous generation',
    // Documented: `none` returns HTTP 400.
    efforts: ['minimal', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    imageTool: true,
    effortsUnconfirmed: true
  },
  {
    family: 'gpt-6-sol',
    label: 'GPT-6 Sol',
    blurb: 'Previous generation',
    efforts: COMMON,
    defaultEffort: 'medium',
    imageTool: true,
    effortsUnconfirmed: true
  },
  ...(
    [
      ['gpt-5.6-sol', 'GPT-5.6 Sol'],
      ['gpt-5.6-terra', 'GPT-5.6 Terra'],
      ['gpt-5.6-luna', 'GPT-5.6 Luna'],
      ['gpt-5.5', 'GPT-5.5'],
      ['gpt-5.4', 'GPT-5.4'],
      ['gpt-5.4-mini', 'GPT-5.4 mini'],
      ['gpt-5.2', 'GPT-5.2']
    ] as const
  ).map(([family, label]): ChatCapabilities => ({
    family,
    label,
    blurb: 'Older model',
    efforts: COMMON,
    defaultEffort: 'medium',
    imageTool: true,
    effortsUnconfirmed: true
  })),
  {
    family: 'gpt-5',
    label: 'GPT-5',
    blurb: 'Deprecated',
    efforts: ['minimal', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    // Not in the image tool guide's list of supported models (2026-11-18).
    imageTool: false,
    shutdownDate: '2026-12-11',
    effortsUnconfirmed: true
  },
  {
    family: 'gpt-5-mini',
    label: 'GPT-5 mini',
    blurb: 'Deprecated',
    efforts: ['minimal', 'low', 'medium', 'high'],
    defaultEffort: 'medium',
    // Not in the image tool guide's list of supported models (2026-11-18).
    imageTool: false,
    shutdownDate: '2026-12-11',
    effortsUnconfirmed: true
  }
]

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

/** Looks like an image model this map doesn't know yet (a newer GPT Image). */
export function looksLikeImageModel(id: string): boolean {
  return /^gpt-image-/.test(id) && !(id in SHUT_DOWN_MODELS)
}

/** Looks like a mainline GPT chat model this map doesn't know yet (gpt-6.3-…, gpt-7…). */
export function looksLikeChatModel(id: string): boolean {
  if (!/^gpt-\d/.test(id) || /^gpt-image-/.test(id)) return false
  // Not the special-purpose ones: audio, realtime, search, transcription, codex, cyber, chat-latest, pro.
  return !/(audio|realtime|search|transcribe|tts|codex|cyber|chat-latest|-pro\b|instruct|embedding)/.test(
    id
  )
}

/** Conservative options for an image model the map doesn't know. */
export function fallbackImageCapabilities(id: string): ImageCapabilities {
  return {
    ...OLD_GEN,
    family: familyOf(id),
    label: id,
    blurb: 'Newer model: only common options are offered'
  }
}

export function fallbackChatCapabilities(id: string): ChatCapabilities {
  return {
    family: familyOf(id),
    label: id,
    blurb: 'Newer model: only common efforts are offered',
    efforts: COMMON,
    defaultEffort: 'medium',
    imageTool: true,
    effortsUnconfirmed: true
  }
}
