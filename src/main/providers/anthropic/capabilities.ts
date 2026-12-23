// What each Claude model can do (1.13.0), checked on 2026-12-22:
//   https://platform.claude.com/docs/en/about-claude/models/overview
//   https://platform.claude.com/docs/en/about-claude/model-deprecations
//   https://platform.claude.com/docs/en/build-with-claude/effort
//   https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools
//   https://platform.claude.com/docs/en/build-with-claude/vision
//   https://platform.claude.com/docs/en/manage-claude/data-residency
// Chat only: Claude makes no images. The models list (GET /v1/models) says
// which of these the key can use. Not mapped: Opus 4.5 (it retires on
// 2027-01-22) and the Mythos models (verified organizations only).

import type { ModelInfo } from '@shared/providers/types'

export const ANTHROPIC_ID = 'anthropic'
export const CAPABILITIES_CHECKED = '2026-12-22'
export const CAPABILITIES_SOURCES = [
  'https://platform.claude.com/docs/en/about-claude/models/overview',
  'https://platform.claude.com/docs/en/about-claude/model-deprecations',
  'https://platform.claude.com/docs/en/build-with-claude/effort',
  'https://platform.claude.com/docs/en/build-with-claude/vision'
]

/**
 * What one image may be (the vision guide's request limits): these types, at
 * most 10 MB as base64 (read as 10,000,000 characters) and 8,000 pixels a
 * side, or 3,000 when a request has more than 20 images.
 */
export const IMAGE_LIMITS = {
  types: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
  base64: 10_000_000,
  side: 8_000,
  many: 20,
  manySide: 3_000
}

/** The Messages API takes requests up to 128 MB (its errors page), read as 128,000,000 bytes. */
export const REQUEST_LIMIT_BYTES = 128_000_000

export interface ChatRow {
  id: string
  label: string
  blurb: string
  /** `output_config.effort` values and the default; absent: the model has none. */
  efforts?: { values: string[]; default: string }
  maxInput: number
  maxOutput: number
  /** `tool_choice` can name a tool (false: a 400 on every request). */
  forcedTools: boolean
  /** It takes `inference_geo` (Claude 4.6 and later). */
  geo: boolean
  /** The most visual tokens an image is billed as (high resolution, or standard). */
  imageTokens: number
  recommended?: boolean
}

const ALL = ['low', 'medium', 'high', 'xhigh', 'max']
const NO_XHIGH = ['low', 'medium', 'high', 'max']
const HIGH_RES = 4_784
const STANDARD_RES = 1_568

/** Claude 4.6 and later: 1M tokens in, 128K out. */
const row = (
  id: string,
  label: string,
  blurb: string,
  effort: string,
  o: Partial<ChatRow> = {}
): ChatRow => ({
  id,
  label,
  blurb,
  efforts: { values: ALL, default: effort },
  maxInput: 1_000_000,
  maxOutput: 128_000,
  forcedTools: true,
  geo: true,
  imageTokens: HIGH_RES,
  ...o
})

const AUTO_ONLY = { forcedTools: false }

export const CHAT_ROWS: ChatRow[] = [
  row('claude-opus-5-6', 'Claude Opus 5.6', 'Strong all-round Claude for most work', 'medium', {
    ...AUTO_ONLY,
    recommended: true
  }),
  row(
    'claude-sonnet-5-6',
    'Claude Sonnet 5.6',
    'Speed and intelligence, half Opus’s price',
    'medium',
    AUTO_ONLY
  ),
  row('claude-haiku-5-5', 'Claude Haiku 5.5', 'The fastest and cheapest Claude', 'medium'),
  row(
    'claude-fable-5-2',
    'Claude Fable 5.2',
    'The most capable Claude: hard, long reasoning',
    'high',
    AUTO_ONLY
  ),
  row('claude-fable-5-1', 'Claude Fable 5.1', 'Previous Fable', 'high', AUTO_ONLY),
  row('claude-fable-5', 'Claude Fable 5', 'The first Fable 5', 'high'),
  row('claude-opus-5-5', 'Claude Opus 5.5', 'Previous Opus', 'medium', AUTO_ONLY),
  row('claude-opus-5', 'Claude Opus 5', 'Older Opus', 'high'),
  row('claude-opus-4-8', 'Claude Opus 4.8', 'Older Opus', 'high'),
  row('claude-opus-4-7', 'Claude Opus 4.7', 'Older Opus', 'high'),
  row('claude-opus-4-6', 'Claude Opus 4.6', 'Older Opus', 'high', {
    efforts: { values: NO_XHIGH, default: 'high' },
    imageTokens: STANDARD_RES
  }),
  row('claude-sonnet-5-5', 'Claude Sonnet 5.5', 'Previous Sonnet', 'high', AUTO_ONLY),
  row('claude-sonnet-5', 'Claude Sonnet 5', 'Older Sonnet', 'high'),
  row('claude-sonnet-4-6', 'Claude Sonnet 4.6', 'Older Sonnet', 'high', {
    efforts: { values: NO_XHIGH, default: 'high' },
    imageTokens: STANDARD_RES
  }),
  row('claude-haiku-4-5-20251001', 'Claude Haiku 4.5', 'Previous Haiku, smaller context', '', {
    efforts: undefined,
    maxInput: 200_000,
    maxOutput: 64_000,
    geo: false,
    imageTokens: STANDARD_RES
  })
]

export function chatRow(id: string): ChatRow | undefined {
  return CHAT_ROWS.find((r) => r.id === id)
}

export function mappedIds(): string[] {
  return CHAT_ROWS.map((r) => r.id)
}

/** A mapped model as the pickers and the chat service see it. */
export function modelInfo(
  id: string,
  hint: (id: string) => string | undefined = () => undefined
): ModelInfo | undefined {
  const r = chatRow(id)
  if (!r) return undefined
  const priceHint = hint(id)
  return {
    ref: { provider: ANTHROPIC_ID, model: r.id },
    label: r.label,
    blurb: r.blurb,
    known: true,
    chat: {
      streaming: true,
      maxOutputTokens: r.maxOutput,
      maxInputTokens: r.maxInput,
      functionTools: true,
      imageInput: true,
      pdfInput: true,
      ...(r.efforts ? { efforts: { ...r.efforts, source: CAPABILITIES_SOURCES[2] } } : {})
    },
    ...(r.recommended ? { recommended: true } : {}),
    ...(priceHint ? { priceHint } : {})
  }
}
