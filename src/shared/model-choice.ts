// Whether the models a request uses can be used (1.9.0, the Model manager;
// round 1 of its review, approved 2026-12-13: a refusal, never a fallback;
// round 2: one check, made where money is held). A model that's hidden in
// Settings, shut down, no longer offered, missing from a models list that was
// read, or whose provider (a custom endpoint you removed) is gone, is never
// swapped for another: the estimate and Send say so, and nothing is sent until
// you pick another.
//
// "Hidden" is your saved list (Settings → models.hidden, by `provider:model`),
// matched by id: it holds whether or not a models list has been read. The
// catalog carries a copy of that list so the pickers and the phone read the
// same one; the chat service passes the saved list itself. Pure.

import { isShutDown } from './dates'
import { findModel, refKey, type Catalog, type ModelRef } from './providers/types'

export type ModelUse = 'chat' | 'image' | 'video'

/** One model a request will use, and what for (its routing decides the list). */
export interface UsedModel {
  ref: ModelRef
  use: ModelUse
  /**
   * false: an option names it (your saved choice) but doesn't offer it any
   * more, so it's unavailable (round 3 of the review: never coerced to the
   * option's default).
   */
  offered?: false
}

/**
 * Why a model can't be used: you hid it, or it isn't available. null: it can.
 * `hidden`: your saved list (the catalog's copy unless given).
 */
export function unusableWhy(
  catalog: Catalog | null,
  ref: ModelRef | null | undefined,
  kind: ModelUse,
  now: Date = new Date(),
  hidden: readonly string[] = catalog?.hidden ?? []
): 'hidden' | 'gone' | null {
  if (!ref) return null
  if (hidden.includes(refKey(ref))) return 'hidden'
  if (!catalog) return null
  // Its provider isn't here, or it's a custom endpoint you removed: gone, with
  // or without a models list (round 2, P2 #5).
  const p = catalog.providers.find((x) => x.id === ref.provider)
  if (!p || p.removed) return 'gone'
  const m = findModel(catalog, ref)
  if (m) return isShutDown(m.shutdownDate, now) || !m[kind] ? 'gone' : null
  // Not in the catalog: unavailable when its provider's list is known: a
  // custom endpoint's (the models you set up), or one read with a key. A list
  // not read yet changes nothing.
  return p.kind === 'custom' || (p.hasKey && p.fetchedAt) ? 'gone' : null
}

/** Its label: from the catalog, else a removed endpoint's saved one, else its id. */
function label(catalog: Catalog | null, ref: ModelRef): string {
  const saved = catalog?.providers.find((p) => p.id === ref.provider)?.removed?.labels
  return (
    findModel(catalog, ref)?.label ??
    (saved && Object.hasOwn(saved, ref.model) ? saved[ref.model] : undefined) ??
    ref.model
  )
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
 * Why a request can't go (null: it can): the first of the models it uses
 * that's hidden or not available. `hidden`: your saved list.
 */
export function modelRefusal(
  catalog: Catalog | null,
  hidden: readonly string[],
  uses: readonly UsedModel[],
  now: Date = new Date()
): string | null {
  for (const u of uses)
    if (u.offered === false || unusableWhy(catalog, u.ref, u.use, now, hidden))
      return `${label(catalog, u.ref)} is hidden or not available: pick another model.`
  return null
}
