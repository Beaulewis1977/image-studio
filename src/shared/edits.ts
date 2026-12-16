// Edits & references (Phase 3), shared by the main process and the renderer:
// images you attach to a message (copied into the app's data folder; your
// original is only ever read), what the app found in them (type, size,
// location and other metadata), the copies it may make with your OK (without
// location, as PNG, smaller), masks and markup layers, and lineage.

/** Something an image file carries besides its pixels (shown in the tray's Details). */
export interface MetadataFact {
  /** "EXIF", "XMP", "ICC profile", "PNG text", "IPTC", "Comment". */
  kind: string
  /** "Camera: Pixel 9", "Taken 2026-10-02 14:11", "Location (GPS)". */
  label: string
  /** It says where the picture was taken. */
  location?: boolean
}

/** What the app found in an image file. */
export interface ImageFacts {
  mime: string
  width: number
  height: number
  bytes: number
  /** EXIF orientation (1: none). Other values: the pixels are shown rotated or flipped. */
  orientation?: number
  /** Width and height as shown (after the orientation). */
  shownWidth?: number
  shownHeight?: number
  /** A GIF or WebP with more than one frame. */
  animated?: boolean
  /** The file has an alpha channel. */
  hasAlpha?: boolean
  metadata: MetadataFact[]
  /** It carries GPS / location data. */
  location: boolean
}

/** Why a copy was made (only ever with your OK, except removing location when that setting is on). */
export type CopyChange = 'no-location' | 'png' | 'smaller'

export const COPY_CHANGE_LABEL: Record<CopyChange, string> = {
  'no-location': 'Location removed',
  png: 'PNG copy (same pixels)',
  smaller: 'Smaller copy'
}

/** An attached image's job in the request. */
export type AttachmentRole = 'edit' | 'reference'

/**
 * What a reference image is for (Phase 14b, "Use" in the tray). OpenAI's
 * image prompting guide: "Identify each input by number and purpose". No API
 * has a field for it, so it reaches a model only as words: in the chat's
 * context (Chat and General modes) or, in Direct mode, through the notes
 * block you add to your text yourself.
 */
export type RefPurpose =
  'style' | 'subject' | 'item' | 'layout' | 'colours' | 'background' | 'other'

export const REF_PURPOSES: readonly RefPurpose[] = [
  'style',
  'subject',
  'item',
  'layout',
  'colours',
  'background',
  'other'
]

export const PURPOSE_LABEL: Record<RefPurpose, string> = {
  style: 'Style',
  subject: 'Subject or character',
  item: 'Copy an item',
  layout: 'Layout or pose',
  colours: 'Colours',
  background: 'Background',
  other: 'Other'
}

/** "a reference for {…}" (the words the models get). */
const PURPOSE_FOR: Record<RefPurpose, string> = {
  style: 'its style',
  subject: 'the subject or character',
  item: 'an item to copy',
  layout: 'its layout or pose',
  colours: 'its colours',
  background: 'its background',
  other: ''
}

/** A note on an image is at most this long. */
export const NOTE_MAX = 200

/** A note as it's kept: one line, no control characters, at most NOTE_MAX (empty: none). */
export function cleanNote(v: string | undefined | null): string | undefined {
  const t = (v ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return t ? [...t].slice(0, NOTE_MAX).join('') : undefined
}

/** An image attached to a message (an upload, or an image from the chat or gallery). */
export interface MessageAttachment {
  /** The image (an upload copy, or a generated image). */
  assetId: string
  role: AttachmentRole
  /** What's actually sent, when it isn't the image itself (a copy without location, a PNG copy, a smaller copy). */
  sendAssetId?: string
  /** The changes in the copy that's sent. */
  changes?: CopyChange[]
  /** A painted mask (on the image being edited). */
  maskId?: string
  /** A markup layer (on the image being edited). Never with a mask. */
  markupId?: string
  /** What a reference is for (Phase 14b; never on the image being edited). */
  purpose?: RefPurpose
  /** A note about it (Phase 14b), at most NOTE_MAX characters. */
  note?: string
}

/**
 * The order images are sent in (and numbered: Image 1, Image 2…): the first
 * image to edit, then any other "edit" one as a reference, then the
 * references in the order you put them.
 */
export function inputOrder<T extends { role: AttachmentRole }>(list: readonly T[]): T[] {
  const edits = list.filter((a) => a.role === 'edit')
  return [
    ...edits.slice(0, 1),
    ...edits.slice(1).map((a) => ({ ...a, role: 'reference' as const })),
    ...list.filter((a) => a.role === 'reference')
  ]
}

/**
 * An image's use and note as they're kept: a use only on a reference (and
 * only a known one), the note cleaned (none when empty).
 */
export function withRole<T extends { role: AttachmentRole; purpose?: RefPurpose; note?: string }>(
  a: T
): T {
  const { purpose, note, ...rest } = a
  const n = cleanNote(note)
  const p =
    a.role === 'reference' && purpose && REF_PURPOSES.includes(purpose) ? purpose : undefined
  return { ...rest, ...(p ? { purpose: p } : {}), ...(n ? { note: n } : {}) } as T
}

type Described = Pick<MessageAttachment, 'role' | 'purpose' | 'note' | 'maskId' | 'markupId'>

/** What an image is for, in words ("the image to edit", "a reference for its style"). */
export function describeInput(a: Described): string {
  if (a.role === 'edit') return 'the image to edit'
  const what = a.purpose ? PURPOSE_FOR[a.purpose] : ''
  return what ? `a reference for ${what}` : 'a reference'
}

/** An image has a use or a note (something the notes block would say). */
export const hasRole = (a: Described): boolean =>
  (a.role === 'reference' && !!a.purpose) || !!cleanNote(a.note)

/**
 * "Add image notes to prompt" (Direct mode): the block added to the end of
 * your text, where you see and can change it. Nothing like it is ever added
 * when a message is sent.
 */
export function imageNotesBlock(list: readonly Described[]): string {
  return inputOrder(list)
    .map((a, i) => {
      const note = cleanNote(a.note)
      const end = note ? `: ${note}` : ''
      const line = `Image ${i + 1} is ${describeInput(a)}${end}`
      return /[.!?]$/.test(line) ? line : `${line}.`
    })
    .join('\n')
}

/** How an image came from another. */
export type LineageKind =
  | 'edit'
  | 'mask'
  | 'markup'
  | 'variation'
  | 'regenerate'
  | 'background'
  | 'reference'
  /** Made on this PC with ffmpeg from earlier images (Phase 7; free). */
  | 'convert'
  /** An animated SVG the chat model wrote (Phase 7b), from an SVG or a prompt. */
  | 'animate'
  /** A masked edit composited onto the image that was sent, outside the mask exactly (Phase 14c; free). */
  | 'keep'
  /** A video made from images (a start image or references; Phase 9b). */
  | 'video'
  /** Upscaled by Nano Banana 3 (1.10.0): Google enlarged it, no prompt. */
  | 'upscale'

export const LINEAGE_LABEL: Record<LineageKind, string> = {
  edit: 'Edit',
  mask: 'Masked edit',
  markup: 'Markup edit',
  variation: 'Variation',
  regenerate: 'Regenerated',
  background: 'Background removed',
  reference: 'From references',
  convert: 'Converted',
  animate: 'Animated',
  keep: 'Kept outside mask',
  video: 'Video from',
  upscale: 'Upscaled'
}

/** How an image was made from earlier ones (the edit's inputs, as sent). */
export interface Lineage {
  kind: LineageKind
  /** The image it changes (the first input), or the image it regenerates. */
  parentId: string | null
  /** Every input image, in order (the first is the one edited). */
  inputIds: string[]
  /** The files that went for them, in request order (a copy without location…). */
  sentIds?: string[]
  /**
   * The chat's built-in image tool said it edited (its `action` was "edit"),
   * but not which image: the parent is the newest image in the chat then.
   */
  inferred?: boolean
  maskId?: string
  markupId?: string
  /** A masked edit: the SHA-256 of the image file and of the mask as they were sent (Phase 14c keep). */
  sentSha256?: string
  maskSha256?: string
}

/** One node of a lineage tree. */
export interface LineageNode {
  assetId: string
  name: string
  kind?: LineageKind
  source?: 'generated' | 'upload'
  createdAt: number
  children: LineageNode[]
}

/** An asset's lineage: the tree from its root, and the path down to it. */
export interface LineageTree {
  root: LineageNode
  /** Asset ids from the root to the one asked about. */
  path: string[]
  /** Images in the tree. */
  count: number
}

/**
 * The conversions made from one image (Phase 7: Convert…), oldest first:
 * the chat shows them under it. Only its direct ones; a conversion's own
 * conversions show under that conversion.
 */
export function conversionIds(tree: LineageTree | null | undefined, id: string): string[] {
  if (!tree) return []
  const find = (n: LineageNode): LineageNode | undefined =>
    n.assetId === id ? n : n.children.map(find).find(Boolean)
  const node = find(tree.root)
  if (!node) return []
  return node.children
    .filter((c) => c.kind === 'convert')
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((c) => c.assetId)
}

/** Settings → Generation defaults → Edits & references. */
export interface EditSettings {
  /** Send a copy without location data when an attached image has it (on by default). */
  removeLocation: boolean
  /** Offer smaller copies of references over this many pixels on the long edge (null: off). */
  maxReferenceEdge: number | null
  /** Variations made by default (1–10). */
  variationCount: number
}

export const DEFAULT_EDIT_SETTINGS: EditSettings = {
  removeLocation: true,
  maxReferenceEdge: null,
  variationCount: 2
}

/** The opt-in "send references at most this big" value. */
export const REFERENCE_EDGE_OPTION = 2048

/** The largest file the app copies in as an attachment (bigger: refused before it's read). */
export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024

/**
 * A large image (1.10.0): more than 40 megapixels, the same line as the app's
 * other limits for working on pixels. Everything the image models made before
 * 1.10 (at most 18.9 MP) and typical camera photos are under it; an 8K image
 * (63 to 67 MP) is over. A large image is saved and exported exactly as it
 * is; only what's shown changes: a smaller on-screen preview in a chat's
 * image card, in Compare and on the phone, no painting a mask or markup on
 * it, no copying it as a picture, and a chat model gets its text line, not
 * its pixels.
 */
export const LARGE_IMAGE_PIXELS = 40_000_000

export function isLargeImage(a: { width?: number; height?: number } | null | undefined): boolean {
  return !!a?.width && !!a?.height && a.width * a.height > LARGE_IMAGE_PIXELS
}

/** "8192×8192, 67 MP": a large image's size, in words. */
export function largeSize(a: { width?: number; height?: number }): string {
  const mp = Math.round(((a.width ?? 0) * (a.height ?? 0)) / 1_000_000)
  return `${a.width}×${a.height}, ${mp} MP`
}

/**
 * Copy image refuses a large image (1.10.0) before it's decoded, on the PC
 * and the phone alike (round 1 of the review): why, in words. Null: it can
 * be copied.
 */
export function copyRefusal(
  a: { width?: number; height?: number } | null | undefined,
  phone: boolean
): string | null {
  if (!a || !isLargeImage(a)) return null
  return `This image is too large to copy as a picture (${largeSize(a)}). ${phone ? 'Use Save to phone.' : 'Use Save a copy, Open with Windows or Show in folder.'}`
}

/**
 * Show in folder and Open with Windows are offered (round 1 of the 1.10.0
 * review) only for an image or video saved in the library: never an upload,
 * a mask or markup layer, or a file still waiting for the library folder
 * (those are in the app's own data folder). Open with Windows: never an SVG
 * (a browser would open it, scripts and all). The PC checks the file itself
 * again (gallery/open-copy.ts).
 */
export function inLibrary(a: { pending?: boolean; source?: string; media?: string }): boolean {
  const source = a.source ?? 'generated'
  return (
    !a.pending &&
    source !== 'upload' &&
    source !== 'mask' &&
    source !== 'markup' &&
    (a.media === undefined || a.media === 'image' || a.media === 'video')
  )
}

export function opensWithWindows(a: {
  pending?: boolean
  source?: string
  media?: string
  format: string
}): boolean {
  return inLibrary(a) && a.format.toLowerCase() !== 'svg'
}

/** File types refused outright, with what to do instead. */
export const REFUSED_TYPES: Record<string, string> = {
  'image/heic':
    'HEIC/HEIF photos can’t be used yet. Save it as JPEG or PNG first (in Photos: Edit → Save a copy).',
  'image/heif':
    'HEIC/HEIF photos can’t be used yet. Save it as JPEG or PNG first (in Photos: Edit → Save a copy).'
}

/** Types the app takes in (and can turn into a PNG copy when a model needs one). */
export const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
