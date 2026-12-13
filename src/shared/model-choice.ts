// Whether a send's chat and image models can be used (1.9.0, the Model
// manager; round 1 of its review, approved 2026-12-13: a refusal, never a
// fallback). A model that's hidden in Settings, shut down, or not on its
// provider's list once the list was read (the 21 unmapped OpenAI models 1.8.4
// offered with guessed options too) is never swapped for another: the
// estimate and Send say so, and nothing is sent until you pick another.
// Pure.

import { isShutDown } from './dates'
import { findModel, type Catalog, type ModelRef } from './providers/types'

export type ModelUse = 'chat' | 'image'

/** Why a model can't be used: you hid it, or it isn't available. null: it can. */
export function unusableWhy(
  catalog: Catalog | null,
  ref: ModelRef | null | undefined,
  kind: ModelUse,
  now: Date = new Date()
): 'hidden' | 'gone' | null {
  if (!catalog || !ref) return null
  const m = findModel(catalog, ref)
  if (m?.hidden) return 'hidden'
  if (m)
    return isShutDown(m.shutdownDate, now) || !(kind === 'chat' ? m.chat : m.image) ? 'gone' : null
  // Not in the catalog: unavailable only when its provider's list was read (a
  // list not read yet, or no key, changes nothing).
  const p = catalog.providers.find((x) => x.id === ref.provider)
  return p?.hasKey && p.fetchedAt ? 'gone' : null
}

function label(catalog: Catalog | null, ref: ModelRef): string {
  return findModel(catalog, ref)?.label ?? ref.model
}

/** Where it's chosen (a default, a project, a preset, the composer): why it won't send. */
export function unusableNote(
  catalog: Catalog | null,
  ref: ModelRef | null | undefined,
  kind: ModelUse,
  now: Date = new Date()
): string | null {
  const why = unusableWhy(catalog, ref, kind, now)
  if (!why || !ref) return null
  return `${label(catalog, ref)} ${why === 'hidden' ? 'is hidden' : 'isn’t available'}: messages with it won’t send until you pick another model.`
}

/**
 * Why a send can't go (null: it can): the chat model unless it's Direct, the
 * image model unless it's General or a Direct video.
 */
export function modelProblem(
  catalog: Catalog | null,
  send: { mode: string; directVideo?: boolean; chatModel: ModelRef; imageModel: ModelRef },
  now: Date = new Date()
): string | null {
  const refs: [ModelRef, ModelUse][] = []
  if (send.mode !== 'direct') refs.push([send.chatModel, 'chat'])
  if (send.mode !== 'general' && !(send.mode === 'direct' && send.directVideo))
    refs.push([send.imageModel, 'image'])
  for (const [ref, kind] of refs)
    if (unusableWhy(catalog, ref, kind, now))
      return `${label(catalog, ref)} is hidden or not available: pick another model.`
  return null
}
