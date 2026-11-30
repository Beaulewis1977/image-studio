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
  /** A video made from images (a start image or references; Phase 9b). */
  | 'video'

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
  video: 'Video from'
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

/** File types refused outright, with what to do instead. */
export const REFUSED_TYPES: Record<string, string> = {
  'image/heic':
    'HEIC/HEIF photos can’t be used yet. Save it as JPEG or PNG first (in Photos: Edit → Save a copy).',
  'image/heif':
    'HEIC/HEIF photos can’t be used yet. Save it as JPEG or PNG first (in Photos: Edit → Save a copy).'
}

/** Types the app takes in (and can turn into a PNG copy when a model needs one). */
export const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
