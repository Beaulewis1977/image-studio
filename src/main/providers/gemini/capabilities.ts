// What each Google Gemini model can do, checked against Google's docs on
// 2026-11-24 (Phase 9a; video on 2026-11-28, Phase 9b; Nano Banana 3 on
// 2026-12-10, release 1.8.3). Only stable models
// are mapped; previews and models that aren't chat, image or video models
// (TTS, Live, embeddings…) aren't offered.
// The Gemini models list (GET /v1beta/models) says which of these the key can
// use; it doesn't describe image options or tools, so they're written here.
//
// Sources (Google moved its docs to aistudio.google.com/docs; `.md` gives a
// page's Markdown):
//   https://aistudio.google.com/docs/models.md and each model's page
//   https://aistudio.google.com/docs/image-generation.md (Nano Banana)
//   https://aistudio.google.com/docs/models/gemini-nano-banana-3.md
//   https://aistudio.google.com/docs/changelog.md (December 8, 2026)
//   https://aistudio.google.com/docs/thinking.md (thinking levels per model)
//   https://aistudio.google.com/docs/deprecations.md (shutdown dates)
//   https://aistudio.google.com/api-reference/interactions-api.md (ResponseFormat)
//   https://aistudio.google.com/docs/omni.md and docs/models/gemini-omni-flash.md (video)

import type { ImageCaps, ModelInfo, OptionSpec, VideoCaps } from '@shared/providers/types'
import { upscaledLabel, videoResolutionLabel } from '@shared/options'

export const GEMINI_ID = 'google'
export const CAPABILITIES_CHECKED = '2026-12-15'
export const CAPABILITIES_SOURCES = [
  'https://aistudio.google.com/docs/models.md',
  'https://aistudio.google.com/docs/image-generation.md',
  'https://aistudio.google.com/docs/models/gemini-nano-banana-3.md',
  'https://aistudio.google.com/docs/thinking.md',
  'https://aistudio.google.com/docs/deprecations.md'
]

/**
 * Every mapped chat model: 1,048,576 input and 65,536 output tokens, function
 * calling, and inputs "Text, Image, Video, Audio, and PDF" (each model's
 * page, checked 2026-11-30).
 */
const CHAT_MAX_OUTPUT = 65_536
export const CHAT_MAX_INPUT = 1_048_576

interface ChatRow {
  id: string
  label: string
  blurb: string
  /** thinking_level values (thinking.md), and the default. */
  levels: string[]
  level: string
  shutdown?: string
  recommended?: boolean
}

const CHAT_ROWS: ChatRow[] = [
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    blurb: 'Google’s strongest Gemini 4: deep reasoning, long answers',
    levels: ['low', 'medium', 'high'],
    level: 'medium'
  },
  {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    blurb: 'Efficient Gemini 4 reasoning, quicker than Carbon',
    levels: ['low', 'medium', 'high'],
    level: 'medium'
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    blurb: 'Frontier Gemini 4, fast at complex tasks',
    levels: ['low', 'medium', 'high', 'xhigh'],
    level: 'high'
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    blurb: 'Quick, capable Gemini 4 for everyday chats',
    levels: ['low', 'medium', 'high', 'xhigh'],
    level: 'high',
    recommended: true
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    blurb: 'Fast and balanced',
    levels: ['low', 'medium', 'high'],
    level: 'medium'
  },
  {
    id: 'gemini-3.6-flash',
    label: 'Gemini 3.6 Flash',
    blurb: 'Previous Flash: speed and multimodal skill',
    levels: ['minimal', 'low', 'medium', 'high'],
    level: 'medium'
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    // The cheapest with no shutdown date (3.1 Flash-Lite costs a little less
    // until it shuts down). 2.5 Flash-Lite isn't offered: Google's models list
    // still has it, but Google refuses it for new keys ("no longer available
    // to new users"; real-data check, 2026-11-27).
    blurb: 'The cheapest Gemini chat model with no shutdown date',
    levels: ['minimal', 'low', 'medium', 'high'],
    level: 'minimal'
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    blurb: 'Low cost, high volume',
    levels: ['minimal', 'low', 'medium', 'high'],
    level: 'minimal',
    shutdown: '2027-05-07'
  }
]

/** Output sizes (`image_size`) and the image tokens each one is billed as (image-generation.md). */
interface ImageRow {
  id: string
  label: string
  blurb: string
  /** `image_size` values with their output tokens; one value only: never sent. */
  sizes: Record<string, number>
  defaultSize: string
  ratios: string[]
  maxInputs: number
  /** thinking_level values and the default; absent: no setting. */
  thinking?: { levels: string[]; level: string }
  /** The model's output token limit (thinking and text count against it). */
  maxOutput: number
  /**
   * PNG is asked for by name (`mime_type: "image/png"`): without it the model
   * returns a JPEG for an opaque picture (Nano Banana 3's output format docs).
   */
  pngMime?: boolean
  /** Sizes Google makes with an upscaling step (1.10.0): labelled so wherever they're offered. */
  upscaled?: string[]
  /**
   * Makes transparent backgrounds (`response_format.background:
   * "transparent"`, PNG only: JPEG is refused with 400 INVALID_ARGUMENT).
   */
  transparent?: boolean
  shutdown?: string
  recommended?: boolean
}

const RATIOS_14 = [
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '21:9',
  '1:4',
  '4:1',
  '1:8',
  '8:1'
]
const RATIOS_10 = RATIOS_14.slice(0, 10)

const IMAGE_ROWS: ImageRow[] = [
  {
    id: 'gemini-nano-banana-3',
    label: 'Nano Banana 3',
    blurb: 'Google’s newest image model, up to 8K (upscaled by Google; released December 2026)',
    // Each size is billed as these image tokens at every ratio (the guide's
    // table and the pricing page agree; checked 2026-12-15). 8K (1.10.0):
    // about 67 MP by area (8192×8192, 10880×6120…); Google says 8K outputs
    // "require additional upsampling time", so it's labelled as upscaled.
    sizes: { '1K': 1120, '2K': 1680, '4K': 3780, '8K': 11340 },
    upscaled: ['8K'],
    defaultSize: '1K',
    ratios: RATIOS_14,
    // 14 references: up to 10 objects and 4 characters.
    maxInputs: 14,
    thinking: { levels: ['minimal', 'medium', 'high'], level: 'medium' },
    maxOutput: 65_536,
    pngMime: true,
    transparent: true
  },
  {
    id: 'gemini-nano-banana-2.1',
    label: 'Nano Banana 2.1',
    blurb: 'Quality, text and edits at Flash cost, up to 4K',
    // 4K: the pricing and model pages say 3,780 tokens ($0.113); the image
    // guide's table says 2,520. The higher one is used (never counts low).
    sizes: { '1K': 1120, '2K': 1680, '4K': 3780 },
    defaultSize: '1K',
    ratios: RATIOS_14,
    maxInputs: 14,
    thinking: { levels: ['minimal', 'medium', 'high'], level: 'medium' },
    maxOutput: 32_768,
    recommended: true
  },
  {
    id: 'gemini-3.1-flash-lite-image',
    label: 'Nano Banana 2 Lite',
    blurb: 'The fastest, cheapest Gemini image model (1K only)',
    sizes: { '1K': 1120 },
    defaultSize: '1K',
    // Its page lists these ten (it also says "14"; only the ten are named).
    ratios: RATIOS_10,
    // "Not optimized for multiple reference inputs"; no number is documented.
    // 3 checked in the real-data check (2026-11-27): Google took 3 references
    // (billed 1,120 input tokens each) and the result used all three.
    maxInputs: 3,
    thinking: { levels: ['minimal', 'high'], level: 'minimal' },
    maxOutput: 4_096
  },
  {
    id: 'gemini-3.1-flash-image',
    label: 'Nano Banana 2',
    blurb: 'The previous Flash image model, with 512px and 4K',
    sizes: { '512': 747, '1K': 1120, '2K': 1680, '4K': 2520 },
    defaultSize: '1K',
    ratios: RATIOS_14,
    maxInputs: 14,
    thinking: { levels: ['minimal', 'high'], level: 'minimal' },
    maxOutput: 32_768
  },
  {
    id: 'gemini-3-pro-image',
    label: 'Nano Banana Pro',
    blurb: 'Premium: reasoning for complex prompts and sharp text',
    sizes: { '1K': 1120, '2K': 1120, '4K': 2000 },
    defaultSize: '1K',
    ratios: RATIOS_10,
    maxInputs: 14,
    maxOutput: 32_768
  },
  {
    id: 'gemini-2.5-flash-image',
    label: 'Nano Banana (2.5)',
    blurb: 'The original Nano Banana (best with up to 3 images)',
    sizes: { '1K': 1290 },
    defaultSize: '1K',
    ratios: RATIOS_10,
    maxInputs: 3,
    maxOutput: 32_768,
    shutdown: '2027-03-15'
  }
]

/**
 * Video models (Phase 9b, checked 2026-11-28). No Veo: every Veo model in
 * the Gemini API was shut down (the 3.1 previews on 2026-10-22, 3.0 and 2.0
 * on 2026-06-30; deprecations.md). Gemini Omni 1.1 Flash isn't offered: it
 * routes to 1.2 from 2026-12-10 (Google's release notes, checked that day).
 */
interface VideoRow {
  id: string
  label: string
  blurb: string
  /** Whole seconds it takes (`response_format.duration`, "3s" to "15s"). */
  minSeconds: number
  maxSeconds: number
  /**
   * Resolutions offered, with the video output tokens a second is billed as
   * (pricing.md). 1.10.1: 1080p and 4K too, upscaled by Google (omni.md),
   * inline in the same streamed `store: false` request. Google's best
   * practice is a link (the Files API, `store: true`) for videos over 4 MB;
   * the app never uses it, and a 1080p or 4K length is offered only once
   * the real-data check has measured it inline (`longestAt`).
   */
  tokensPerSecond: Record<string, number>
  ratios: string[]
  maxInputs: number
  /** With a first and last frame (two images): at most this long (omni.md). */
  twoImageMax: number
  /** The model's output token limit (models/gemini-omni-flash.md). */
  maxOutput: number
  /**
   * The longest length offered at a resolution, where it's shorter than
   * `maxSeconds` (1.10.1). Google answers in about 15 s, then sends nothing
   * until the clip is done, and a request quiet for 300 s is ended
   * (Electron's fetch; the app's own waits are 290 s), so 1080p and 4K are
   * offered only up to the lengths whose time to the clip, estimated from a
   * real 3 s clip in a straight line, is 150 s or less.
   */
  longestAt?: Record<string, number>
}

const VIDEO_ROWS: VideoRow[] = [
  {
    id: 'gemini-omni-1.2-flash',
    label: 'Gemini Omni 1.2 Flash',
    blurb: 'Google’s video model: 3–15 s clips with sound, from text or images',
    minSeconds: 3,
    maxSeconds: 15,
    // pricing.md (checked 2026-12-16): 1080p and 4K "with upsampling", at
    // 8,688 and 17,376 tokens a second. The API spells 4K `4k`.
    tokensPerSecond: { '360p': 1931, '720p': 5792, '1080p': 8688, '4k': 17376 },
    ratios: ['16:9', '9:16'],
    maxInputs: 6,
    twoImageMax: 10,
    maxOutput: 65_536,
    // 1.10.1's real-data check (2026-12-16) timed a 3 s clip at each, from
    // the POST to the clip: 1080p 36.2 s, 4K 100.4 s (answers 3.7 MiB and
    // 11.3 MiB). Longer lengths are estimated from it (× L / 3) and offered
    // while the time is 150 s or less and the answer 96 MiB or less: 1080p
    // 12 s (144.8 s, 14.7 MiB), 4K 4 s (133.9 s, 15.1 MiB).
    longestAt: { '1080p': 12, '4k': 4 }
  }
]

export function videoRow(id: string): VideoRow | undefined {
  return VIDEO_ROWS.find((r) => r.id === id)
}

/** USD per 1M video output tokens (pricing.md, checked 2026-11-28): only for the picker's hint. */
export const VIDEO_RATE: Record<string, number> = { 'gemini-omni-1.2-flash': 12 }

/** The picker's price line: each resolution's price a second, 720p (the usual one) first. */
function videoPriceHint(r: VideoRow): string {
  const order = ['720p', ...Object.keys(r.tokensPerSecond).filter((k) => k !== '720p')]
  const parts = order
    .filter((k) => r.tokensPerSecond[k] !== undefined)
    .map(
      (k) =>
        `$${((r.tokensPerSecond[k] * VIDEO_RATE[r.id]) / 1_000_000).toFixed(3)} / s at ${videoResolutionLabel(k)}`
    )
  return `≈ ${parts.join(' · ')}`
}

function videoCaps(r: VideoRow): VideoCaps {
  const durations: number[] = []
  for (let s = r.minSeconds; s <= r.maxSeconds; s++) durations.push(s)
  return {
    durations,
    // Google's own default is 10 s; the app always sends a length (5 s by default).
    defaultDuration: 5,
    resolutions: Object.keys(r.tokensPerSecond),
    ...(r.longestAt ? { longest: { ...r.longestAt } } : {}),
    aspectRatios: r.ratios,
    // Omni always makes sound (there's no switch): describe it in the prompt.
    audio: true,
    imageToVideo: true,
    maxInputImages: r.maxInputs,
    inputs: { types: INPUT_TYPES, maxBytes: INPUT_MAX_BYTES },
    twoImageMaxDuration: r.twoImageMax,
    extras: [],
    unconfirmed: [
      'Google doesn’t say how many thinking tokens a video uses: the estimate leaves them out, and the most it can cost counts the model’s whole output limit.'
    ]
  }
}

/** The longest length a video model makes at this resolution (the row's longest when none is set). */
export function videoLongest(id: string, resolution: string | undefined): number | null {
  const r = videoRow(id)
  if (!r) return null
  return r.longestAt?.[resolution ?? ''] ?? r.maxSeconds
}

/** The video output tokens a second at this resolution is billed as (null: not offered). */
export function videoTokensPerSecond(id: string, resolution: string | undefined): number | null {
  const r = videoRow(id)
  if (!r) return null
  return r.tokensPerSecond[resolution ?? ''] ?? null
}

export function chatRow(id: string): ChatRow | undefined {
  return CHAT_ROWS.find((r) => r.id === id)
}

export function imageRow(id: string): ImageRow | undefined {
  return IMAGE_ROWS.find((r) => r.id === id)
}

/** The ids of every mapped model (chat, image and video). */
export function mappedIds(): string[] {
  return [
    ...CHAT_ROWS.map((r) => r.id),
    ...IMAGE_ROWS.map((r) => r.id),
    ...VIDEO_ROWS.map((r) => r.id)
  ]
}

/**
 * Chat models Google's list still has that the app leaves out on purpose,
 * with why (https://aistudio.google.com/docs/deprecations.md, checked
 * 2026-12-12): they'd otherwise pass isNewChatModel and show as "New".
 */
export const NOT_OFFERED: Record<string, string> = {
  'gemini-2.5-pro': 'Deprecated: Google routes it to Gemini 3.8 Flash (since 2026-12-01)',
  'gemini-2.5-flash': 'Deprecated: Google routes it to Gemini 3.5 Flash-Lite (since 2026-12-01)',
  'gemini-2.5-flash-lite':
    'Needs earlier Gemini 2.5 use: Google refused it for a new key (real-data check, 2026-11-27)',
  'gemini-3.5-flash': 'Google routes it to Gemini 3.6 Flash',
  'gemini-3.7-flash': 'Google routes it to Gemini 3.8 Flash'
}

/** Words after the version that make a `gemini-…` id something other than a chat model. */
const NOT_CHAT_WORDS = new Set([
  // (Gemini Pro stays allowed: a normal chat model there, asked about until priced.)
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
 * 2026-12-13). Google's models list says which methods a model supports
 * (supportedGenerationMethods) but not what it makes: image, TTS and music
 * models list generateContent too
 * (https://aistudio.google.com/api-reference/models.md, checked 2026-12-12).
 * So, besides listing generateContent (checked by the caller), the id must be
 * `gemini-<version>-<word>` with an optional `-lite` (gemini-5-flash,
 * gemini-5-flash-lite): previews, experiments, `-latest` aliases, dated ids,
 * Gemma, Lyria, TTS, live, embeddings and the like never pass, nor anything
 * on NOT_OFFERED or already mapped.
 */
export function isNewChatModel(id: string): boolean {
  if (id in NOT_OFFERED || mappedIds().includes(id)) return false
  if (!/^gemini-\d+(?:\.\d+)?-[a-z]+(?:-lite)?$/.test(id)) return false
  return !id.split('-').some((part) => NOT_CHAT_WORDS.has(part))
}

const LEVEL_LABEL: Record<string, string> = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high'
}

/** Input image types Gemini takes inline (ImageContent.mime_type); others go as a PNG copy. */
const INPUT_TYPES = ['image/png', 'image/jpeg', 'image/webp']

/**
 * Inline images and text share one 20 MB request (image-understanding.md):
 * the whole request body is measured against it, read as 20,000,000 bytes
 * (the smaller reading of "MB"). Each input stays well under it.
 */
export const REQUEST_LIMIT_BYTES = 20_000_000
const INPUT_MAX_BYTES = 7 * 1024 * 1024

function imageCaps(r: ImageRow): ImageCaps {
  const sizes = Object.keys(r.sizes)
  const extras: OptionSpec[] = []
  if (sizes.length > 1)
    extras.push({
      id: 'image_size',
      kind: 'choice',
      label: 'Resolution',
      help: r.sizes['8K']
        ? `Bigger images cost more (Google bills each size as a set number of image tokens). ${upscaledLabel('8K')} is about 67 megapixels: a large file that can take a few minutes, made with an upscaling step at Google.`
        : 'Bigger images cost more (Google bills each size as a set number of image tokens).',
      choices: sizes.map((s) => ({
        value: s,
        label: s === '512' ? '512 px' : r.upscaled?.includes(s) ? upscaledLabel(s) : s
      })),
      default: r.defaultSize
    })
  if (r.thinking)
    extras.push({
      id: 'thinking_level',
      kind: 'choice',
      label: 'Thinking',
      help: 'How much the model thinks first. Thinking tokens are billed, even though you don’t see them.',
      choices: r.thinking.levels.map((v) => ({ value: v, label: LEVEL_LABEL[v] ?? v })),
      default: r.thinking.level
    })
  return {
    generate: true,
    edit: true,
    // Google's image models take no painted mask: a part of the picture is
    // changed by describing it in the prompt.
    mask: false,
    markup: false,
    maxInputImages: r.maxInputs,
    inputs: { types: INPUT_TYPES, maxBytes: INPUT_MAX_BYTES },
    maxPartialImages: 0,
    style: 'sync',
    qualities: [],
    // "auto": nothing is sent (Google matches the input image, or makes a square).
    sizes: { presets: ['auto', ...r.ratios] },
    // PNG: nothing is sent and the file keeps the type Google returns; JPEG is
    // the one output type the Interactions API's ResponseFormat lists.
    formats: ['png', 'jpeg'],
    // Nano Banana 3 makes transparent PNGs (native alpha transparency); the
    // others don't ("The model does not support generating a transparent
    // background"). Auto sends nothing.
    backgrounds: r.transparent ? ['auto', 'transparent'] : ['auto'],
    ...(r.transparent ? { alphaFormats: ['png'] } : {}),
    // One image per send ("the model won't always follow the exact number of
    // image outputs"): one request, so the gate's one confirmation is exact.
    maxCount: 1,
    extras,
    ...(r.pngMime
      ? {}
      : {
          unconfirmed: [
            'Without JPEG, the docs don’t say which file type comes back; the file keeps the type Google returns.'
          ]
        })
  }
}

function priceHint(r: ImageRow): string {
  const tokens = r.sizes[r.defaultSize]
  const rate = IMAGE_RATE[r.id]
  return `≈ $${((tokens * rate) / 1_000_000).toFixed(3)} / image · ${r.defaultSize}`
}

/** USD per 1M image output tokens (pricing.md, checked 2026-11-24): only for the picker's hint. */
const IMAGE_RATE: Record<string, number> = {
  'gemini-nano-banana-3': 30,
  'gemini-nano-banana-2.1': 30,
  'gemini-3.1-flash-lite-image': 30,
  'gemini-3.1-flash-image': 60,
  'gemini-3-pro-image': 120,
  'gemini-2.5-flash-image': 30
}

/** A mapped model in the common terms (null when it isn't mapped). */
export function modelInfo(
  id: string,
  chatHint: (id: string) => string | undefined
): ModelInfo | null {
  const ref = { provider: GEMINI_ID, model: id }
  const c = chatRow(id)
  if (c) {
    const hint = chatHint(id)
    return {
      ref,
      label: c.label,
      blurb: c.blurb,
      known: true,
      chat: {
        streaming: true,
        maxOutputTokens: CHAT_MAX_OUTPUT,
        functionTools: true,
        imageInput: true,
        pdfInput: true,
        maxInputTokens: CHAT_MAX_INPUT,
        efforts: {
          values: c.levels,
          default: c.level,
          source: 'https://aistudio.google.com/docs/thinking.md'
        }
      },
      ...(c.shutdown ? { shutdownDate: c.shutdown } : {}),
      ...(c.recommended ? { recommended: true } : {}),
      ...(hint ? { priceHint: hint } : {})
    }
  }
  const v = videoRow(id)
  if (v)
    return {
      ref,
      label: v.label,
      blurb: v.blurb,
      known: true,
      video: videoCaps(v),
      priceHint: videoPriceHint(v)
    }
  const r = imageRow(id)
  if (!r) return null
  return {
    ref,
    label: r.label,
    blurb: r.blurb,
    known: true,
    image: imageCaps(r),
    ...(r.shutdown ? { shutdownDate: r.shutdown } : {}),
    ...(r.recommended ? { recommended: true } : {}),
    priceHint: priceHint(r)
  }
}

/** The image tokens one output image of this size is billed as (null: not mapped). */
export function imageOutputTokens(id: string, size: string | undefined): number | null {
  const r = imageRow(id)
  if (!r) return null
  return r.sizes[size && r.sizes[size] !== undefined ? size : r.defaultSize] ?? null
}

/** The `image_size` to send: only when the model has more than one (else nothing is sent). */
export function imageSizeToSend(id: string, size: unknown): string | undefined {
  const r = imageRow(id)
  if (!r || Object.keys(r.sizes).length < 2) return undefined
  return typeof size === 'string' && r.sizes[size] !== undefined ? size : undefined
}

/** The `thinking_level` to send for an image model (only a value its row lists). */
export function imageThinkingToSend(id: string, level: unknown): string | undefined {
  const t = imageRow(id)?.thinking
  return t && typeof level === 'string' && t.levels.includes(level) ? level : undefined
}

/**
 * The `mime_type` to ask for: JPEG when picked; PNG by name only on a model
 * that would otherwise return a JPEG (pngMime); else nothing (the file keeps
 * the type Google returns).
 */
export function imageMimeToSend(id: string, format: string | undefined): string | undefined {
  if (format === 'jpeg') return 'image/jpeg'
  return format === 'png' && imageRow(id)?.pngMime ? 'image/png' : undefined
}

/** `background` to send: "transparent" only when picked, on a model that makes it (else nothing). */
export function imageBackgroundToSend(id: string, background: unknown): string | undefined {
  return background === 'transparent' && imageRow(id)?.transparent ? 'transparent' : undefined
}

/** An aspect ratio the model lists ("auto" or anything else: nothing is sent). */
export function ratioToSend(id: string, size: string | undefined): string | undefined {
  const r = imageRow(id)
  return r && size && r.ratios.includes(size) ? size : undefined
}

/** The image model's output token limit (for the daily cap's bound). */
export function imageMaxOutput(id: string): number {
  return imageRow(id)?.maxOutput ?? 32_768
}
