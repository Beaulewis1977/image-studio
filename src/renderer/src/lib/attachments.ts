// Images attached to the composer (Phase 3): what the tray holds, how image
// cards add to it ("Edit", "Use as reference", "Mask edit"), and the copies
// the window makes when an image can't go as it is (a PNG copy, a smaller
// copy, and the mask or markup scaled to match). Copies are made only after
// you OK them, from the app's own copy of the image; your file is never touched.

import { useEffect } from 'react'
import type { AttachResult } from '@shared/api'
import type { InputPlan } from '@shared/chat'
import type { MessageFile } from '@shared/documents'
import type { Asset } from '@shared/entities'
import {
  inputOrder,
  withRole,
  type CopyChange,
  type ImageFacts,
  type MessageAttachment
} from '@shared/edits'
import { api } from './api'
import { fileTrays } from './composer-drafts'
import { imageUrl } from './image-url'

export interface TrayItem extends MessageAttachment {
  /** For the tray: the name you'd recognise ("Holiday photo.jpg", or the image's title). */
  name: string
  facts?: ImageFacts
  /** A copy without location the app made (sent unless you keep the location). */
  noLocationId?: string
  /** You chose to send the location data. */
  keepLocation?: boolean
  /** One of the chat's project's reference images (put in by the project; remove it for this message). */
  fromProject?: boolean
  /** Put in by this style preset (Phase 14b; it goes when the preset is let go). */
  fromPreset?: string
}

export { imageUrl, type ImageSize } from './image-url'

export const assetUrl = (id: string): string => imageUrl(id)

/** What the app drags when you drag an image card (the composer adds it). */
export const ASSET_DRAG = 'application/x-studio-asset'

/** A tray item from an attach result (null when it failed). */
export function fromResult(r: AttachResult, role: 'edit' | 'reference'): TrayItem | null {
  if (!r.ok || r.doc) return null
  return {
    assetId: r.asset.id,
    role,
    name: r.asset.originalName ?? r.asset.name,
    facts: r.facts,
    ...(r.noLocation ? { noLocationId: r.noLocation.id, sendAssetId: r.noLocation.id } : {})
  }
}

/** A tray item for an image already in the app (from the chat or the gallery). */
export function fromAsset(a: Asset, role: 'edit' | 'reference'): TrayItem {
  return { assetId: a.id, role, name: a.name, ...(a.facts ? { facts: a.facts } : {}) }
}

/**
 * A preset's template into your tray (Phase 14c), after you said Replace:
 * first, as the one image to edit; your image to edit becomes a reference
 * without its mask. Your own item for the template's image is replaced by a
 * fresh one from the template (its image, copy that goes and mask: none of
 * the old item's markup or copy), and stays yours (removing the preset never
 * takes it away). Never two images to edit.
 */
export function withTemplate(mine: TrayItem[], template: TrayItem): TrayItem[] {
  const same = mine.find((x) => x.assetId === template.assetId)
  const first: TrayItem = same ? { ...template, fromPreset: undefined } : template
  return [
    first,
    ...mine
      .filter((x) => x !== same)
      .map((x) =>
        x.role === 'edit'
          ? { ...x, role: 'reference' as const, maskId: undefined, markupId: undefined }
          : x
      )
  ]
}

/** The attachments to send (the tray's extra fields left out), the one being edited first. */
export function toAttachments(items: TrayItem[]): MessageAttachment[] {
  return inputOrder(items)
    .map((x) => withRole(x))
    .map((i) => ({
      assetId: i.assetId,
      role: i.role,
      ...(i.sendAssetId ? { sendAssetId: i.sendAssetId } : {}),
      ...(i.changes?.length ? { changes: i.changes } : {}),
      ...(i.maskId ? { maskId: i.maskId } : {}),
      ...(i.markupId ? { markupId: i.markupId } : {}),
      ...(i.purpose ? { purpose: i.purpose } : {}),
      ...(i.note ? { note: i.note } : {})
    }))
}

/** A project's (or preset's) reference image's use and note, for its tray item. */
export function roleOf(
  r: { purpose?: MessageAttachment['purpose']; note?: string } | undefined
): Pick<TrayItem, 'purpose' | 'note'> {
  return { ...(r?.purpose ? { purpose: r.purpose } : {}), ...(r?.note ? { note: r.note } : {}) }
}

/** Each tray image's number (Image 1, Image 2…): the order they're sent in. */
export function trayNumbers(items: TrayItem[]): Map<string, number> {
  return new Map(inputOrder(items).map((x, i) => [x.assetId, i + 1]))
}

/** One image may be the one edited: making another one "edit" makes the rest references. */
export function setEditTarget(items: TrayItem[], assetId: string): TrayItem[] {
  return items.map((i) =>
    i.assetId === assetId
      ? { ...i, role: 'edit' as const }
      : i.role === 'edit'
        ? { ...i, role: 'reference' as const, maskId: undefined, markupId: undefined }
        : i
  )
}

// ─── The composer's inbox (image cards and the Files page → the composer) ───

/** What arrives in a composer: an image for the tray, or (1.11.0, the Files page) a file to discuss. */
export type InboxItem = { item: TrayItem; openMask?: 'mask' | 'markup' } | { file: MessageFile }
type Inbox = (it: InboxItem) => void
const inboxes = new Map<string, Inbox>()
const pending = new Map<string, InboxItem[]>()

function deliver(sessionId: string, it: InboxItem): void {
  const box = inboxes.get(sessionId)
  if (box) box(it)
  else pending.set(sessionId, [...(pending.get(sessionId) ?? []), it])
}

/** Add an image to a chat's composer (it's held until that composer is shown). */
export function sendToComposer(
  sessionId: string,
  item: TrayItem,
  o?: { openMask?: 'mask' | 'markup' }
): void {
  deliver(sessionId, { item, ...(o?.openMask ? { openMask: o.openMask } : {}) })
}

/**
 * An attach result into a chat's composer (the Files page, 1.11.0): an image
 * as the image to edit or a reference, a text file or PDF as a file to
 * discuss. False when it wasn't attached.
 */
export function sendResultToComposer(
  sessionId: string,
  r: AttachResult,
  role: 'edit' | 'reference'
): boolean {
  if (!r.ok) return false
  if (r.doc) {
    deliver(sessionId, {
      file: {
        assetId: r.asset.id,
        name: r.asset.originalName ?? r.asset.name,
        kind: r.doc.kind,
        bytes: r.doc.bytes,
        ...(r.doc.chars !== undefined ? { chars: r.doc.chars } : {})
      }
    })
    return true
  }
  const item = fromResult(r, role)
  if (!item) return false
  deliver(sessionId, { item })
  return true
}

/**
 * The files to discuss a chat's composer has ('' is Home's): in its tray,
 * and on their way to it (attached while it isn't shown). The Files page
 * counts them before it copies one in (at most 10 per message).
 */
export function documentsFor(sessionId: string): number {
  const waiting = (pending.get(sessionId) ?? []).filter((it) => 'file' in it).length
  return (fileTrays.get(sessionId)?.length ?? 0) + waiting
}

export function useComposerInbox(sessionId: string | null, fn: Inbox): void {
  useEffect(() => {
    const key = sessionId ?? ''
    inboxes.set(key, fn)
    for (const p of pending.get(key) ?? []) fn(p)
    pending.delete(key)
    return () => {
      if (inboxes.get(key) === fn) inboxes.delete(key)
    }
  }, [sessionId, fn])
}

// ─── Copies made in the window ──────────────────────────────────────────

/** Decode an image as it's shown (its EXIF orientation applied). */
async function decode(bytes: Uint8Array, mime: string): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([bytes as BlobPart], { type: mime }), {
    imageOrientation: 'from-image'
  })
}

async function encode(
  src: CanvasImageSource,
  w: number,
  h: number,
  mime: 'image/png' | 'image/jpeg',
  smooth = true
): Promise<Uint8Array> {
  const c = new OffscreenCanvas(w, h)
  const g = c.getContext('2d')!
  g.imageSmoothingEnabled = smooth
  g.imageSmoothingQuality = 'high'
  g.drawImage(src, 0, 0, w, h)
  const blob = await c.convertToBlob({ type: mime, quality: 0.92 })
  return new Uint8Array(await blob.arrayBuffer())
}

/** What the copy for one plan entry will be, in words (the confirm dialog). */
export function copyWords(p: InputPlan): string {
  const parts: string[] = []
  for (const n of p.needs) {
    if (n.change === 'png') parts.push('a PNG copy (same pixels)')
    else parts.push(`a smaller copy (${n.width}×${n.height})`)
  }
  return parts.join(' and ')
}

/**
 * Make the copies a plan entry needs and save them (checked in the main
 * process). Returns the tray item pointing at the copy, with its layer
 * scaled to match when the copy is smaller.
 */
export async function makeCopy(item: TrayItem, p: InputPlan, shrink = 1): Promise<TrayItem> {
  const from = item.sendAssetId ?? item.assetId
  const bytes = await api.imageBytes(from)
  // An SVG comes as the PNG the app's hidden window drew of it, never as itself (1.14.0).
  const mime = p.send.mime === 'image/svg+xml' ? 'image/png' : p.send.mime || 'image/png'
  const bmp = await decode(bytes, mime)
  const smaller = p.needs.find((n) => n.change === 'smaller')
  const png =
    p.needs.some((n) => n.change === 'png') ||
    p.send.mime === 'image/png' ||
    !!item.maskId ||
    !!item.markupId
  const w = smaller?.width ? Math.max(16, Math.floor(smaller.width * shrink)) : bmp.width
  const h = smaller?.height ? Math.max(16, Math.floor(smaller.height * shrink)) : bmp.height
  const out = await encode(bmp, w, h, png ? 'image/png' : 'image/jpeg')
  bmp.close()
  const changes: CopyChange[] = [
    ...(png && p.send.mime !== 'image/png' ? (['png'] as const) : []),
    ...(smaller ? (['smaller'] as const) : []),
    ...(item.sendAssetId === item.noLocationId && item.noLocationId
      ? (['no-location'] as const)
      : [])
  ]
  const r = await api.addImageCopy(item.assetId, out, changes.length ? changes : ['png'])
  if (!r.ok) throw new Error(r.error)
  const next: TrayItem = {
    ...item,
    sendAssetId: r.asset.id,
    changes: changes.length ? changes : ['png']
  }
  // A layer painted at the image's size, scaled to the copy's (hard edges kept).
  const layerId = item.maskId ?? item.markupId
  if (layerId && smaller) {
    const lb = await api.imageBytes(layerId)
    const lbmp = await decode(lb, 'image/png')
    const scaled = await encode(lbmp, w, h, 'image/png', false)
    lbmp.close()
    const layer = await api.saveLayer(item.maskId ? 'mask' : 'markup', r.asset.id, scaled)
    if (item.maskId) next.maskId = layer.id
    else next.markupId = layer.id
  }
  return next
}

/** Read a pasted or dropped image file's bytes (a pasted screenshot has no path). */
export async function fileBytes(f: File): Promise<Uint8Array> {
  return new Uint8Array(await f.arrayBuffer())
}
