// A custom endpoint's prices (Phase 10a): the ones you entered in Settings,
// as its price table (dated the day you last changed them). A price you left
// blank isn't in the table, so it's "unknown": with the daily cap on that's a
// hard stop until you enter it; with the cap off, it asks before each request
// (the gate as it is, approved 2026-11-30). $0 is a price (a server on this PC).
//
// Token counts for estimates and bounds are the app's own assumptions (an
// endpoint's tokenizer and image pricing aren't known): a token per 4
// characters for an estimate, a token per byte for a bound; an image as
// 1,000 tokens for an estimate and at most 8,192 for a bound.

import { usage, type PriceEntry, type PriceTable } from '@shared/pricing'
import type { UsageLine } from '@shared/providers/types'
import type { Endpoint, EndpointModel } from '@shared/endpoints'
import type { ImageOptions, RequestSize } from '../types'

const M = 1_000_000
/** Tokens each message adds (role markers), for the bound. */
const ITEM_TOKENS = 16
export const IMAGE_TOKENS_ESTIMATE = 1_000
export const IMAGE_TOKENS_BOUND = 8_192
/** A typical reply, for an estimate (never more than the model's limit). */
const REPLY_ESTIMATE = 800

export function endpointPrices(e: Endpoint): PriceTable {
  const entries: PriceEntry[] = []
  for (const m of e.models) {
    if (m.kind === 'chat') {
      if (m.inputUsd !== null)
        entries.push({ model: m.id, unit: 'input_token', usd: m.inputUsd, per: M })
      if (m.outputUsd !== null)
        entries.push({ model: m.id, unit: 'output_token', usd: m.outputUsd, per: M })
    } else if (m.imageUsd !== null)
      entries.push({ model: m.id, unit: 'image', usd: m.imageUsd, per: 1 })
  }
  return {
    provider: e.id,
    checked: e.pricesSaved ?? '',
    sources: [`Entered by you for ${e.name}`],
    entries
  }
}

/** The picker's price line ("$0.15 in · $0.60 out / 1M tokens", "prices not entered"). */
export function priceHint(m: EndpointModel): string {
  if (m.kind === 'image')
    return m.imageUsd === null ? 'Price not entered' : `$${m.imageUsd} / image`
  if (m.inputUsd === null || m.outputUsd === null) return 'Prices not entered'
  return `$${m.inputUsd} in · $${m.outputUsd} out / 1M tokens`
}

/** The most input tokens a request can be (a token per byte, each image at its bound). */
export function chatBoundTokens(textBytes: number, items: number, images: number): number {
  return textBytes + ITEM_TOKENS * items + images * IMAGE_TOKENS_BOUND
}

export function estimateChat(
  provider: string,
  model: string,
  maxOutput: number | undefined,
  inputChars: number,
  imageInputs: number
): UsageLine[] {
  const input = Math.ceil(Math.max(0, inputChars) / 4) + imageInputs * IMAGE_TOKENS_ESTIMATE
  return usage(
    'chat',
    { provider, model },
    { input_token: input, output_token: Math.min(REPLY_ESTIMATE, maxOutput ?? REPLY_ESTIMATE) },
    input
  )
}

/** Its input's bound; output per token (the app bounds how many: the model's limit is sent). */
export function boundChat(provider: string, model: string, input: RequestSize): UsageLine[] {
  const tokens = chatBoundTokens(input.bytes, input.items, input.images.length)
  return usage('chat', { provider, model }, { input_token: tokens, output_token: 1 }, tokens)
}

/** An image request: one image per send, at your price per image. */
export function estimateImage(provider: string, model: string, o: ImageOptions): UsageLine[] {
  return usage('image', { provider, model }, { image: Math.max(1, o.count) })
}
