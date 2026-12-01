// Custom OpenAI-compatible endpoints (Phase 10a, approved 2026-11-30): what
// you add in Settings → Providers & accounts → Custom endpoints. Each one is
// a provider of its own (`custom-…`): a name, its base address (HTTPS, or
// http://localhost for a server on this PC), its key (saved with the other
// keys, never here) and the models you chose, with what each can do and the
// prices you entered. Pure types and checks: no Node, no DOM.

import { z } from 'zod'

export const ENDPOINT_PREFIX = 'custom-'
export const MAX_ENDPOINTS = 10
export const MAX_ENDPOINT_MODELS = 50
/** The most output tokens a model gets when you don't say (sent as the max-tokens field). */
export const DEFAULT_MAX_OUTPUT = 4_096

const usdOrNull = z.number().finite().min(0).max(1_000_000).nullable()
const size = z.string().regex(/^\d{2,5}x\d{2,5}$/, 'A size is WIDTHxHEIGHT, e.g. 1024x1024')

export const endpointModelSchema = z
  .object({
    /** The model's id at the endpoint. */
    id: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\s]+$/, 'A model id has no spaces'),
    label: z.string().min(1).max(100),
    kind: z.enum(['chat', 'image']),
    /** Chat: it can call the app's tools (create and edit images, video). */
    tools: z.boolean(),
    /** Chat: it can look at images. */
    vision: z.boolean(),
    /** Chat: the most output tokens one reply may have (sent with every request). */
    maxOutput: z.number().int().min(1).max(1_000_000),
    /** USD per 1M input tokens (chat). null: not entered (unknown). */
    inputUsd: usdOrNull,
    /** USD per 1M output tokens (chat). */
    outputUsd: usdOrNull,
    /** USD per image (image models). */
    imageUsd: usdOrNull,
    /** Image: the sizes to offer (none: no size is sent). */
    sizes: z.array(size).max(20)
  })
  .strict()

export type EndpointModel = z.infer<typeof endpointModelSchema>

export const endpointSchema = z
  .object({
    id: z.string().regex(/^custom-[a-z0-9]{1,33}$/),
    name: z.string().min(1).max(60),
    /** Checked by the main process (checkEndpointBase) before it's saved. */
    base: z.string().min(1).max(500),
    /** Ask for usage in the stream (`stream_options.include_usage`); some servers refuse it. */
    streamUsage: z.boolean(),
    /** The field that limits a reply's length. */
    maxTokensField: z.enum(['max_tokens', 'max_completion_tokens']),
    /** Its terms or privacy page, if you gave one (opens in the browser). */
    termsUrl: z.string().max(500).nullable(),
    models: z.array(endpointModelSchema).max(MAX_ENDPOINT_MODELS),
    /** When its prices last changed (YYYY-MM-DD; the price table's date). */
    pricesSaved: z.string().nullable(),
    /** Removed: hidden, its key deleted; kept so old records keep its name. */
    removed: z.boolean(),
    createdAt: z.number().int().min(0)
  })
  .strict()

export type Endpoint = z.infer<typeof endpointSchema>

/** What Settings may change on an endpoint (its address can't change: remove it and add it again). */
export const endpointPatchSchema = z
  .object({
    name: endpointSchema.shape.name,
    streamUsage: z.boolean(),
    maxTokensField: endpointSchema.shape.maxTokensField,
    termsUrl: endpointSchema.shape.termsUrl,
    models: endpointSchema.shape.models
  })
  .partial()
  .strict()

export type EndpointPatch = z.infer<typeof endpointPatchSchema>

export function isEndpointId(id: string): boolean {
  return id.startsWith(ENDPOINT_PREFIX)
}

/** A new model with nothing entered yet (no prices: unknown). */
export function newEndpointModel(id: string, kind: EndpointModel['kind'] = 'chat'): EndpointModel {
  return {
    id,
    label: id,
    kind,
    tools: false,
    vision: false,
    maxOutput: DEFAULT_MAX_OUTPUT,
    inputUsd: null,
    outputUsd: null,
    imageUsd: null,
    sizes: []
  }
}

/** The prices a model still needs (empty: all entered). */
export function missingPrices(m: EndpointModel): string[] {
  if (m.kind === 'image') return m.imageUsd === null ? ['per image'] : []
  return [...(m.inputUsd === null ? ['input'] : []), ...(m.outputUsd === null ? ['output'] : [])]
}

/** The answer of the models-list read (Settings → Custom endpoints → Read the models list). */
export type EndpointModelsResult =
  { ok: true; ids: string[] } | { ok: false; title: string; message: string }

/** A listed model that runs somewhere else: Ollama's `:cloud` models run on ollama.com. */
export function elsewhereNote(id: string): string | null {
  return id.endsWith(':cloud') ? 'Runs on ollama.com, not this PC' : null
}
