// Validation of settings: what's read from settings.json and every change
// the renderer asks for. A change is merged over the current settings and the
// whole result must be valid, or nothing is saved.

import { LIMITS } from './recipe'
import { z } from 'zod'
import { DEFAULT_SETTINGS, SETTINGS_VERSION, type AppSettings } from './types'
import { EXPORT_FIELDS, GALLERY_SIZE, type ExportField } from './gallery'
import { PRINT_LIMITS, printProblem } from './print'
import { isDatedEntryKey, newModelSchema } from './new-models'

const modelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/, 'Not a model id')
const providerId = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,63}$/, 'Not a provider id')
export const modelRef = z.object({ provider: providerId, model: modelId }).strict()

const optionValue = z.union([z.string().max(200), z.number().finite(), z.boolean()])
const extras = z
  .record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/), optionValue)
  .refine((r) => Object.keys(r).length <= 50, { message: 'Too many options' })
const word = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,30}$/, 'Not an option value')

const size = z.string().regex(/^(auto|\d{2,5}x\d{2,5})$/, 'Write the size as auto or WIDTHxHEIGHT')

/** A video's options (Phase 9b): length in whole seconds, resolution, aspect ratio. */
export const videoOptionsSchema = z
  .object({
    duration: z.number().int().min(1).max(60),
    resolution: z.string().regex(/^\d{3,4}p$|^4k$/, 'Not a resolution'),
    aspectRatio: z.string().regex(/^\d{1,2}:\d{1,2}$/, 'Not an aspect ratio')
  })
  .strict()

export const generationSchema = z.object({
  imageModel: modelRef,
  videoModel: modelRef.nullable(),
  size: size.or(z.string().regex(/^\d{1,2}:\d{1,2}$/, 'Not a size')),
  // The common quality ladder (each model takes some of these; see its capability map).
  quality: z.enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max']),
  count: z.number().int().min(1).max(10),
  format: word,
  background: word,
  mode: z.enum(['chat', 'direct', 'general']),
  stream: z.boolean(),
  partialImages: z.number().int().min(0).max(3),
  extras,
  // Phase 9b: a settings file from before it has none (the defaults).
  video: videoOptionsSchema.default({ ...DEFAULT_SETTINGS.generation.video })
})

export const chatSchema = z.object({
  model: modelRef,
  reasoningEffort: z.union([z.literal('default'), word]),
  systemInstructions: z.string().max(20_000)
})

const usdAmount = z.number().finite().min(0).max(1_000_000)
const budgetSchema = z.object({
  enabled: z.boolean(),
  usd: z.number().finite().min(0.01).max(1_000_000),
  hardStop: z.boolean()
})

/** An IANA time zone this PC knows (e.g. America/Chicago). */
export const timeZoneName = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (tz) => {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz })
        return true
      } catch {
        return false
      }
    },
    { message: 'Not a time zone' }
  )

export const creditSchema = z.object({
  enabled: z.boolean(),
  monthlyUsd: usdAmount,
  renewalDay: z.number().int().min(1).max(31),
  balance: z
    .object({
      usd: z.number().finite().min(-1_000_000).max(1_000_000),
      at: z.number().int().min(0),
      openaiDayUsd: usdAmount.optional()
    })
    .strict()
    .nullable(),
  paidFallback: z.boolean(),
  covers: z.object({ chat: z.boolean(), image: z.boolean(), video: z.boolean() }).strict(),
  // Phase 9a: a settings file from before it has none (the credit doesn't carry over).
  rollsOver: z.boolean().default(false)
})

export const providerSpendingSchema = z.object({
  budget: budgetSchema,
  credit: creditSchema,
  costsProjectId: z
    .string()
    .regex(/^proj_[A-Za-z0-9_-]{1,100}$/, 'An OpenAI project id starts with proj_')
    .nullable(),
  priceOverrides: z
    .array(
      z.object({
        model: z.string().min(1).max(200),
        unit: z.enum([
          'input_token',
          'cached_input_token',
          'cache_write_token',
          'cache_write_long_token',
          'output_token',
          'image_input_token',
          'cached_image_input_token',
          'image_output_token',
          'image_text_input_token',
          'cached_image_text_input_token',
          'video_output_token',
          'image',
          'second',
          'megapixel',
          'credit'
        ]),
        long: z.boolean().optional(),
        usd: z.number().finite().min(0).max(1_000_000)
      })
    )
    .max(500)
    // A settings file from before Phase 8 has none: an empty list (no upgrade needed).
    .default([])
})

export const spendingSchema = z.object({
  askAboveUsd: z.number().finite().min(0).max(10_000),
  dailyCap: z.object({
    enabled: z.boolean(),
    usd: z.number().finite().min(0.01).max(100_000)
  }),
  timeZone: timeZoneName.nullable(),
  warnAt: z.array(z.number().int().min(1).max(100)).max(3),
  overall: budgetSchema,
  // Phase 9b: a settings file from before it has none (on, $5, hard stop).
  video: budgetSchema.default({ ...DEFAULT_SETTINGS.spending.video }),
  // Phase 15: a settings file from before it has none (on, $25, hard stop).
  batch: budgetSchema.default({ ...DEFAULT_SETTINGS.spending.batch }),
  providers: z
    .record(providerId, providerSpendingSchema)
    .refine((r) => Object.keys(r).length <= 50, { message: 'Too many providers' })
})

export const advancedSchema = z.object({ resumableChats: z.boolean() })

export const editsSchema = z.object({
  removeLocation: z.boolean(),
  maxReferenceEdge: z.number().int().min(512).max(8192).nullable(),
  variationCount: z.number().int().min(1).max(10)
})

const refKeyString = z.string().max(300)
export const pickersSchema = z.object({
  favorites: z.array(refKeyString).max(100),
  recent: z.array(refKeyString).max(20)
})

/** {project}, {session}, {date}, {time}, {title}, {model}, {n}; folders with / (no .., no drive). */
/**
 * A project's own pattern (Phase 14a): the same, except {n} isn't required
 * (e.g. just {title}): a taken name still gets a suffix, never overwriting.
 */
export const projectNamePattern = z
  .string()
  .min(1)
  .max(200)
  .refine((p) => !/(^|[\\/])\.\.([\\/]|$)/.test(p) && !/^[A-Za-z]:|^[\\/]/.test(p), {
    message: 'The pattern must stay inside the library folder'
  })

export const namePattern = projectNamePattern.refine(
  (p) => p.includes('{n}') || p.includes('{time}'),
  {
    message: 'Include {n} (or {time}) so names stay unique'
  }
)

const metadataKind = z.enum(['none', 'sidecar', 'png-text'])

const thousandths = z.number().int().min(1).max(PRINT_LIMITS.length)
const inset = z.number().int().min(0).max(PRINT_LIMITS.length)

/** A print size (Phase 14c): lengths in whole thousandths of mm or inches. */
export const printSizeSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    name: z.string().min(1).max(PRINT_LIMITS.name),
    unit: z.enum(['mm', 'in']),
    width: thousandths,
    height: thousandths,
    ppi: z.number().int().min(PRINT_LIMITS.ppi.min).max(PRINT_LIMITS.ppi.max),
    bleed: inset.optional(),
    safeInset: inset.optional(),
    corner: inset.optional()
  })
  .strict()
  .refine((p) => printProblem(p) === null, { message: 'Not a usable print size' })

export const printSettingsSchema = z.object({
  sizes: z.array(printSizeSchema).max(PRINT_LIMITS.sizes)
})

export const librarySchema = z.object({
  folder: z.string().min(3).max(1000).nullable(),
  namePattern,
  autoSave: z.boolean(),
  metadata: metadataKind,
  export: z.object({
    metadata: metadataKind,
    fields: z.array(z.enum(EXPORT_FIELDS as [ExportField, ...ExportField[]])).max(20)
  })
})

export const gallerySchema = z.object({
  view: z.enum(['square', 'fit', 'list']),
  size: z.number().int().min(GALLERY_SIZE.min).max(GALLERY_SIZE.max),
  sort: z.enum(['newest', 'oldest', 'name', 'cost', 'rating']),
  includeUploads: z.boolean()
})

export const phoneSchema = z.object({
  enabled: z.boolean(),
  port: z.number().int().min(1024).max(65535),
  httpsPort: z.number().int().min(1024).max(65535),
  readOnly: z.boolean(),
  confirmOnPc: z.boolean(),
  push: z.boolean()
})

export const animationSchema = z.object({
  format: z.enum(['gif', 'webp', 'mp4', 'webm-vp9', 'webm-av1']),
  fps: z.number().int().min(0).max(LIMITS.fps.max),
  width: z.number().int().min(0).max(LIMITS.width.max),
  plays: z.number().int().min(LIMITS.plays.min).max(LIMITS.plays.max),
  repeat: z.number().int().min(LIMITS.repeat.min).max(LIMITS.repeat.max),
  webpQuality: z.number().int().min(0).max(100),
  webpLossless: z.boolean(),
  frameMs: z.number().int().min(LIMITS.frameMs.min).max(LIMITS.frameMs.max)
})

export const settingsSchema = z.object({
  schemaVersion: z.literal(SETTINGS_VERSION),
  theme: z.enum(['light', 'dark', 'system']),
  restoreLastView: z.boolean(),
  openAtLogin: z.boolean(),
  language: z.literal('en'),
  generation: generationSchema,
  chat: chatSchema,
  spending: spendingSchema,
  advanced: advancedSchema,
  edits: editsSchema,
  pickers: pickersSchema,
  library: librarySchema,
  gallery: gallerySchema,
  data: z.object({ trashRetentionDays: z.number().int().min(0).max(3650) }),
  phone: phoneSchema,
  animation: animationSchema,
  skills: z.object({ off: z.array(z.string().regex(/^[a-z0-9-]{1,64}$/)).max(500) }),
  print: printSettingsSchema,
  // 1.9.0 (the Model manager): a settings file from before it has none.
  models: z
    .object({
      added: z
        .record(
          z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}:[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/),
          newModelSchema
        )
        .refine((r) => Object.keys(r).length <= 200, { message: 'Too many models' })
        // One entry per new model, its family's (round 2 of review, P2 #6):
        // one under a dated id would be saved and never used, so it's refused.
        .superRefine((r, ctx) => {
          for (const k of Object.keys(r))
            if (isDatedEntryKey(k))
              ctx.addIssue({
                code: 'custom',
                path: [k],
                message: 'A dated model has no entry of its own: enter it for its family'
              })
        }),
      hidden: z
        .array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}:[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/))
        .max(1000)
        .default([])
    })
    .strict()
    .default({ added: {}, hidden: [] }),
  // Phase 15: a settings file from before it has none (no main folder yet).
  batch: z
    .object({
      folder: z.string().min(3).max(1000).nullable(),
      real: z.string().min(3).max(1000).nullable().optional()
    })
    .default({ folder: null }),
  onboarded: z.boolean(),
  window: z
    .object({
      width: z.number().int().min(200).max(20_000),
      height: z.number().int().min(200).max(20_000),
      x: z.number().int().optional(),
      y: z.number().int().optional(),
      maximized: z.boolean().optional()
    })
    .optional()
})

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** `patch` over `base`: nested objects merged key by key (one level, like the settings' groups). */
export function mergeSettings(base: AppSettings, patch: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  if (!isObject(patch)) return out
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    const cur = out[k]
    out[k] = isObject(cur) && isObject(v) ? { ...cur, ...v } : v
  }
  return out
}

export class SettingsError extends Error {}

/** The settings after `patch`, or a SettingsError saying what's wrong. */
/**
 * A file's new-model entries without any under a dated id (round 2 of review,
 * P2 #6): Settings refuses those (an earlier 1.9.0 build could save one, and
 * none was ever used), so they're dropped here instead of the whole group
 * falling back to none.
 */
function withoutDatedEntries(raw: Record<string, unknown>): Record<string, unknown> {
  const m = raw.models
  if (!isObject(m) || !isObject(m.added)) return raw
  const added = Object.fromEntries(Object.entries(m.added).filter(([k]) => !isDatedEntryKey(k)))
  return { ...raw, models: { ...m, added } }
}

export function applySettingsPatch(base: AppSettings, patch: unknown): AppSettings {
  const merged = mergeSettings(base, patch)
  const r = settingsSchema.safeParse(merged)
  if (!r.success) {
    const issue = r.error.issues[0]
    throw new SettingsError(
      `${issue?.path.join('.') || 'settings'}: ${issue?.message ?? 'invalid'}`
    )
  }
  return r.data as AppSettings
}

/**
 * Version 1 settings (Phase 1) → version 2: model ids become provider +
 * model (they were all OpenAI's), and OpenAI-only image options (compression,
 * moderation, complexity) move into `extras`. Anything else is kept as is
 * (invalid values are fixed by loadSettings). The settings service keeps a
 * backup copy of the version 1 file (never deleted automatically).
 */
export function migrateSettings(raw: unknown): { value: unknown; from: number | null } {
  if (!isObject(raw)) return { value: raw, from: null }
  const version = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1
  if (version >= SETTINGS_VERSION) return { value: raw, from: null }
  let out: Record<string, unknown> = { ...raw, schemaVersion: SETTINGS_VERSION }
  if (version < 2) out = fromVersion1(raw, out)
  // 2 -> 3 (Phase 5): budgets, credits and the time zone are new fields with
  // defaults (loadSettings fills them in); nothing that's there changes.
  // 3 -> 4 (Phase 6): the phone companion's settings, new with defaults
  // (off, Confirm on PC on); nothing that's there changes.
  // 4 -> 5 (Phase 7): conversion defaults, new with defaults; nothing that's
  // there changes (GIF frames are the image model's own options).
  return { value: out, from: version }
}

function fromVersion1(
  raw: Record<string, unknown>,
  out: Record<string, unknown>
): Record<string, unknown> {
  if (isObject(raw.generation)) {
    const g: Record<string, unknown> = { ...raw.generation }
    const ex: Record<string, unknown> = isObject(g.extras) ? { ...g.extras } : {}
    for (const k of ['compression', 'moderation', 'complexity'])
      if (k in g) {
        ex[k] = g[k]
        delete g[k]
      }
    g.extras = ex
    if (typeof g.imageModel === 'string') g.imageModel = { provider: 'openai', model: g.imageModel }
    if (!('videoModel' in g)) g.videoModel = null
    out.generation = g
  }
  if (isObject(raw.chat) && typeof raw.chat.model === 'string')
    out.chat = { ...raw.chat, model: { provider: 'openai', model: raw.chat.model } }
  return out
}

/**
 * Settings read from disk (after migrateSettings): each group that's valid is
 * kept, anything invalid goes back to its default (a hand-edited file can't
 * stop the app starting).
 */
export function loadSettings(input: unknown): AppSettings {
  const out: Record<string, unknown> = structuredClone(DEFAULT_SETTINGS) as unknown as Record<
    string,
    unknown
  >
  if (!isObject(input)) return out as unknown as AppSettings
  const raw = withoutDatedEntries(input)
  const shape = settingsSchema.shape as Record<string, z.ZodType>
  for (const [key, schema] of Object.entries(shape)) {
    if (!(key in raw)) continue
    const def = out[key]
    const value = isObject(def) && isObject(raw[key]) ? { ...def, ...raw[key] } : raw[key]
    const r = schema.safeParse(value)
    if (r.success) out[key] = r.data
    else if (isObject(def) && isObject(raw[key])) {
      // Keep the group's valid fields.
      const fixed: Record<string, unknown> = { ...def }
      const groupShape = (schema as unknown as { shape?: Record<string, z.ZodType> }).shape ?? {}
      for (const [f, fs] of Object.entries(groupShape)) {
        const fr = fs.safeParse((raw[key] as Record<string, unknown>)[f])
        if (fr.success && fr.data !== undefined) fixed[f] = fr.data
      }
      out[key] = schema.safeParse(fixed).success ? fixed : def
    }
  }
  return out as unknown as AppSettings
}
