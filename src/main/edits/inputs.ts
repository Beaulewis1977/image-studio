// From a message's attachments to what an image request sends: the input
// images (the one being edited first; each loads the file that goes, a copy
// without location when there is one, never the original then), the mask or
// markup layer, their sizes (for the estimate and the daily cap's bound), and
// the lineage the results get.

import { createHash } from 'node:crypto'
import type { ImageAction, Message } from '@shared/chat'
import type { Asset } from '@shared/entities'
import type { Lineage, LineageKind, MessageAttachment } from '@shared/edits'
import type { ContextImage, ImageDims } from '../providers/types'
import { imageUnavailable } from '../providers/context-images'
import type { ImageLoader } from '../chat/context'

export interface RequestInputs {
  inputs: ContextImage[]
  mask?: ContextImage
  markup?: ContextImage
  /** Every image that goes (inputs, then the layer): for estimates and bounds. */
  dims: ImageDims[]
}

function image(
  assetId: string,
  sendId: string,
  handle: string,
  get: (id: string) => Asset | undefined,
  loader: ImageLoader,
  /** A mask or markup: loaded only as a layer of that kind. */
  layer?: 'mask' | 'markup'
): ContextImage {
  // What was really sent (keep outside the mask checks it before compositing).
  const loaded: { sha256?: string } = {}
  return {
    assetId,
    handle,
    sendId,
    mime: loader.mimeOf(sendId) ?? get(sendId)?.mime ?? 'image/png',
    loaded,
    load: async () => {
      const b = layer ? await loader.layerBytesOf?.(sendId, layer) : await loader.bytesOf(sendId)
      if (!b) throw imageUnavailable(handle)
      loaded.sha256 = createHash('sha256').update(b.bytes).digest('hex')
      return b.bytes
    }
  }
}

/**
 * A lineage with the SHA-256 of the image and the mask as they were sent,
 * whenever a mask went (a masked edit, its Regenerate…).
 */
export function withSentHashes(
  lineage: Lineage,
  sent: ContextImage | undefined,
  mask: ContextImage | undefined
): Lineage {
  if (!mask) return lineage
  return {
    ...lineage,
    ...(sent?.loaded?.sha256 ? { sentSha256: sent.loaded.sha256 } : {}),
    ...(mask?.loaded?.sha256 ? { maskSha256: mask.loaded.sha256 } : {})
  }
}

function dimsOf(a: Asset | undefined): ImageDims {
  return {
    width: a?.facts?.shownWidth ?? a?.width,
    height: a?.facts?.shownHeight ?? a?.height
  }
}

/** The attachments, in order (the one being edited first), as an image request's inputs. */
export function requestInputs(
  attachments: MessageAttachment[],
  get: (id: string) => Asset | undefined,
  loader: ImageLoader,
  handles?: Map<string, string>
): RequestInputs {
  const ordered = [
    ...attachments.filter((a) => a.role === 'edit'),
    ...attachments.filter((a) => a.role !== 'edit')
  ]
  const inputs = ordered.map((a) =>
    image(a.assetId, a.sendAssetId ?? a.assetId, handles?.get(a.assetId) ?? 'img', get, loader)
  )
  const dims = ordered.map((a) => dimsOf(get(a.sendAssetId ?? a.assetId)))
  const first = ordered[0]
  const out: RequestInputs = { inputs, dims }
  if (first?.role === 'edit' && first.maskId) {
    out.mask = image(first.maskId, first.maskId, 'mask', get, loader, 'mask')
    out.dims.push(dimsOf(get(first.maskId)))
  } else if (first?.role === 'edit' && first.markupId) {
    out.markup = image(first.markupId, first.markupId, 'markup', get, loader, 'markup')
    out.dims.push(dimsOf(get(first.markupId)))
  }
  return out
}

/** How the results were made from these attachments (null: from nothing, a new image). */
export function lineageFor(attachments: MessageAttachment[], action?: ImageAction): Lineage | null {
  const ordered = [
    ...attachments.filter((a) => a.role === 'edit'),
    ...attachments.filter((a) => a.role !== 'edit')
  ]
  if (!ordered.length && action?.kind !== 'regenerate') return null
  const first = ordered[0]
  const kind: LineageKind = action
    ? action.kind
    : first?.role === 'edit'
      ? first.maskId
        ? 'mask'
        : first.markupId
          ? 'markup'
          : 'edit'
      : 'reference'
  return {
    kind,
    parentId: action?.kind === 'regenerate' && !first ? action.sourceId : (first?.assetId ?? null),
    inputIds: ordered.map((a) => a.assetId),
    // Always the exact files that went, in order (Regenerate sends these again).
    sentIds: ordered.map((a) => a.sendAssetId ?? a.assetId),
    ...(first?.role === 'edit' && first.maskId ? { maskId: first.maskId } : {}),
    ...(first?.role === 'edit' && first.markupId ? { markupId: first.markupId } : {})
  }
}

/**
 * The file that went for an image is a copy without its location data, read
 * from the asset records (not the attachment's marker, which older versions
 * didn't save and a second conversion can drop): a copy of that image whose
 * copy history has "no-location" anywhere along it, or whose own findings
 * say it has no location (a PNG or smaller copy, made with none).
 */
export function sentWithoutLocation(
  a: Pick<MessageAttachment, 'assetId' | 'sendAssetId' | 'changes'>,
  get?: (id: string) => Asset | undefined
): boolean {
  if (!a.sendAssetId || a.sendAssetId === a.assetId) return false
  // What's known about the file itself wins over its history: a copy whose
  // findings say it holds location never counts as one without it.
  const send = get?.(a.sendAssetId)
  if (send?.facts?.location) return false
  if (a.changes?.includes('no-location')) return true
  if (!get) return false
  let cur = send
  let fromIt = false
  for (let i = 0; i < 4 && cur?.derivedFrom; i++) {
    if (cur.derivedFrom.changes.includes('no-location')) return true
    if (cur.derivedFrom.assetId === a.assetId) fromIt = true
    cur = get(cur.derivedFrom.assetId)
  }
  return fromIt && !!send?.facts && !send.facts.location
}

/**
 * The file that goes for an image in this chat: as it was last attached (a
 * copy without location…), or the image itself. A copy without location
 * attached at any time wins over sending the original again.
 */
export function sendIdIn(
  messages: Message[],
  assetId: string,
  get?: (id: string) => Asset | undefined
): string {
  let last: string | undefined
  let clean: string | undefined
  for (const m of messages)
    for (const a of m.attachments ?? [])
      if (a.assetId === assetId) {
        last = a.sendAssetId ?? a.assetId
        if (sentWithoutLocation(a, get)) clean = a.sendAssetId
      }
  return clean ?? last ?? assetId
}

/**
 * Meant to go without location (a "no-location" copy, by its marker or its
 * history), whatever its findings say now: such a file found to hold
 * location must never be sent; a fresh copy is made, or nothing goes.
 */
export function meantWithoutLocation(
  a: Pick<MessageAttachment, 'assetId' | 'sendAssetId' | 'changes'>,
  get: (id: string) => Asset | undefined
): boolean {
  if (!a.sendAssetId || a.sendAssetId === a.assetId) return false
  if (a.changes?.includes('no-location')) return true
  let cur = get(a.sendAssetId)
  for (let i = 0; i < 4 && cur?.derivedFrom; i++) {
    if (cur.derivedFrom.changes.includes('no-location')) return true
    cur = get(cur.derivedFrom.assetId)
  }
  return false
}

/** The attachment you painted a mask or markup on, if this message has one. */
export function layered(
  m: { attachments?: readonly MessageAttachment[] } | undefined
): MessageAttachment | undefined {
  const a = m?.attachments?.find((x) => x.role === 'edit')
  return a && (a.maskId || a.markupId) ? a : undefined
}
