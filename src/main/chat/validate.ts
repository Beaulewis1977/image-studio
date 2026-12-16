// Checking what the window sends for chats (every value from the renderer is
// checked before it's used).

import { z } from 'zod'
import type { Draft, SendOptionsPatch } from '@shared/chat'
import type { PresetInput, ProjectPatch } from '@shared/api'
import type { ModelRef } from '@shared/providers/types'
import {
  modelRef,
  printSizeSchema,
  projectNamePattern,
  videoOptionsSchema
} from '@shared/settings-schema'

const word = z.string().regex(/^[a-z0-9][a-z0-9_:-]{0,30}$/)
const size = z.string().regex(/^(auto|\d{2,5}x\d{2,5}|\d{1,2}:\d{1,2})$/)
const optionValue = z.union([z.string().max(200), z.number().finite(), z.boolean()])

const imageOptions = z.object({
  size,
  quality: word,
  count: z.number().int().min(1).max(10),
  format: word,
  background: word,
  partialImages: z.number().int().min(0).max(3),
  extras: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/), optionValue)
})

const sendOptions = z.object({
  mode: z.enum(['chat', 'direct', 'general']),
  chatModel: modelRef,
  imageModel: modelRef,
  videoModel: modelRef.nullable(),
  image: imageOptions,
  video: videoOptionsSchema.optional(),
  directVideo: z.boolean().optional(),
  reasoningEffort: z.union([z.literal('default'), word]),
  stream: z.boolean(),
  // Phase 14a: pinned skills (names only; turned-off or unknown ones are ignored when sent).
  skills: z
    .array(z.string().regex(/^[a-z0-9-]{1,64}$/))
    .max(20)
    .optional(),
  appImageTools: z.boolean().optional(),
  // Phase 14c: the print size picked (a copy; it only set image.size).
  print: printSizeSchema.nullable().optional()
})

const refPurpose = z.enum(['style', 'subject', 'item', 'layout', 'colours', 'background', 'other'])
const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/)
const attachment = z.object({
  assetId: id,
  role: z.enum(['edit', 'reference']),
  sendAssetId: id.optional(),
  changes: z
    .array(z.enum(['no-location', 'png', 'smaller']))
    .max(3)
    .optional(),
  maskId: id.optional(),
  markupId: id.optional(),
  // Phase 14b: what a reference is for, and a note (cleaned when it's kept).
  purpose: refPurpose.optional(),
  note: z.string().max(1000).optional()
})

const draft = sendOptions.extend({
  text: z.string().max(100_000),
  steer: z.boolean().optional(),
  attachments: z.array(attachment).max(32).optional(),
  /** Files to discuss (Phase 11): their upload ids (at most 10 is checked when it's sent). */
  files: z.array(id).max(32).optional(),
  // An image card action's message. Never an Upscale (1.10.0, round 1 of the
  // review): that's made only by Upscale on a chat's image card, on the PC
  // (chat:runAction), never sent as a message from the window or the phone.
  action: z
    .object({ kind: z.enum(['variation', 'regenerate', 'background']), sourceId: id })
    .optional(),
  preset: z
    .object({ id, name: z.string().max(200) })
    .strict()
    .optional(),
  animate: z.object({ sourceId: id.nullable() }).strict().optional(),
  // The Name box (Phase 14a): made safe when it's used.
  fileName: z.string().max(200).optional(),
  // Phase 14b: "Write the prompt", and a Direct prompt that came from it.
  helper: z.boolean().optional(),
  helperLayer: z.enum(['mask', 'markup']).optional(),
  promptBy: id.optional(),
  again: id.optional()
})

export function checkDraft(v: unknown): Draft {
  const r = draft.safeParse(v)
  if (!r.success) throw new Error(`Invalid message: ${r.error.issues[0]?.path.join('.') ?? ''}`)
  return r.data as Draft
}

/** A change to a chat's own choices (image options in part). */
export function checkOverrides(v: unknown): SendOptionsPatch {
  const r = sendOptions.extend({ image: imageOptions.partial() }).partial().strict().safeParse(v)
  if (!r.success) throw new Error('Invalid options')
  return r.data as SendOptionsPatch
}

export function checkRef(v: unknown): ModelRef {
  const r = modelRef.safeParse(v)
  if (!r.success) throw new Error('Invalid model')
  return r.data
}

export function checkId(v: unknown, name = 'id'): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(v)) throw new Error(`Invalid ${name}`)
  return v
}

/** A reply item key (a provider's call or item id, or the app's own). */
export function checkKey(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || !/^[A-Za-z0-9_#:.-]{1,200}$/.test(v)) throw new Error('Invalid item')
  return v
}

/** A project's defaults: a chat's options, image options in part, and add-on tool settings. */
const projectDefaults = sendOptions
  .extend({ image: imageOptions.partial() })
  .partial()
  .extend({
    tools: z
      .record(
        z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/),
        z.object({ enabled: z.boolean().optional() }).strict()
      )
      .refine((r) => Object.keys(r).length <= 100)
      .optional(),
    namePattern: projectNamePattern.optional()
  })
  .strict()

const projectPatch = z
  .object({
    name: z.string().max(500),
    description: z.string().max(2000),
    color: z.enum(['violet', 'amber', 'sky', 'rose', 'emerald', 'slate']),
    icon: z.string().regex(/^[a-z0-9-]{1,40}$/),
    instructions: z.string().max(20_000),
    defaults: projectDefaults,
    references: z
      .array(
        z
          .object({
            assetId: id,
            use: z.enum(['always', 'available']),
            purpose: refPurpose.optional(),
            note: z.string().max(1000).optional()
          })
          .strict()
      )
      .max(16)
  })
  .partial()
  .strict()

export type { PresetInput, ProjectPatch }

export function checkProjectPatch(v: unknown): ProjectPatch {
  const r = projectPatch.safeParse(v ?? {})
  if (!r.success) throw new Error(`Invalid project: ${r.error.issues[0]?.path.join('.') ?? ''}`)
  return r.data as ProjectPatch
}

const presetInput = z
  .object({
    id: id.optional(),
    name: z.string().max(200),
    projectId: id.nullable(),
    text: z.string().max(10_000),
    position: z.enum(['before', 'after']),
    // The image options it sets may be some of them (a starter preset's, Phase 14b).
    options: sendOptions.extend({ image: imageOptions.partial() }).partial().optional(),
    // Phase 14b: reference images it attaches (cleaned when it's saved). An
    // older preset's template fields (role, maskId, sendAssetId: templates
    // come in 14c) are dropped, never the image.
    references: z
      .array(
        z.object({
          assetId: id,
          purpose: refPurpose.optional(),
          note: z.string().max(1000).optional()
        })
      )
      .max(16)
      .optional(),
    // Phase 14c: its template (left out: the stored one stays; null: removed).
    template: z
      .object({
        assetId: id,
        sendAssetId: id.optional(),
        maskId: id.optional(),
        note: z.string().max(1000).optional()
      })
      .strict()
      .nullable()
      .optional()
  })
  .strict()

export function checkPresetInput(v: unknown): PresetInput {
  const r = presetInput.safeParse(v)
  if (!r.success) throw new Error(`Invalid preset: ${r.error.issues[0]?.path.join('.') ?? ''}`)
  return r.data as PresetInput
}

export function checkIds(v: unknown, name = 'id', max = 1000): string[] {
  if (!Array.isArray(v) || v.length > max) throw new Error(`Invalid ${name} list`)
  return v.map((x) => checkId(x, name))
}
