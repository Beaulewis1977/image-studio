// New chat models (1.9.0, the Model manager; approved 2026-12-13): chat models
// a built-in provider's models list has (OpenAI, Google Gemini) that its
// capability map doesn't know yet. Each provider decides which listed ids are
// chat models by a strict name rule (isNewChatModel in its capabilities.ts).
//
// Such a model gets only what every model of its provider's API takes: no
// reasoning effort, no PDFs, no built-in image tool, no resume after a
// restart. It follows the custom endpoints' unknown-price rules, reused as
// they are: until you enter both prices every request asks on the PC (no
// tools), and with the daily cap on it's a hard stop. Your entry reuses the
// custom endpoint's model fields (src/shared/endpoints.ts), except that a
// price must be more than $0 (a $0 would let an OpenAI or Google model past
// the cap and the budgets). Pure: no Node, no DOM.

import { z } from 'zod'
import { DEFAULT_MAX_OUTPUT, endpointModelSchema } from './endpoints'
import { refKey, type ChatCaps, type ModelInfo, type ModelRef } from './providers/types'

const price = z.number().finite().positive().max(1_000_000).nullable()

/** The least Longest reply a new model can have (max_output_tokens' minimum: 16). */
export const NEW_MODEL_MIN_OUTPUT = 16

/** What you entered for a new chat model (Settings → Providers & accounts). */
export const newModelSchema = endpointModelSchema
  .pick({ tools: true, vision: true })
  .extend({
    /**
     * The most output tokens one reply may have, sent with every request: at
     * least 16, the Responses reference's minimum (round 1 of review, P1 #3),
     * so the estimate, the hold and the request agree.
     */
    maxOutput: z.number().int().min(NEW_MODEL_MIN_OUTPUT).max(1_000_000),
    /** USD per 1M input tokens. null: not set (unknown). */
    inputUsd: price,
    /** USD per 1M output tokens. null: not set (unknown). */
    outputUsd: price
  })
  .strict()

export type NewModel = z.infer<typeof newModelSchema>

/** Nothing entered: no prices (unknown), no tools, no images, the custom endpoints' longest reply. */
export const NEW_MODEL_DEFAULTS: NewModel = {
  inputUsd: null,
  outputUsd: null,
  tools: false,
  vision: false,
  maxOutput: DEFAULT_MAX_OUTPUT
}

/** The prices a new model still needs (empty: both entered). */
export function newModelMissing(s: NewModel): string[] {
  return [...(s.inputUsd === null ? ['input'] : []), ...(s.outputUsd === null ? ['output'] : [])]
}

/** A dated snapshot id → its family (`gpt-7-nova-2026-12-08` → `gpt-7-nova`). */
function familyId(id: string): string {
  return id.replace(/-\d{4}-\d{2}-\d{2}$/, '')
}

/**
 * A saved key (`provider:model`) under a dated id (round 2 of review, P2 #6):
 * it has no entry of its own (its family's is the one), so Settings refuses it.
 */
export function isDatedEntryKey(key: string): boolean {
  const model = key.slice(key.indexOf(':') + 1)
  return familyId(model) !== model
}

/**
 * The key of a new model's one saved entry (round 1 of review, P1 #2): its
 * family's. A dated copy has no entry of its own.
 */
export function newModelKey(ref: ModelRef): string {
  return refKey({ provider: ref.provider, model: familyId(ref.model) })
}

/** Your entry for a model (its family's), or the defaults: the picker and the gate both read it. */
export function newModelEntry(
  added: Record<string, NewModel> | undefined,
  ref: ModelRef
): NewModel {
  return added?.[newModelKey(ref)] ?? NEW_MODEL_DEFAULTS
}

/**
 * What the model can do: the app's tools only when you ticked them and both
 * prices are entered (the custom endpoints' rule: one OK, one request until
 * then), images when you ticked "Sees images".
 */
export function newChatCaps(s: NewModel): ChatCaps {
  return {
    streaming: true,
    maxOutputTokens: s.maxOutput,
    functionTools: s.tools && !newModelMissing(s).length,
    imageInput: s.vision,
    pdfInput: false
  }
}

/** The picker's price line. */
export function newPriceHint(s: NewModel): string {
  return newModelMissing(s).length
    ? 'Price not set'
    : `$${s.inputUsd} in · $${s.outputUsd} out / 1M tokens (your prices)`
}

/** A new chat model as the pickers and the chat service see it (`known: false`). */
export function newModelInfo(ref: ModelRef, s: NewModel): ModelInfo {
  const family = familyId(ref.model)
  const snapshot = family !== ref.model
  return {
    ref,
    label: snapshot ? `${family} (${ref.model.slice(family.length + 1)})` : ref.model,
    blurb: 'New: not in the app’s model list yet',
    chat: newChatCaps(s),
    known: false,
    ...(snapshot ? { snapshot: true } : {}),
    priceHint: newPriceHint(s)
  }
}
