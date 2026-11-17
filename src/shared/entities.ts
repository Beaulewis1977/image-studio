// The app's records: projects, sessions (chats), and image assets. Phase 1
// stores them and moves them to the Trash; later phases fill in the rest
// (messages, generation, the gallery).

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
  /** Cost so far, in USD. */
  costUsd?: number
}

export interface Asset {
  id: string
  /** The file, inside the library folder. */
  path: string
  name: string
  width?: number
  height?: number
  bytes?: number
  format: string
  prompt?: string
  revisedPrompt?: string
  /** The models used (recorded on every image). */
  imageModel?: string
  chatModel?: string
  sessionId?: string | null
  messageId?: string | null
  parentId?: string | null
  costUsd?: number
  favorite?: boolean
  tags?: string[]
  createdAt: number
}

export type EntityKind = 'project' | 'session' | 'image'

export interface TrashEntry {
  kind: EntityKind
  /** The record as it was, so it can be put back. */
  record: Project | Session | Asset
}

/** A file moved into the Trash folder, and where it came from. */
export interface TrashedFile {
  /** Where it was (restored here, or next to it with a suffix if that name is taken). */
  from: string
  /** Where it is now (inside a .trash folder). */
  to: string
  bytes: number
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
}
