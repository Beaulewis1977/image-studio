// Validation of settings: what's read from settings.json and every change
// the renderer asks for. A change is merged over the current settings and the
// whole result must be valid, or nothing is saved.

import { z } from 'zod'
import { DEFAULT_SETTINGS, type AppSettings } from './types'

const modelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/, 'Not a model id')

const size = z.string().regex(/^(auto|\d{2,5}x\d{2,5})$/, 'Write the size as auto or WIDTHxHEIGHT')

export const generationSchema = z.object({
  imageModel: modelId,
  size,
  quality: z.enum(['auto', 'low', 'medium', 'high', 'xhigh', 'max']),
  count: z.number().int().min(1).max(10),
  format: z.enum(['png', 'webp', 'jpeg', 'gif', 'svg']),
  compression: z.number().int().min(0).max(100),
  background: z.enum(['auto', 'opaque', 'transparent']),
  moderation: z.enum(['auto', 'low']),
  complexity: z.enum(['low', 'medium', 'high']),
  mode: z.enum(['chat', 'direct']),
  stream: z.boolean(),
  partialImages: z.number().int().min(0).max(3)
})

export const chatSchema = z.object({
  model: modelId,
  reasoningEffort: z.enum(['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  systemInstructions: z.string().max(20_000)
})

/** {project}, {session}, {date}, {time}, {title}, {model}, {n}; folders with / (no .., no drive). */
export const namePattern = z
  .string()
  .min(1)
  .max(200)
  .refine((p) => !/(^|[\\/])\.\.([\\/]|$)/.test(p) && !/^[A-Za-z]:|^[\\/]/.test(p), {
    message: 'The pattern must stay inside the library folder'
  })
  .refine((p) => p.includes('{n}') || p.includes('{time}'), {
    message: 'Include {n} (or {time}) so names stay unique'
  })

export const librarySchema = z.object({
  folder: z.string().min(3).max(1000).nullable(),
  namePattern,
  autoSave: z.boolean(),
  metadata: z.enum(['none', 'sidecar', 'png-text'])
})

export const settingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  restoreLastView: z.boolean(),
  language: z.literal('en'),
  generation: generationSchema,
  chat: chatSchema,
  library: librarySchema,
  data: z.object({ trashRetentionDays: z.number().int().min(0).max(3650) }),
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
 * Settings read from disk: each group that's valid is kept, anything invalid
 * goes back to its default (a hand-edited file can't stop the app starting).
 */
export function loadSettings(raw: unknown): AppSettings {
  const out: Record<string, unknown> = structuredClone(DEFAULT_SETTINGS) as unknown as Record<
    string,
    unknown
  >
  if (!isObject(raw)) return out as unknown as AppSettings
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
