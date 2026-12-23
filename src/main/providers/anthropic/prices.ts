// Claude prices (1.13.0), checked on 2026-12-22 against
// https://platform.claude.com/docs/en/about-claude/pricing. USD per 1M tokens.
//
// The API reports input in three parts, each at its own price: `input_tokens`
// (not cached), `cache_creation_input_tokens` (written: 1.25 times the input
// price for the 5-minute cache, 2 times for the 1-hour one) and
// `cache_read_input_tokens` (read: 0.025 to 0.1 times). Thinking is billed as
// output. Haiku 5.5 costs more for a prompt over 100,000 tokens, counting all
// three parts ("including cache reads and cache writes").

import { usage, type PriceEntry, type PriceTable } from '@shared/pricing'
import type { UsageLine } from '@shared/providers/types'
import type { NewModel } from '@shared/new-models'
import type { ImageDims, RequestSize } from '../types'
import { ANTHROPIC_ID, chatRow } from './capabilities'

export const PRICES_CHECKED = '2026-12-22'
export const PRICE_SOURCES = [
  'https://platform.claude.com/docs/en/about-claude/pricing',
  'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
  'https://platform.claude.com/docs/en/build-with-claude/vision'
]

const M = 1_000_000

interface Row {
  input: number
  /** Cache reads. */
  read: number
  output: number
  /** Prices for a prompt over `above` tokens. */
  long?: { above: number; input: number; read: number; output: number }
}

const CHAT: Record<string, Row> = {
  'claude-fable-5-2': { input: 8, read: 0.2, output: 40 },
  'claude-fable-5-1': { input: 10, read: 0.25, output: 50 },
  'claude-fable-5': { input: 10, read: 1, output: 50 },
  'claude-opus-5-6': { input: 4, read: 0.2, output: 20 },
  'claude-opus-5-5': { input: 4, read: 0.2, output: 20 },
  'claude-opus-5': { input: 5, read: 0.5, output: 25 },
  'claude-opus-4-8': { input: 5, read: 0.5, output: 25 },
  'claude-opus-4-7': { input: 5, read: 0.5, output: 25 },
  'claude-opus-4-6': { input: 5, read: 0.5, output: 25 },
  'claude-sonnet-5-6': { input: 2, read: 0.1, output: 10 },
  'claude-sonnet-5-5': { input: 2, read: 0.1, output: 10 },
  'claude-sonnet-5': { input: 2, read: 0.2, output: 10 },
  'claude-sonnet-4-6': { input: 3, read: 0.3, output: 15 },
  'claude-haiku-5-5': {
    input: 0.1,
    read: 0.01,
    output: 0.5,
    long: { above: 100_000, input: 0.5, read: 0.05, output: 2.5 }
  },
  'claude-haiku-4-5-20251001': { input: 1, read: 0.1, output: 5 }
}

const WRITE = 1.25
const WRITE_LONG = 2

function entriesOf(model: string, r: Row): PriceEntry[] {
  const entry = (unit: PriceEntry['unit'], usd: number, long?: number): PriceEntry => ({
    model,
    unit,
    usd,
    per: M,
    ...(r.long && long !== undefined
      ? { longContext: { aboveTokens: r.long.above, usd: long } }
      : {})
  })
  return [
    entry('input_token', r.input, r.long?.input),
    entry('cached_input_token', r.read, r.long?.read),
    entry('cache_write_token', r.input * WRITE, r.long && r.long.input * WRITE),
    entry('cache_write_long_token', r.input * WRITE_LONG, r.long && r.long.input * WRITE_LONG),
    entry('output_token', r.output, r.long?.output)
  ]
}

export function anthropicPrices(): PriceTable {
  return {
    provider: ANTHROPIC_ID,
    checked: PRICES_CHECKED,
    sources: PRICE_SOURCES,
    entries: Object.entries(CHAT).flatMap(([m, r]) => entriesOf(m, r))
  }
}

/**
 * Your two prices for a new Claude model (1.9.0): cache reads at the whole
 * input price (its own rate isn't known, and it never counts low), writes at
 * the documented multiples.
 */
export function newModelPrices(model: string, s: NewModel): PriceEntry[] {
  if (s.inputUsd === null || s.outputUsd === null) return []
  return entriesOf(model, { input: s.inputUsd, read: s.inputUsd, output: s.outputUsd })
}

/** "$4 in · $20 out / 1M tokens". */
export function chatHint(model: string): string | undefined {
  const r = CHAT[model]
  if (!r) return undefined
  return `$${r.input} in · $${r.output} out / 1M tokens${
    r.long ? ` ($${r.long.input} · $${r.long.output} over ${r.long.above / 1000}K)` : ''
  }`
}

// ─── Usage ──────────────────────────────────────────────────────────────

/** The usage the API reports (only what the app reads). */
export interface AnthropicUsage {
  input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation?: { ephemeral_1h_input_tokens?: number | null } | null
  output_tokens?: number | null
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

/** Every input token of a request: uncached, written to the cache and read from it. */
export function inputTotal(u: AnthropicUsage): number {
  return num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens)
}

/** What a reply used, each part at its own price. */
export function chatUsage(model: string, u: AnthropicUsage): UsageLine[] {
  const written = num(u.cache_creation_input_tokens)
  const long = Math.min(written, num(u.cache_creation?.ephemeral_1h_input_tokens))
  return usage(
    'chat',
    { provider: ANTHROPIC_ID, model },
    {
      input_token: num(u.input_tokens),
      cached_input_token: num(u.cache_read_input_tokens),
      cache_write_token: written - long,
      cache_write_long_token: long,
      output_token: num(u.output_tokens)
    },
    inputTotal(u)
  )
}

// ─── Estimates and bounds ───────────────────────────────────────────────

/**
 * Characters a token, for an estimate: "1M tokens is roughly … 2.5M Unicode
 * characters on the current tokenizer" (the models overview).
 */
export const CHARS_PER_TOKEN = 2.5
/** Tokens each message adds (roles, block markers), for the bound. */
const ITEM_TOKENS = 16
/**
 * What the API adds itself: its tool-use instructions (at most 804 tokens, the
 * pricing page) and the ones for thinking (their size isn't documented).
 */
const API_TOKENS = 2_000

/** An image's visual tokens: 28 × 28 px patches, up to the model's most. */
export function imageTokens(model: string, d: ImageDims): number {
  const most = chatRow(model)?.imageTokens ?? 4_784
  if (!d.width || !d.height) return most
  return Math.min(most, Math.ceil(d.width / 28) * Math.ceil(d.height / 28))
}

/**
 * All of the input at the cache-write price: with prompt caching on, the most
 * it can cost. A cache read is never assumed (it may have expired).
 */
const lines = (model: string, input: number, output: number): UsageLine[] =>
  usage(
    'chat',
    { provider: ANTHROPIC_ID, model },
    { cache_write_token: input, output_token: output },
    input
  )

/** A chat turn (an estimate): its input, and a typical reply with its thinking. */
export function estimateChat(model: string, inputChars: number, imageInputs: number): UsageLine[] {
  const input =
    Math.ceil(Math.max(0, inputChars) / CHARS_PER_TOKEN) + imageInputs * imageTokens(model, {})
  return lines(model, input, 1_200)
}

/**
 * A new model's bound stops here (Haiku 5.5's step, the only one Anthropic
 * has): its own long-prompt price isn't known.
 */
export const NEW_MODEL_BOUND_TOKENS = 100_000

/**
 * The most a chat request's input can cost (a token per byte, images at their
 * size, what the API adds); output: per token (the app bounds how many). With
 * a PDF, the model's whole input limit (its pages' text has no documented
 * limit). null: a new model it can't be known for.
 */
export function boundChat(model: string, input: RequestSize): UsageLine[] | null {
  let tokens =
    input.bytes +
    ITEM_TOKENS * input.items +
    API_TOKENS +
    input.images.reduce((s, d) => s + imageTokens(model, d), 0)
  const r = chatRow(model)
  if (!r && (input.pdfs || tokens > NEW_MODEL_BOUND_TOKENS)) return null
  if (r && input.pdfs) tokens = Math.max(tokens, r.maxInput)
  return lines(model, tokens, 1)
}
