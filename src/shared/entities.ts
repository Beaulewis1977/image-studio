import type { PrintSize } from './print'
import type { Recipe } from './recipe'
// The app's records: projects, sessions (chats), and image assets. A
// session's messages live in their own file (src/main/chat/session-log.ts).

import type { SendOptions, SendOptionsPatch } from './chat'
import type { ImageOptionValues } from './options'
import type { CopyChange, ImageFacts, Lineage, RefPurpose } from './edits'
import type { DocFacts } from './documents'
import type { Cost, ModelRef } from './providers/types'
import type { ToolSource } from './tool-source'
import type { SentRecord } from './sent'
import type { BatchJobRecord } from './batch'

/**
 * A project's reference image (Phase 5): `always` is attached to every
 * message (and counted in its estimate); `available` is a one-click chip in
 * the composer. The image itself is never moved or copied.
 */
export interface ProjectReference {
  assetId: string
  use: 'always' | 'available'
  /** What it's for when it goes with a message (Phase 14b). */
  purpose?: RefPurpose
  /** A note about it (Phase 14b), at most 200 characters. */
  note?: string
}

/** A tool's setting in a project (reserved for add-ons; no UI yet). */
export interface ProjectToolSetting {
  enabled?: boolean
}

/**
 * A project's default options (Phase 5): between the global defaults and a
 * chat's own choices. `tools` is reserved for add-ons (docs/future-addons.md).
 */
export type ProjectDefaults = Partial<Omit<SendOptions, 'image'>> & {
  /** Only the image options the project sets (the rest come from the global defaults). */
  image?: Partial<ImageOptionValues>
  tools?: Record<string, ProjectToolSetting>
  /**
   * The project's own library file name pattern (Phase 14a), over Settings →
   * Library & files: the same placeholders and checks ({n} isn't required:
   * a taken name still gets a suffix, never overwriting).
   */
  namePattern?: string
}

export interface Project {
  id: string
  name: string
  description?: string
  /** A color token name (e.g. 'violet'). */
  color?: string
  /** A lucide icon name. */
  icon?: string
  pinned?: boolean
  archived?: boolean
  /** Order in the sidebar (lower first). */
  order: number
  createdAt: number
  updatedAt: number
  /** Added to every chat-mode request, after your own instructions (not in Direct mode). */
  instructions?: string
  defaults?: ProjectDefaults
  references?: ProjectReference[]
}

/**
 * A preset's image (Phase 14b): put in the tray when the preset is picked
 * (seen, numbered, removable). One that's gone (in the Trash) is left out
 * and the preset says so; the rest still applies.
 */
export interface PresetReference {
  assetId: string
  purpose?: RefPurpose
  note?: string
}

/**
 * A preset's template (Phase 14c): one fixed image put in the tray first, as
 * the image to edit, with its saved mask, exactly as if you had attached it
 * and painted the mask (the existing masked-edit path). The mask is a mask
 * layer painted on the image or on the copy that goes (`sendAssetId`); one
 * that doesn't fit the file that goes is never sent (the existing check).
 */
export interface PresetTemplate {
  assetId: string
  /** The copy that goes (a PNG copy, say), when the template doesn't go as it is. */
  sendAssetId?: string
  maskId?: string
  note?: string
}

/** A preset brings at most this many images. */
export const PRESET_MAX_IMAGES = 16

/**
 * A style preset (Phase 5): a prompt snippet and options, global
 * (`projectId: null`) or a project's. Picked in the composer.
 */
export interface StylePreset {
  id: string
  name: string
  projectId: string | null
  /** Added to the message's text, before or after it. Empty: options only. */
  text: string
  position: 'before' | 'after'
  /** Options it sets (over the chat's). Its `skills` are added to the chat's pins (Phase 14b). */
  options?: Partial<SendOptions>
  /** Reference images it attaches, after yours, with their use and note (Phase 14b). */
  references?: PresetReference[]
  /** A template to edit, with its saved mask (Phase 14c). */
  template?: PresetTemplate
  order: number
  createdAt: number
  updatedAt: number
}

export interface Session {
  id: string
  title: string
  projectId: string | null
  pinned?: boolean
  archived?: boolean
  createdAt: number
  /** Last activity (sorting). */
  updatedAt: number
  /** Number of messages (for the sidebar's tooltip; the messages live in their own file). */
  messageCount: number
  /** Cost so far, in USD (known prices). */
  costUsd?: number
  /** Cost so far per provider (USD), and whether some prices are unknown. */
  costByProvider?: Record<string, number>
  costUnknown?: boolean
  /**
   * The chat's own choices: only what you changed in its composer (over its
   * project's defaults and the global ones).
   */
  overrides?: SendOptionsPatch
  /** Branched (or duplicated) from this session and message. */
  branchedFrom?: { sessionId: string; messageId: string | null }
  /** The title was set by you (so it's never replaced by the automatic one). */
  titleEdited?: boolean
}

/**
 * generated: made by an image model (in the library folder).
 * upload: an image you attached (a copy in the app's data folder; your file is only read).
 * mask, markup: a layer you painted for an edit (in the app's data folder; not a gallery item).
 * tool: a file a tool made that isn't an image model's output (an add-on's
 *   result, e.g. a code sandbox or an MCP server). `tool` says which.
 * imported: a file that was already in the library folder, added in place
 *   ("Import from library folder…"; the file is never moved or changed).
 * Absent on older records: generated. Edits are generated images with a lineage.
 */
export type AssetSource = 'generated' | 'upload' | 'mask' | 'markup' | 'tool' | 'imported'

/** The tool that made a file (registry tools: the app's own, or an add-on's). */
export interface AssetTool {
  /** The tool's name in the registry (e.g. `create_image`). */
  name: string
  source: ToolSource
  /** The call that made it. */
  callId?: string
}

/** A rename in progress (saved before the file is touched; put right at start after a crash). */
export interface AssetRenaming {
  from: string
  to: string
  /** The name it gets in the app. */
  name?: string
  /** Its sidecar .json, renamed with it. */
  sidecar?: { from: string; to: string }
  /** On drives without hard links: the copy the app made (its identity), so only that is ever undone. */
  copy?: { state: 'creating' | 'copying' | 'copied'; dev?: string; ino?: string }
}

export interface Asset {
  id: string
  /** The file: in the library folder (generated), or the app's data folder (uploads, layers). */
  path: string
  name: string
  width?: number
  height?: number
  bytes?: number
  format: string
  prompt?: string
  revisedPrompt?: string
  /** The models used (recorded on every image): ids, and provider + model. */
  imageModel?: string
  chatModel?: string
  imageRef?: ModelRef
  chatRef?: ModelRef
  /** The options it was made with. */
  options?: Record<string, unknown>
  /** What it cost (the provider's usage, priced), when known. */
  cost?: Cost
  mime?: string
  /** Saved in the app's data folder, waiting for the library folder (it moves there when it's back). */
  pending?: boolean
  /** Being moved here (saved before the move, so a crash in the middle is put right at start). */
  placingTo?: string
  /** The library folder `placingTo` is in (saved with it: you may choose another folder before it's put right). */
  placingRoot?: string
  /** The library folder it was saved into (it stays reachable if you choose another folder later). */
  libraryRoot?: string
  sessionId?: string | null
  messageId?: string | null
  parentId?: string | null
  costUsd?: number
  favorite?: boolean
  tags?: string[]
  createdAt: number
  source?: AssetSource
  /** Uploads: the file's name when you attached it (never its folder). */
  originalName?: string
  /**
   * sha256 of the bytes: uploads (the same file attached twice is one copy),
   * and images saved since Phase 4 (Locate… checks a file is the same one).
   */
  sha256?: string
  /** Uploads: what the app found in the file. */
  facts?: ImageFacts
  /** A copy the app made of another upload (with your OK, or the location setting). */
  derivedFrom?: { assetId: string; changes: CopyChange[]; removed?: string[] }
  /** Layers: the image the mask or markup is for. */
  layerFor?: string
  /** Layers: how much of it is transparent (0–1). */
  transparentShare?: number
  /** How it was made from earlier images (edits, variations…). */
  lineage?: Lineage
  /** The tool that made it (required for `source: 'tool'`). */
  tool?: AssetTool
  /**
   * Image (absent), video (Phase 9), an audio file you added for a video's
   * sound (Phase 9b), or a file you attached to discuss (Phase 11).
   */
  media?: 'image' | 'video' | 'audio' | 'document'
  /** Documents: what the app found in the file (Phase 11). */
  doc?: DocFacts
  /** A video with a sound track (read with ffmpeg; Phase 9b). */
  audio?: boolean
  /** Videos and animations: length in milliseconds (one play). */
  durationMs?: number
  /** An animated GIF, WebP or PNG. */
  animated?: boolean
  /** Animations: how many frames. */
  frames?: number
  /** Videos: frames per second (read with ffmpeg when it was saved). */
  fps?: number
  /** Animations: how many times it plays (0: forever). */
  plays?: number
  /** SVGs: whether it may be drawn live (1.14.0; absent: not tried yet). */
  svgDrawn?: SvgDrawn
  /** 1–5 stars (absent: not rated). */
  rating?: number
  /** The collections it's in. */
  collectionIds?: string[]
  /** A rename in progress (see AssetRenaming). */
  renaming?: AssetRenaming
  /** What was sent for it (Phase 14a; images made before 1.5.0 have none). */
  sent?: SentRecord
  /** The print size it was made for (Phase 14c; a copy: for the guides and Save for print). */
  print?: PrintSize
  /**
   * Kept outside the mask (Phase 14c): the pixels checked outside the mask
   * (all identical), and what it was composited onto (the file that went).
   */
  kept?: KeptRecord
}

/** What an SVG's drawing check found (src/main/media/svg-show.ts). */
export interface SvgDrawn {
  /** The version of the check. */
  check: number
  /** What was drawn (its cleaned text). */
  sha256: string
  /** false: "Too complex to preview" is shown in its place. */
  ok: boolean
}

export interface KeptRecord {
  checked: number
  comparedWith: 'sent' | 'png-copy' | 'smaller-copy'
  /** The model's result came back another size and was resized (inside the mask only). */
  resized: boolean
}

export function assetSource(a: Pick<Asset, 'source'>): AssetSource {
  return a.source ?? 'generated'
}

/** A named group of images (an image can be in several). Membership is on the image. */
export interface Collection {
  id: string
  name: string
  /** A color token name (e.g. 'violet'). */
  color?: string
  /** Order in the list (lower first). */
  order: number
  createdAt: number
  updatedAt: number
}

export type EntityKind =
  | 'project'
  | 'session'
  | 'image'
  | 'collection'
  | 'preset'
  /** A saved conversion recipe (Phase 7b). */
  | 'recipePreset'
  /** One of your skills (Phase 14a). */
  | 'skill'
  /** A batch job (1.8.1): only its record in the Trash; nothing of it is moved. */
  | 'batchJob'

/**
 * A saved conversion (Phase 7b): a recipe without its images (and without a
 * trim, which belongs to one clip), global, applied in the Convert panel.
 */
export interface RecipePreset {
  id: string
  name: string
  recipe: Omit<Recipe, 'inputs'>
  createdAt: number
  updatedAt: number
}

export interface TrashEntry {
  kind: EntityKind
  /** The record as it was, so it can be put back. */
  record:
    | Project
    | Session
    | Asset
    | Collection
    | StylePreset
    | RecipePreset
    | SkillRecord
    | BatchJobRecord
}

/** One of your skills in the Trash (Phase 14a): its whole SKILL.md, so it can come back. */
export interface SkillRecord {
  /** Its name. */
  id: string
  name: string
  text: string
}

/** A file moved into the Trash folder, and where it came from. */
export interface TrashedFile {
  /** Where it was (restored here, or next to it with a suffix if that name is taken). */
  from: string
  /** Where it is now (inside a .trash folder). */
  to: string
  bytes: number
  /** An image's sidecar .json: the image's `from` (it comes back next to the image, under its name). */
  sidecarFor?: string
  /** One of your skills' SKILL.md (Phase 14a): the skill's name (it comes back under a free name). */
  skill?: string
  /**
   * Its bytes' SHA-256 when it was moved (1.7.2): deleting for good removes it
   * only if it's still that file. Older entries have none (an image's file
   * uses its record's hash; anything else stays on disk when the Trash is emptied).
   */
  sha256?: string
}

export interface TrashItem {
  id: string
  /** What was moved to the Trash (the first entry is what you picked; the rest came along). */
  entries: TrashEntry[]
  files: TrashedFile[]
  /** e.g. "Project “Brand kit” and 3 sessions". */
  label: string
  trashedAt: number
}

/** What a permanent delete would remove, with the one-time token that confirms it. */
export interface DeletePreview {
  token: string
  items: number
  files: number
  bytes: number
  /** Batch jobs among them (1.8.1): only taken off the list; their records and folders stay. */
  batchJobs: number
  expiresAt: number
}

/**
 * What a permanent delete did. Items that weren't deleted stay in the Trash:
 * `unavailable` (the file's drive isn't connected) and `failed` (anything else,
 * e.g. the file is open in another app or access was denied), by label.
 */
export interface DeleteResult {
  deleted: number
  unavailable: string[]
  failed: string[]
  /**
   * Files left on disk (1.7.2): not provably the file the Trash recorded (no
   * hash, other bytes, outside its folders, or something else uses it).
   */
  left?: number
}
