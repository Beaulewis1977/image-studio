// A card that asks for your OK (1.10.2): an OK counts only for the card it
// was given on. Every card you can OK (a waiting message, a Retry, a Next
// step and a tool card) gets its own id when it's shown, and an OK names the
// card it was given on: an OK for any other card isn't counted (nothing is
// approved, held or sent). Skip, Cancel and Remove need no id (they never
// spend).
//
// A waiting message's or a Retry's card also binds the request it was worked
// out for (its fingerprint, `binds`): your OK counts only while the request
// still has it, so an edit, a price change or an app update asks again with a
// fresh card. What isn't in it may still change without asking again: in Chat
// and General mode the chat's own context (replies that finish while it
// waits, the chat's files, skills, project and system instructions), budgets
// and credit (a new reason asks), and the limit settings (1.9.1's final check).

import { createHash, randomUUID } from 'node:crypto'
import type { ConfirmNeed, Draft } from '@shared/chat'
import type { PriceTables } from '@shared/pricing'
import type { ImageOptions, VideoOptions } from '../providers/types'
import { covering, type Approval } from './runtime'

/** An OK given on a card that isn't the one showing now. */
export const CARD_CHANGED =
  'This card changed before your OK reached it, so that OK wasn’t counted. Check the card again.'

/** Said first on a fresh card that follows an OK for another fingerprint. */
export const CHANGED_SINCE_OK =
  'Changed since your OK (the message, a price or an app update), so it asks again.'

/**
 * The card as it's shown: with an id of its own (a new one each time it's
 * shown) and, for a waiting message or a Retry, the request it binds.
 */
export function showCard(need: ConfirmNeed, binds?: string): ConfirmNeed {
  return { ...need, card: randomUUID(), ...(binds ? { binds } : {}) }
}

/**
 * Throws unless `named` is the card showing now. A card with no id (saved
 * before 1.10.2) is handled by the caller: its OK approves nothing.
 */
export function checkCard(shown: ConfirmNeed | undefined, named: string | undefined): void {
  if (shown?.card && shown.card !== named) throw new Error(CARD_CHANGED)
}

/** What a waiting message's or a Retry's card binds (its fingerprint's parts). */
export interface BoundRequest {
  /** The app's version: an update asks again once. */
  version: string
  /** The message as it's sent: its text, attachments, files and options. */
  draft: Draft
  /** Its image options as fitted to its image model. */
  image: ImageOptions
  /** A Direct clip's options as fitted (its length and resolution), else null. */
  video: VideoOptions | null
  /** Every price table the app uses now (bundled, yours, endpoints', new models'). */
  prices: PriceTables
}

/** JSON with every object's keys in order, so the same request always reads the same. */
function canonical(v: unknown): string {
  if (Array.isArray(v))
    return `[${v.map((x) => (x === undefined ? 'null' : canonical(x))).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

/**
 * What your OK covers for this request: the items its card showed when it
 * bound this same request, and (a backstop) in Direct mode only while what
 * would be held (an image's estimate, a clip's bound) is no more than the
 * card showed. Otherwise nothing: a fresh card asks.
 */
export function okCovers(
  a: Approval | undefined,
  binds: string | undefined,
  held: { usd: number; direct: boolean }
): Set<string> {
  const items = covering(a, binds)
  if (items.size && held.direct && a?.shownUsd !== undefined && held.usd > a.shownUsd + 1e-9)
    return new Set()
  return items
}

/** The request's fingerprint: a hash (no text, key or price in it). */
export function requestBinds(r: BoundRequest): string {
  return createHash('sha256').update(canonical(r)).digest('hex')
}
