// "Reuse in Direct" (Phase 14a, "What was sent"): hands an image's prompt,
// model, settings and input images to its chat's composer in Direct mode.
// Nothing is sent: you read it, change what you like and press Send.

import { useEffect } from 'react'
import type { ImageOptionValues } from '@shared/options'
import type { ModelRef } from '@shared/providers/types'
import type { RefPurpose } from '@shared/edits'

export interface ReusePick {
  prompt: string
  /** "Use in Direct" from a prompt helper reply (Phase 14b): recorded when the message is sent. */
  promptBy?: string
  /** Only the prompt (and Direct mode): the tray, masks and settings stay (Phase 14b's Use in Direct). */
  textOnly?: true
  imageModel?: ModelRef
  image?: Partial<ImageOptionValues>
  /** The images that went, in order: the first is the edited one for an edit. */
  inputs: {
    assetId: string
    role: 'edit' | 'reference'
    /** The copy that went, when it wasn't the image itself (no location, a PNG copy…). */
    sendAssetId?: string
    maskId?: string
    markupId?: string
    /** Its use and note (Phase 14b). */
    purpose?: RefPurpose
    note?: string
  }[]
}

const pending = new Map<string, ReusePick>()
const boxes = new Map<string, (p: ReusePick) => void>()

/** Fill this chat's composer (it takes it when it's shown). */
export function reuseInComposer(sessionId: string, pick: ReusePick): void {
  const box = boxes.get(sessionId)
  if (box) box(pick)
  else pending.set(sessionId, pick)
}

/** The composer's side: called with each request for this chat. */
export function useReuseInbox(sessionId: string | null, fn: (p: ReusePick) => void): void {
  useEffect(() => {
    const key = sessionId ?? ''
    boxes.set(key, fn)
    const p = pending.get(key)
    if (p) fn(p)
    pending.delete(key)
    return () => {
      if (boxes.get(key) === fn) boxes.delete(key)
    }
  }, [sessionId, fn])
}

const IMAGE_KEYS = ['size', 'quality', 'count', 'format', 'background'] as const

/** An image's options as it was sent, as composer image options (unknown keys left out). */
export function imageOptionsOf(o: Record<string, unknown> | undefined): Partial<ImageOptionValues> {
  const out: Record<string, unknown> = {}
  for (const k of IMAGE_KEYS) {
    const v = o?.[k]
    if (k === 'count' ? typeof v === 'number' : typeof v === 'string') out[k] = v
  }
  return out as Partial<ImageOptionValues>
}
