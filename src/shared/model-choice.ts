// Which chat and image model a send uses (1.9.0, the Model manager; approved
// 2026-12-13). A model that's hidden in Settings, no longer in its
// provider's list (the list was read and it isn't there: the 21 unmapped
// OpenAI models 1.8.4 offered with guessed options too) or shut down isn't
// used: the send falls back to your default, then the app's own default,
// then a recommended model, and says so. Your choice stays where you made it
// (a chat, a project, a preset), so unhiding brings it back. Pure.

import { isShutDown } from './dates'
import { findModel, sameRef, type Catalog, type ModelInfo, type ModelRef } from './providers/types'

export type SwapKind = 'chat' | 'image'

/** Why a model isn't used: you hid it, or it isn't offered any more. null: it's usable. */
export function unusableWhy(
  catalog: Catalog | null,
  ref: ModelRef | null | undefined,
  kind: SwapKind,
  now: Date = new Date()
): 'hidden' | 'gone' | null {
  if (!catalog || !ref) return null
  const m = findModel(catalog, ref)
  if (m?.hidden) return 'hidden'
  if (m)
    return isShutDown(m.shutdownDate, now) || !(kind === 'chat' ? m.chat : m.image) ? 'gone' : null
  // Not in the catalog: gone only when its provider's list was read (a list
  // not read yet, or no key, changes nothing).
  const p = catalog.providers.find((x) => x.id === ref.provider)
  return p?.hasKey && p.fetchedAt ? 'gone' : null
}

function usable(m: ModelInfo, kind: SwapKind, keyed: Set<string>, now: Date): boolean {
  return (
    keyed.has(m.ref.provider) &&
    !m.hidden &&
    !!(kind === 'chat' ? m.chat : m.image) &&
    !isShutDown(m.shutdownDate, now)
  )
}

/** What's used instead: the first usable of `preferred`, then a recommended model, then any known one. */
export function fallbackModel(
  catalog: Catalog | null,
  kind: SwapKind,
  preferred: readonly ModelRef[],
  now: Date = new Date()
): ModelInfo | undefined {
  if (!catalog) return undefined
  const keyed = new Set(catalog.providers.filter((p) => p.hasKey).map((p) => p.id))
  for (const r of preferred) {
    const m = findModel(catalog, r)
    if (m && usable(m, kind, keyed, now)) return m
  }
  const all = catalog.models.filter((m) => usable(m, kind, keyed, now))
  return all.find((m) => m.recommended && m.known) ?? all.find((m) => m.known) ?? all[0]
}

export interface ModelSwap {
  kind: SwapKind
  from: ModelRef
  to: ModelRef
  /** "GPT-7 Nova is hidden or no longer offered, so GPT-6.2 Sol was used." */
  note: string
}

/** The note for a swap (one wording for hidden and no-longer-offered models). */
export function swapNote(catalog: Catalog | null, from: ModelRef, to: ModelRef): string {
  const label = (r: ModelRef): string => findModel(catalog, r)?.label ?? r.model
  return `${label(from)} is hidden or no longer offered, so ${label(to)} was used.`
}

/** The model to use for `ref`, or null when it's usable as it is (or nothing else is). */
export function swapFor(
  catalog: Catalog | null,
  ref: ModelRef | null | undefined,
  kind: SwapKind,
  preferred: readonly ModelRef[],
  now: Date = new Date()
): ModelSwap | null {
  if (!ref || !unusableWhy(catalog, ref, kind, now)) return null
  const to = fallbackModel(catalog, kind, preferred, now)
  if (!to || sameRef(to.ref, ref)) return null
  return { kind, from: ref, to: to.ref, note: swapNote(catalog, ref, to.ref) }
}

/**
 * A send's chat and image models, swapped where one isn't usable. Only the
 * models the mode uses: the chat model unless it's Direct, the image model
 * unless it's General or a Direct video.
 */
export function swapsFor(
  catalog: Catalog | null,
  send: {
    mode: string
    directVideo?: boolean
    chatModel: ModelRef
    imageModel: ModelRef
  },
  preferred: { chat: readonly ModelRef[]; image: readonly ModelRef[] },
  now: Date = new Date()
): ModelSwap[] {
  const out: ModelSwap[] = []
  if (send.mode !== 'direct') {
    const s = swapFor(catalog, send.chatModel, 'chat', preferred.chat, now)
    if (s) out.push(s)
  }
  if (send.mode !== 'general' && !(send.mode === 'direct' && send.directVideo)) {
    const s = swapFor(catalog, send.imageModel, 'image', preferred.image, now)
    if (s) out.push(s)
  }
  return out
}
