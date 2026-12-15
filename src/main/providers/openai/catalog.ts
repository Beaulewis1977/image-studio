// OpenAI's models: GET /v1/models (what the key can use) matched to the
// capability map (what each model can do). Pure functions. toModelInfo (in
// model-info.ts) turns these into the app's common ModelInfo.

import {
  CHAT_FAMILIES,
  chatCapabilities,
  familyOf,
  IMAGE_FAMILIES,
  imageCapabilities,
  isNewChatModel,
  SHUT_DOWN_MODELS,
  type ChatCapabilities,
  type ImageCapabilities
} from './capabilities'
import { isShutDown, normalizeDate } from '@shared/dates'

/** One entry of GET /v1/models (https://developers.openai.com/api/reference/resources/models/methods/list). */
export interface ApiModel {
  id: string
  object?: 'model'
  created: number
  owned_by: string
  /** A date string, or null when no shutdown has been announced. */
  shutdown_date?: string | null
}

export interface ModelListResponse {
  object: 'list'
  data: ApiModel[]
}

interface OptionBase {
  id: string
  label: string
  blurb: string
  /** In the capability map (false: a new chat model, offered with no guessed options). */
  known: boolean
  /** A dated snapshot of a family (`…-2026-09-08`). */
  snapshot: boolean
  /** Planned shutdown (YYYY-MM-DD), from /v1/models or the map. */
  shutdownDate?: string
  recommended: boolean
}

export interface ImageModelOption extends OptionBase {
  kind: 'image'
  caps: ImageCapabilities
}

export interface ChatModelOption extends OptionBase {
  kind: 'chat'
  /** null: a new chat model the map doesn't know (src/shared/new-models.ts). */
  caps: ChatCapabilities | null
}

export interface ModelCatalog {
  fetchedAt: number
  image: ImageModelOption[]
  chat: ChatModelOption[]
  /** Models the key lists that aren't offered (embeddings, audio, unmapped image models…). */
  otherCount: number
  /** Listed but already shut down (never offered). */
  shutDown: string[]
}

function orderIn(list: { family: string }[], id: string): number {
  const i = list.findIndex((f) => f.family === familyOf(id))
  return i < 0 ? list.length : i
}

function byFamilyOrder<T extends OptionBase>(list: { family: string }[]) {
  return (a: T, b: T): number =>
    orderIn(list, a.id) - orderIn(list, b.id) ||
    Number(a.snapshot) - Number(b.snapshot) ||
    // Newest snapshot first.
    b.id.localeCompare(a.id)
}

export function buildCatalog(
  models: ApiModel[],
  now: Date,
  fetchedAt = now.getTime()
): ModelCatalog {
  const image: ImageModelOption[] = []
  const chat: ChatModelOption[] = []
  const shutDown: string[] = []
  let otherCount = 0
  const seen = new Set<string>()
  for (const m of models) {
    if (!m || typeof m.id !== 'string' || seen.has(m.id)) continue
    seen.add(m.id)
    const id = m.id
    const listedShutdown = normalizeDate(m.shutdown_date)
    const ic = imageCapabilities(id)
    const cc = chatCapabilities(id)
    // An image model the map doesn't know is never offered (1.9.0): new image
    // models come in their own checked releases.
    const isImage = !!ic
    const isNew = !ic && !cc && isNewChatModel(id, listedShutdown)
    const isChat = !isImage && (!!cc || isNew)
    const mapShutdown = SHUT_DOWN_MODELS[id] ?? SHUT_DOWN_MODELS[familyOf(id)]
    const shutdownDate = listedShutdown ?? mapShutdown ?? ic?.shutdownDate ?? cc?.shutdownDate
    if ((isImage || isChat || mapShutdown) && (mapShutdown || isShutDown(shutdownDate, now))) {
      shutDown.push(id)
      continue
    }
    const snapshot = familyOf(id) !== id
    if (ic) {
      const caps = ic
      image.push({
        kind: 'image',
        id,
        label: snapshot ? `${caps.label} (${id.slice(familyOf(id).length + 1)})` : caps.label,
        blurb: caps.blurb,
        known: true,
        snapshot,
        shutdownDate,
        recommended: !!ic?.recommended && !snapshot,
        caps
      })
    } else if (isChat) {
      const caps = cc ?? null
      const label = caps?.label ?? familyOf(id)
      chat.push({
        kind: 'chat',
        id,
        label: snapshot ? `${label} (${id.slice(familyOf(id).length + 1)})` : label,
        blurb: caps?.blurb ?? 'New: not in the app’s model list yet',
        known: !!cc,
        snapshot,
        shutdownDate,
        recommended: !!cc?.recommended && !snapshot,
        caps
      })
    } else otherCount++
  }
  image.sort(byFamilyOrder(IMAGE_FAMILIES))
  chat.sort(byFamilyOrder(CHAT_FAMILIES))
  return { fetchedAt, image, chat, otherCount, shutDown: shutDown.sort() }
}

/** A mapped image model's options (throws for a model the map doesn't know). */
export function imageCapsFor(id: string): ImageCapabilities {
  const c = imageCapabilities(id)
  if (!c) throw new Error(`Not a mapped image model: ${id}`)
  return c
}

/** A mapped chat model's options (throws for a model the map doesn't know). */
export function chatCapsFor(id: string): ChatCapabilities {
  const c = chatCapabilities(id)
  if (!c) throw new Error(`Not a mapped chat model: ${id}`)
  return c
}
