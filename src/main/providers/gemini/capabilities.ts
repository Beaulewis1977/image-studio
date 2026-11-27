// What each Google Gemini model can do, checked against Google's docs on
// 2026-11-24 (Phase 9a). Only stable models are mapped; previews and models
// that aren't chat or image models (TTS, Live, embeddings…) aren't offered.
// The Gemini models list (GET /v1beta/models) says which of these the key can
// use; it doesn't describe image options or tools, so they're written here.
//
// Sources (Google moved its docs to aistudio.google.com/docs; `.md` gives a
// page's Markdown):
//   https://aistudio.google.com/docs/models.md and each model's page
//   https://aistudio.google.com/docs/image-generation.md (Nano Banana)
//   https://aistudio.google.com/docs/thinking.md (thinking levels per model)
//   https://aistudio.google.com/docs/deprecations.md (shutdown dates)
//   https://aistudio.google.com/api-reference/interactions-api.md (ResponseFormat)

import type { ImageCaps, ModelInfo, OptionSpec } from '@shared/providers/types'

export const GEMINI_ID = 'google'
export const CAPABILITIES_CHECKED = '2026-11-24'
export const CAPABILITIES_SOURCES = [
  'https://aistudio.google.com/docs/models.md',
  'https://aistudio.google.com/docs/image-generation.md',
  'https://aistudio.google.com/docs/thinking.md',
  'https://aistudio.google.com/docs/deprecations.md'
]

/** Every mapped chat model: 1,048,576 input and 65,536 output tokens, function calling, image input. */
const CHAT_MAX_OUTPUT = 65_536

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
    blurb: 'Low cost, quick replies',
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
  },
  {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite',
    blurb: 'The cheapest Gemini chat model',
    // Thinking is off by default; the docs don't name an "off" value to send.
    levels: ['low', 'medium', 'high'],
    level: 'low'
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
  /** Reference images the docs don't give a number for (kept low until checked). */
  inputsUnconfirmed?: boolean
  /** thinking_level values and the default; absent: no setting. */
  thinking?: { levels: string[]; level: string }
  /** The model's output token limit (thinking and text count against it). */
  maxOutput: number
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
    id: 'gemini-nano-banana-2.1',
    label: 'Nano Banana 2.1',
    blurb: 'Google’s newest image model: quality, text and edits at Flash cost',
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
    maxInputs: 1,
    inputsUnconfirmed: true,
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

export function chatRow(id: string): ChatRow | undefined {
  return CHAT_ROWS.find((r) => r.id === id)
}

export function imageRow(id: string): ImageRow | undefined {
  return IMAGE_ROWS.find((r) => r.id === id)
}

/** The ids of every mapped model (chat and image). */
export function mappedIds(): string[] {
  return [...CHAT_ROWS.map((r) => r.id), ...IMAGE_ROWS.map((r) => r.id)]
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
      help: 'Bigger images cost more (Google bills each size as a set number of image tokens).',
      choices: sizes.map((s) => ({ value: s, label: s === '512' ? '512 px' : s })),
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
    // "The model does not support generating a transparent background."
    backgrounds: ['auto'],
    // One image per send ("the model won't always follow the exact number of
    // image outputs"): one request, so the gate's one confirmation is exact.
    maxCount: 1,
    extras,
    unconfirmed: [
      'Without JPEG, the docs don’t say which file type comes back; the file keeps the type Google returns.',
      ...(r.inputsUnconfirmed
        ? ['Google doesn’t give a number of reference images for this model: one for now.']
        : [])
    ]
  }
}

function priceHint(r: ImageRow): string {
  const tokens = r.sizes[r.defaultSize]
  const rate = IMAGE_RATE[r.id]
  return `≈ $${((tokens * rate) / 1_000_000).toFixed(3)} / image · ${r.defaultSize}`
}

/** USD per 1M image output tokens (pricing.md, checked 2026-11-24): only for the picker's hint. */
const IMAGE_RATE: Record<string, number> = {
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

/** An aspect ratio the model lists ("auto" or anything else: nothing is sent). */
export function ratioToSend(id: string, size: string | undefined): string | undefined {
  const r = imageRow(id)
  return r && size && r.ratios.includes(size) ? size : undefined
}

/** The image model's output token limit (for the daily cap's bound). */
export function imageMaxOutput(id: string): number {
  return imageRow(id)?.maxOutput ?? 32_768
}
