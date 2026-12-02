// What will be sent for the images attached to a message, with the model
// that gets them: the file that goes (the image, or the copy without
// location, the PNG copy, the smaller copy), the copies it still needs
// (made in the window, only with your OK), and why a model can't take it.
// The tray shows this; sending checks it again and refuses anything that
// isn't ready (nothing is converted or resized silently).

import type { InputPlan } from '@shared/chat'
import { assetSource, type Asset, type AssetSource } from '@shared/entities'
import {
  inputOrder,
  type EditSettings,
  type ImageFacts,
  type MessageAttachment
} from '@shared/edits'
import type { ImageCaps } from '@shared/providers/types'

/** Conservative limits when the receiving model doesn't give its own (a chat model looking at images). */
const DEFAULT_LIMITS = {
  types: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
  maxBytes: Math.floor((20_971_520 - 64) / 4) * 3
}

export interface PlanInput {
  attachments: MessageAttachment[]
  get: (id: string) => Asset | undefined
  /** The image model that gets them (undefined: only the chat model looks at them). */
  caps?: ImageCaps
  label: string
  /** The output format asked for (some can't take a mask). */
  format?: string
  edits: EditSettings
}

export interface Plan {
  inputs: InputPlan[]
  /** The attachments in the order they're sent (the image being edited first). */
  ordered: MessageAttachment[]
  problem?: string
  /** Every attachment can go as it is (no copies still to make, no problems). */
  ready: boolean
}

const MIME_NAME: Record<string, string> = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/webp': 'WebP',
  'image/gif': 'GIF'
}

export function factsOf(a: Asset): ImageFacts {
  if (a.facts) return a.facts
  return {
    mime: a.mime ?? `image/${a.format === 'jpg' ? 'jpeg' : a.format}`,
    width: a.width ?? 0,
    height: a.height ?? 0,
    bytes: a.bytes ?? 0,
    metadata: [],
    location: false
  }
}

/** What an attachment may be (Phase 14b): your uploads and the library's images. */
const MY_IMAGES: ReadonlySet<AssetSource> = new Set(['upload', 'generated', 'tool', 'imported'])

/**
 * One of your images (an upload or a library image): the only thing an
 * attachment may be (Phase 14b). Never a mask or markup (a layer goes only
 * with the image it was painted on) and never a copy the app made (a copy
 * goes only as an image's sendAssetId: a copy of that image, isCopyOf).
 */
export function isMyImage(a: Asset | undefined): boolean {
  return !!a && MY_IMAGES.has(assetSource(a)) && !a.derivedFrom
}

/** A painted mask or markup layer: never copied as an image. */
export function isLayer(a: Asset): boolean {
  return a.source === 'mask' || a.source === 'markup'
}

/** Is `copy` a copy the app made of `of` (directly, or a copy of its copy)? */
export function isCopyOf(copy: Asset, of: string, get: (id: string) => Asset | undefined): boolean {
  let cur: Asset | undefined = copy
  for (let i = 0; i < 4 && cur?.derivedFrom; i++) {
    if (cur.derivedFrom.assetId === of) return true
    cur = get(cur.derivedFrom.assetId)
  }
  return false
}

function scaled(w: number, h: number, scale: number): { width: number; height: number } {
  const s = Math.min(1, scale)
  return { width: Math.max(16, Math.floor(w * s)), height: Math.max(16, Math.floor(h * s)) }
}

/** Every copy the plan's copies list says it has (no-location, png, smaller), along the chain. */
function changesOf(send: Asset, get: (id: string) => Asset | undefined): Set<string> {
  const out = new Set<string>()
  let cur: Asset | undefined = send
  for (let i = 0; i < 4 && cur?.derivedFrom; i++) {
    for (const c of cur.derivedFrom.changes) out.add(c)
    cur = get(cur.derivedFrom.assetId)
  }
  return out
}

export function planInputs(p: PlanInput): Plan {
  const ordered = inputOrder(p.attachments)
  const caps = p.caps
  const limits = caps?.inputs ?? DEFAULT_LIMITS
  const inputs: InputPlan[] = []
  let problem: string | undefined
  if (ordered.length && caps && (!caps.edit || caps.maxInputImages < 1))
    problem = `${p.label} can’t edit images or take references. Pick an image model that can, or remove the images.`
  else if (caps && ordered.length > caps.maxInputImages)
    problem = `${p.label} takes at most ${caps.maxInputImages} image${caps.maxInputImages === 1 ? '' : 's'} per request (${ordered.length} attached).`
  for (const [i, a] of ordered.entries()) {
    const asset = p.get(a.assetId)
    const sendAsset = a.sendAssetId ? p.get(a.sendAssetId) : asset
    if (!asset || !sendAsset) {
      inputs.push({
        assetId: a.assetId,
        role: a.role,
        send: { assetId: a.assetId, mime: '', width: 0, height: 0, bytes: 0 },
        needs: [],
        problem: 'This image isn’t available any more: remove it.',
        metadata: []
      })
      continue
    }
    // Only your own images (Phase 14b): never a mask or markup, never an
    // app copy; the file that goes is the image or a copy of it (just below).
    if (!isMyImage(asset)) {
      inputs.push({
        assetId: a.assetId,
        role: a.role,
        send: { assetId: a.assetId, mime: '', width: 0, height: 0, bytes: 0 },
        needs: [],
        problem: 'Only your own images can be attached (never a mask or markup): remove this one.',
        metadata: []
      })
      continue
    }
    if (a.sendAssetId && !isCopyOf(sendAsset, asset.id, p.get)) {
      inputs.push({
        assetId: a.assetId,
        role: a.role,
        send: { assetId: a.assetId, mime: '', width: 0, height: 0, bytes: 0 },
        needs: [],
        problem: 'The copy to send isn’t a copy of this image: attach it again.',
        metadata: []
      })
      continue
    }
    const f = factsOf(sendAsset)
    const orig = factsOf(asset)
    const changes = changesOf(sendAsset, p.get)
    const needs: InputPlan['needs'] = []
    const layerId = a.maskId ?? a.markupId
    const layerKind = a.maskId ? 'mask' : a.markupId ? 'markup' : undefined
    // A PNG copy: a type the model doesn't take, an animation, or a layer that
    // must match the image's format and orientation.
    if (!limits.types.includes(f.mime))
      needs.push({
        change: 'png',
        why: `${p.label} takes ${limits.types.map((t) => MIME_NAME[t] ?? t).join(', ')}: ${MIME_NAME[f.mime] ?? 'this type'} goes as a PNG copy.`
      })
    else if (f.animated)
      needs.push({ change: 'png', why: 'Animated: its first frame goes as a PNG copy.' })
    else if (layerKind && f.mime !== 'image/png' && (caps?.inputs?.maskSameFormat ?? true))
      needs.push({
        change: 'png',
        why: `A ${layerKind} is a PNG and must be the same format as the image: it goes as a PNG copy (same pixels).`
      })
    else if (layerKind && f.orientation && f.orientation !== 1)
      needs.push({
        change: 'png',
        why: 'It’s rotated by its EXIF orientation: a PNG copy keeps it as you see it, so the mask lines up.'
      })
    const w = f.shownWidth ?? f.width
    const h = f.shownHeight ?? f.height
    let scale = 1
    let why = ''
    if (f.bytes > limits.maxBytes) {
      scale = Math.sqrt((limits.maxBytes * 0.8) / f.bytes)
      why = `It’s ${(f.bytes / 1e6).toFixed(1)} MB: ${p.label} takes at most ${(limits.maxBytes / 1e6).toFixed(1)} MB per image.`
    }
    const markupMax = caps?.inputs?.markupMaxPixels
    if (layerKind === 'markup' && markupMax && w * h > markupMax) {
      const s = Math.sqrt(markupMax / (w * h))
      if (s < scale) {
        scale = s
        why = `With markup, the image may have at most ${markupMax.toLocaleString('en-US')} pixels.`
      }
    }
    const edge = p.edits.maxReferenceEdge
    // The opt-in size limit is for references only: the image being edited goes as it is.
    if (edge && a.role === 'reference' && Math.max(w, h) > edge && !changes.has('smaller')) {
      const s = edge / Math.max(w, h)
      if (s < scale) {
        scale = s
        why = `Your setting: references at most ${edge} px (Settings → Edits & references).`
      }
    }
    if (scale < 1) needs.push({ change: 'smaller', why, ...scaled(w, h, scale) })
    const itemProblem: string | undefined = undefined
    let layer: InputPlan['layer']
    if (layerKind && layerId) {
      const l = p.get(layerId)
      let lp: string | undefined
      if (i !== 0 || a.role !== 'edit') lp = `Only the image being edited can have a ${layerKind}.`
      else if (a.maskId && a.markupId) lp = 'Use a mask or markup, not both.'
      else if (layerKind === 'mask' && caps && !caps.mask) lp = `${p.label} can’t use a mask.`
      else if (layerKind === 'markup' && caps && !caps.markup) lp = `${p.label} can’t use markup.`
      else if (!caps) lp = `Only an image model uses a ${layerKind}.`
      else if (p.format && (caps.noMaskFormats ?? []).includes(p.format))
        lp = `${MIME_NAME[`image/${p.format}`] ?? p.format.toUpperCase()} output can’t be used with a ${layerKind}: pick PNG, WebP or JPEG.`
      else if (
        !l ||
        l.source !== layerKind ||
        (l.layerFor !== asset.id && l.layerFor !== sendAsset.id)
      )
        lp = `The ${layerKind} isn’t there any more: paint it again.`
      else if (!needs.length && (l.width !== w || l.height !== h))
        lp = `The ${layerKind} (${l.width}×${l.height}) doesn’t match the image (${w}×${h}): paint it again.`
      layer = { kind: layerKind, assetId: layerId, ...(lp ? { problem: lp } : {}) }
    }
    inputs.push({
      assetId: a.assetId,
      role: a.role,
      send: { assetId: sendAsset.id, mime: f.mime, width: w, height: h, bytes: f.bytes },
      ...(changes.size ? { changes: [...changes] as InputPlan['changes'] } : {}),
      ...(sendAsset.derivedFrom?.removed?.length ? { removed: sendAsset.derivedFrom.removed } : {}),
      needs,
      ...(itemProblem ? { problem: itemProblem } : {}),
      ...(orig.location
        ? { location: changes.has('no-location') || !f.location ? 'removed' : 'kept' }
        : {}),
      metadata: f.metadata,
      ...(layer ? { layer } : {})
    })
  }
  const ready = !problem && inputs.every((x) => !x.problem && !x.needs.length && !x.layer?.problem)
  return { inputs, ordered, ...(problem ? { problem } : {}), ready }
}

/** The first thing that stops these attachments from being sent, in words. */
export function planBlocker(plan: Plan): string | null {
  if (plan.problem) return plan.problem
  for (const x of plan.inputs) {
    if (x.problem) return x.problem
    if (x.layer?.problem) return x.layer.problem
    if (x.needs.length)
      return `An attached image needs a ${x.needs.some((n) => n.change === 'smaller') ? 'smaller ' : ''}${x.needs.some((n) => n.change === 'png') ? 'PNG ' : ''}copy first (send again to OK it).`
  }
  return null
}
