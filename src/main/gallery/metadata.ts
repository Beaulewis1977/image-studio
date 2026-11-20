// The metadata the app writes with an image (Phase 4): in a sidecar .json
// next to it, or as text inside a PNG. One function builds it, so the Export
// dialog's preview is exactly what's written. Only the fields you chose are
// included; nothing else about you or your PC is.

import type { Asset } from '@shared/entities'
import type { ExportField } from '@shared/gallery'
import { pngChunk, pngChunks, rebuildPng } from '../edits/png'

/** What's saved with each image as it's made (Settings → Library & files → Metadata). */
export const SAVED_FIELDS: ExportField[] = [
  'prompt',
  'revisedPrompt',
  'model',
  'options',
  'date',
  'cost'
]

/** The PNG text keyword the app's metadata is stored under. */
export const PNG_TEXT_KEY = 'Image Studio'

export interface MetaContext {
  /** The chat's title and the project's name (only with the "chat" field). */
  chat?: string | null
  project?: string | null
  /** Collection names (only with the "tags" field). */
  collections?: string[]
}

/**
 * The metadata object (flat, the same keys the auto-save sidecar has always
 * used, so Import reads both). `app` always says who wrote it.
 */
export function buildMeta(
  a: Asset,
  fields: readonly ExportField[],
  ctx: MetaContext = {}
): Record<string, unknown> {
  const on = new Set(fields)
  const m: Record<string, unknown> = { app: 'Image Studio' }
  if (on.has('prompt') && a.prompt) m.prompt = a.prompt
  if (on.has('revisedPrompt') && a.revisedPrompt) m.revisedPrompt = a.revisedPrompt
  if (on.has('model')) {
    const ref = a.imageRef ?? (a.imageModel ? { provider: 'openai', model: a.imageModel } : null)
    if (ref) {
      m.provider = ref.provider
      m.model = ref.model
    }
    if (a.chatRef) {
      m.chatProvider = a.chatRef.provider
      m.chatModel = a.chatRef.model
    } else if (a.chatModel) m.chatModel = a.chatModel
  }
  if (on.has('options') && a.options && Object.keys(a.options).length) m.options = a.options
  if (on.has('date')) m.createdAt = new Date(a.createdAt).toISOString()
  if (on.has('cost') && a.cost) m.costUsd = a.cost.usd
  if (on.has('chat')) {
    if (ctx.chat) m.chat = ctx.chat
    if (ctx.project) m.project = ctx.project
  }
  if (on.has('tags')) {
    if (a.tags?.length) m.tags = a.tags
    if (a.rating) m.rating = a.rating
    if (ctx.collections?.length) m.collections = ctx.collections
  }
  return m
}

/** The sidecar file's exact text. */
export function sidecarText(meta: Record<string, unknown>): string {
  return `${JSON.stringify(meta, null, 2)}\n`
}

/** The PNG text's exact value (compact JSON). */
export function pngTextValue(meta: Record<string, unknown>): string {
  return JSON.stringify(meta)
}

/**
 * The PNG with the metadata as an iTXt chunk (UTF-8) before IEND. An earlier
 * "Image Studio" text chunk is replaced; every other chunk is kept as it is.
 */
export function withPngText(bytes: Uint8Array, meta: Record<string, unknown>): Buffer {
  const key = Buffer.from(PNG_TEXT_KEY, 'latin1')
  const text = Buffer.from(pngTextValue(meta), 'utf8')
  // keyword \0, compression flag 0, method 0, language "" \0, translated keyword "" \0, text
  const data = Buffer.concat([key, Buffer.from([0, 0, 0, 0, 0]), text])
  const ours = (c: { type: string; data: Buffer }): boolean =>
    (c.type === 'iTXt' || c.type === 'tEXt') &&
    c.data.subarray(0, key.length + 1).equals(Buffer.concat([key, Buffer.from([0])]))
  const png = rebuildPng(bytes, (c) => (ours(c) ? null : undefined))
  const iend = png.length - 12
  if (png.toString('latin1', iend + 4, iend + 8) !== 'IEND') throw new Error('The PNG has no end.')
  return Buffer.concat([png.subarray(0, iend), pngChunk('iTXt', data), png.subarray(iend)])
}

/** The app's metadata inside a PNG (null: none). */
export function readPngText(bytes: Uint8Array): Record<string, unknown> | null {
  const key = Buffer.from(`${PNG_TEXT_KEY}\0`, 'latin1')
  for (const c of pngChunks(bytes)) {
    if (c.type !== 'iTXt' || !c.data.subarray(0, key.length).equals(key)) continue
    // Skip the flags (2 bytes), then the language tag and translated keyword (each ends in \0).
    let o = key.length + 2
    o = c.data.indexOf(0, o) + 1
    o = c.data.indexOf(0, o) + 1
    try {
      return JSON.parse(c.data.subarray(o).toString('utf8')) as Record<string, unknown>
    } catch {
      return null
    }
  }
  return null
}
