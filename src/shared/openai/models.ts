// The model pickers' lists: GET /v1/models (what the key can use) matched to
// the capability map (what each model can do). Pure functions.

import {
  CHAT_FAMILIES,
  chatCapabilities,
  fallbackChatCapabilities,
  fallbackImageCapabilities,
  familyOf,
  IMAGE_FAMILIES,
  imageCapabilities,
  looksLikeChatModel,
  looksLikeImageModel,
  SHUT_DOWN_MODELS,
  type ChatCapabilities,
  type ImageCapabilities
} from './capabilities'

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
  /** In the capability map (false: a newer model, offered with common options only). */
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
  caps: ChatCapabilities
}

export interface ModelCatalog {
  fetchedAt: number
  image: ImageModelOption[]
  chat: ChatModelOption[]
  /** Models the key lists that aren't image or chat models (embeddings, audio…). */
  otherCount: number
  /** Listed but already shut down (never offered). */
  shutDown: string[]
}

/** YYYY-MM-DD of a shutdown_date value (date string or unix seconds), or undefined. */
export function normalizeDate(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v))
    return new Date(v * 1000).toISOString().slice(0, 10)
  if (typeof v !== 'string' || !v.trim()) return undefined
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v.trim())
  if (m) return m[1]
  const t = Date.parse(v)
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().slice(0, 10)
}

/** Today (YYYY-MM-DD, UTC) is on or after the shutdown date. */
export function isShutDown(date: string | undefined, now: Date): boolean {
  return !!date && now.toISOString().slice(0, 10) >= date
}

/** Days until a shutdown date (0 on the day), for the "retiring" warning. */
export function daysUntil(date: string, now: Date): number {
  const end = Date.parse(`${date}T00:00:00Z`)
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`)
  return Math.round((end - today) / 86_400_000)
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
    const isImage = !!ic || looksLikeImageModel(id)
    const isChat = !isImage && (!!cc || looksLikeChatModel(id))
    const mapShutdown = SHUT_DOWN_MODELS[id] ?? SHUT_DOWN_MODELS[familyOf(id)]
    const shutdownDate = listedShutdown ?? mapShutdown ?? ic?.shutdownDate ?? cc?.shutdownDate
    if ((isImage || isChat || mapShutdown) && (mapShutdown || isShutDown(shutdownDate, now))) {
      shutDown.push(id)
      continue
    }
    const snapshot = familyOf(id) !== id
    if (isImage) {
      const caps = ic ?? fallbackImageCapabilities(id)
      image.push({
        kind: 'image',
        id,
        label: snapshot ? `${caps.label} (${id.slice(familyOf(id).length + 1)})` : caps.label,
        blurb: caps.blurb,
        known: !!ic,
        snapshot,
        shutdownDate,
        recommended: !!ic?.recommended && !snapshot,
        caps
      })
    } else if (isChat) {
      const caps = cc ?? fallbackChatCapabilities(id)
      chat.push({
        kind: 'chat',
        id,
        label: snapshot ? `${caps.label} (${id.slice(familyOf(id).length + 1)})` : caps.label,
        blurb: caps.blurb,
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

/** Options for a model id that may not be in the catalog (e.g. no key yet, or not listed). */
export function imageCapsFor(id: string): ImageCapabilities {
  return imageCapabilities(id) ?? fallbackImageCapabilities(id)
}

export function chatCapsFor(id: string): ChatCapabilities {
  return chatCapabilities(id) ?? fallbackChatCapabilities(id)
}

/** "Retiring Dec 1, 2026 (14 days)" style warning, or null. */
export function retirementNote(date: string | undefined, now: Date): string | null {
  if (!date) return null
  const d = daysUntil(date, now)
  if (d < 0) return `Shut down on ${formatDay(date)}`
  const when = d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`
  return `Retiring ${formatDay(date)} (${when})`
}

export function formatDay(date: string): string {
  const t = Date.parse(`${date}T12:00:00Z`)
  if (Number.isNaN(t)) return date
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  })
}
