// PC file access (Phase 12a, release 1.11.0): the folders you approve in
// Settings → File access, and the Files page that browses them. Read-only.
// Phase 12b (1.12.0) lets the chat model list, search and read the folders
// you turn "The AI may read" on for (src/main/tools/file-tools.ts), each
// access shown to you first. Hard rule 9.
//
// Pure data and functions (no Node, no DOM): the check every name starts
// with, the key and credential names that are never listed or read, what the
// page can show, the limits, and the words for every refusal. The guard that
// applies them on the disk is src/main/files/guard.ts.

import { MAX_UPLOAD_BYTES } from './edits'
import { MAX_PDF_BYTES, MAX_TEXT_FILE_BYTES, TEXT_TYPES } from './documents'

/** At most this many approved folders. */
export const MAX_FOLDERS = 20
/** Folders below an approved one, at most. */
export const MAX_LEVELS = 64
/** Characters in one name, at most (Windows' own limit). */
export const MAX_NAME_CHARS = 255
/** Entries shown for one folder (more: "use Search"). */
export const MAX_LIST_ENTRIES = 10_000
/** Search by name: entries looked at, levels down, results and time, at most. */
export const SEARCH_LIMITS = { entries: 50_000, levels: 32, results: 500, ms: 10_000 } as const
/** A thumbnail or an image preview is made from files up to this size (the attach limit). */
export const MAX_IMAGE_READ_BYTES = MAX_UPLOAD_BYTES
/** A text preview shows this many characters at most (the file itself may be up to 1 MB). */
export const PREVIEW_TEXT_CHARS = 256 * 1024
/** A selected file is read for its preview once it has stayed selected this long. */
export const PREVIEW_DELAY_MS = 250
/**
 * A file this big (or bigger) that takes no room on the disk is probably
 * online-only (OneDrive's Files On-Demand): reading it makes the cloud app
 * download it. Smaller files can take no room because Windows keeps them in
 * the folder's own records (a 3-byte file reports 0 blocks).
 */
export const ONLINE_ONLY_MIN_BYTES = 4096
/** The access log keeps this many days, and at most this many lines. */
export const LOG_KEEP_DAYS = 90
export const LOG_MAX_LINES = 10_000

/** A folder you approved (file-access.json in the app's data folder). */
export interface ApprovedFolder {
  /** Random, 16 hex characters. */
  id: string
  /** Its own name (the last part of its path). */
  name: string
  /** The path the folder picker gave. */
  path: string
  /** Its real path when you approved it (links, junctions and short names resolved): every access uses it. */
  real: string
  /**
   * Its identity when you approved it: the volume's serial number and the
   * folder's file id (decimal). Another folder or drive at the same path
   * (renamed in, or a drive letter reused) isn't this one: it's paused.
   */
  volume: string
  fileId: string
  addedAt: number
}

/** ok; offline: its drive isn't connected; paused: it isn't where it was (moved, renamed, deleted, now a link). */
export type FolderState = 'ok' | 'offline' | 'paused'

/** An approved folder as the window sees it. */
export interface FolderInfo {
  id: string
  name: string
  /** Where it is (in fixtures mode, the sample PC's path). */
  path: string
  addedAt: number
  state: FolderState
  /** Why it isn't ok, in words. */
  problem?: string
  /** The AI's file tools may use it (Phase 12b; off until you turn it on). */
  ai: boolean
  /** Why "The AI may read" can't be on for it (a folder in OneDrive; turned off at start if it was on). */
  aiNote?: string
}

export type EntryKind = 'folder' | 'file' | 'link' | 'shortcut'

/** One entry of a folder, as the Files page lists it. */
export interface FileEntry {
  name: string
  kind: EntryKind
  /** Bytes (0 for folders and links). */
  size: number
  /** Last modified (ms). */
  modified: number
  /** Probably online-only: no automatic thumbnail or preview (reading it downloads it). */
  onlineOnly?: boolean
}

export interface FolderListing {
  folderId: string
  /** The names from the approved folder down to this one ([] for the approved folder itself). */
  names: string[]
  entries: FileEntry[]
  /** Left out: key and credential names, and names the app can't use. */
  hidden: number
  /** More than MAX_LIST_ENTRIES entries: only the first ones are listed. */
  truncated: boolean
}

export interface SearchHit {
  /** The names from the approved folder down to it. */
  names: string[]
  kind: EntryKind
  size: number
  modified: number
  onlineOnly?: boolean
}

export interface SearchResult {
  hits: SearchHit[]
  /** It stopped at one of SEARCH_LIMITS before looking everywhere. */
  stopped: boolean
  /** A newer search started, so this one ended early. */
  cancelled?: boolean
}

/** What the preview pane shows for a file. */
export type FilePreview =
  | {
      kind: 'image'
      /** Up to 40 MP: the file itself. */
      bytes: Uint8Array
      mime: string
      width: number
      height: number
      size: number
      sha256: string
    }
  | {
      kind: 'large'
      /**
       * Over 40 MP: a 512 px WebP picture made from the same bytes as
       * `sha256` (never a thumbnail kept from an earlier read). None: it
       * couldn't be made, so nothing is shown and it can't be attached here.
       */
      thumb?: Uint8Array
      mime: string
      width: number
      height: number
      size: number
      sha256: string
    }
  | {
      kind: 'text'
      text: string
      /** Only the first PREVIEW_TEXT_CHARS characters are in `text`. */
      cut: boolean
      chars: number
      size: number
      sha256: string
    }
  | { kind: 'pdf'; size: number; sha256: string }
  | { kind: 'online'; size: number }
  | { kind: 'none'; size: number; why: string }

/** A call that was refused (its code; `failed`: something else went wrong) and why, in words. */
export interface FileFail {
  ok: false
  code: RefusalCode | 'failed'
  error: string
}

/** A call's result: ok with its value, or refused. */
export type FileResult<T extends object> = ({ ok: true } & T) | FileFail

/** Approving a folder (or Undo of a removal). */
export type FolderResult = FileResult<{ folder: FolderInfo }>

// ─── The access log ──────────────────────────────────────────────────────

/**
 * What a line of the access log is about. ai-on / ai-off: you turned "The AI
 * may read" on or off for a folder; list, search, read: the AI's file tools
 * (Phase 12b; `sent` says whether you chose Send).
 */
export type LogAction =
  | 'approve'
  | 'remove'
  | 'preview'
  | 'attach'
  | 'show'
  | 'refused'
  | 'ai-on'
  | 'ai-off'
  | 'list'
  | 'search'
  | 'read'
/** What was tried when something was refused (switch: "The AI may read"; read: the AI's read_file). */
export type LogTried =
  | 'approve'
  | 'remove'
  | 'list'
  | 'search'
  | 'thumbnail'
  | 'preview'
  | 'attach'
  | 'show'
  | 'switch'
  | 'read'

/**
 * One line of the access log (file-access-log.ndjson): never a file's
 * content, never a key. `by`: you (the Files page, Settings), or the AI (its
 * file tools, Phase 12b).
 */
export interface AccessLogEntry {
  t: number
  by: 'you' | 'ai'
  action: LogAction
  folderId?: string
  /** The approved folder's name. */
  folder?: string
  /** The names below it. */
  names?: string[]
  /** Approving or removing: the folder's path (a refused approval: the folder you picked). */
  path?: string
  tried?: LogTried
  code?: RefusalCode
  /** A file attached: its size and SHA-256, and the chat it went to (its title then). */
  bytes?: number
  sha256?: string
  chat?: string
  /**
   * The AI's list, search or read (Phase 12b): true, you chose Send; false,
   * Cancel. With what went (characters or bytes, and the SHA-256 of exactly
   * that) and where ("OpenAI · GPT-6 Luna").
   */
  sent?: boolean
  chars?: number
  to?: string
  /** A search's words. */
  query?: string
}

/** What a file can be, by its name: what the page offers for it. */
export type FileType = 'image' | 'text' | 'pdf' | 'shortcut' | 'other'

/** Images the app attaches (and previews): PNG, JPEG, WebP, GIF. */
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])

function extOf(name: string): string {
  return /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''
}

/** A Windows shortcut (`.lnk`) or internet shortcut (`.url`): listed, never followed. */
export function isShortcutName(name: string): boolean {
  return /\.(lnk|url)$/i.test(name)
}

export function fileTypeOf(name: string): FileType {
  if (isShortcutName(name)) return 'shortcut'
  const ext = extOf(name)
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (TEXT_TYPES[ext]) return 'text'
  return 'other'
}

/** The most bytes read from a file of this type (its preview and attach limit). */
export function readLimit(type: FileType): number {
  if (type === 'text') return MAX_TEXT_FILE_BYTES
  if (type === 'pdf') return MAX_PDF_BYTES
  return MAX_IMAGE_READ_BYTES
}

// ─── Names ───────────────────────────────────────────────────────────────

/** Windows device names, alone or before an extension (`nul.txt` is NUL too). */
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)$/i

/**
 * Why `name` can't be one name below an approved folder (null: it can). The
 * window sends names, never paths, and each one passes here first:
 * - not empty, not `.` or `..`, at most 255 characters;
 * - none of `< > : " | ? *`, `\` or `/` (so no drive letter, no `\\?\`, no
 *   alternate data stream such as `a.txt:secret`), no control character;
 * - no dot or space at the end (Windows drops them, so `secrets.json.` would
 *   be `secrets.json`);
 * - not a device name (CON, NUL, COM1, LPT¹, CONIN$…), with or without an extension.
 */
export function nameProblem(name: string): string | null {
  if (typeof name !== 'string' || !name) return 'empty'
  if (name === '.' || name === '..') return 'dots'
  if (name.length > MAX_NAME_CHARS) return 'too long'
  // eslint-disable-next-line no-control-regex -- control characters are what's refused
  if (/[<>:"|?*\\/\u0000-\u001f]/.test(name)) return 'character'
  if (/[. ]$/.test(name)) return 'ends with a dot or space'
  if (DEVICE.test(name.split('.')[0].trimEnd())) return 'device name'
  return null
}

/** The names the window sent (a list of strings), if every one passes; otherwise null. */
export function checkNames(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_LEVELS) return null
  for (const n of v) if (typeof n !== 'string' || nameProblem(n)) return null
  return [...(v as string[])]
}

// ─── Keys and credentials ────────────────────────────────────────────────

/** Folders that hold keys and sign-ins (and `.git`, whose config can hold a token). */
const CREDENTIAL_FOLDERS = new Set([
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  '.git',
  '.codex',
  '.claude',
  '.gemini'
])
const CREDENTIAL_NAMES = new Set([
  'credentials',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '_netrc',
  '.git-credentials',
  '.pgpass',
  'wallet.dat'
])
const CREDENTIAL_EXTENSIONS = [
  '.pem',
  '.key',
  '.pfx',
  '.p12',
  '.ppk',
  '.kdbx',
  '.dpapi',
  '.keystore',
  '.jks',
  '.p8',
  '.gpg'
]
const CREDENTIAL_PATTERNS = [
  // Every name starting with .env (.env, .env.local, .envrc, .env-prod.txt…).
  /^\.env/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/,
  /^credentials.*\.json$/,
  /^client_secret.*\.json$/
]

/**
 * A key or credential name (a file or a folder, any letter case): never
 * listed, found by search or read, wherever it is below an approved folder,
 * and a folder with one in its path can't be approved. By name only: your
 * choice of folders is the real control; this is a second one.
 */
export function isCredentialName(name: string): boolean {
  const n = name.toLowerCase()
  return (
    CREDENTIAL_FOLDERS.has(n) ||
    CREDENTIAL_NAMES.has(n) ||
    CREDENTIAL_EXTENSIONS.some((e) => n.endsWith(e)) ||
    CREDENTIAL_PATTERNS.some((r) => r.test(n))
  )
}

// ─── Refusals ────────────────────────────────────────────────────────────

export type RefusalCode =
  // Approving a folder
  | 'drive-root'
  | 'network'
  | 'data-folder'
  | 'system'
  | 'credential-folder'
  | 'inside-approved'
  | 'around-approved'
  | 'too-many'
  | 'not-a-folder'
  // Any access
  | 'not-approved'
  | 'paused'
  | 'offline'
  | 'bad-name'
  | 'elsewhere'
  | 'link'
  | 'shortcut'
  | 'credential'
  | 'hard-link'
  | 'not-found'
  | 'not-a-file'
  | 'too-large'
  | 'changed'
  | 'folder-changed'
  | 'removed'
  | 'mismatch'
  | 'unreadable'
  // The window's request itself, or Attach's own checks
  | 'bad-request'
  | 'attach-check'
  // The AI's file tools (Phase 12b)
  | 'not-for-ai'
  | 'ai-limit'
  | 'ai-request'
  | 'online-only'
  | 'ai-kind'
  | 'ai-onedrive'

/** The words for each refusal (some get the folder's name or the size added by the caller). */
export const REFUSED: Record<RefusalCode, string> = {
  'drive-root': 'A whole drive can’t be approved: choose a folder on it.',
  network:
    'Network folders (a mapped drive or a \\\\server\\share path) can’t be approved: choose a folder on this PC.',
  'data-folder':
    'The app’s own data folder, a folder in it, or a folder that holds it (like your user folder) can’t be approved.',
  system:
    'Windows, Program Files, ProgramData and AppData can’t be approved (other apps’ settings and sign-ins live there), nor a folder that holds one of them.',
  'credential-folder': 'A folder for keys or sign-ins (like .ssh or .aws) can’t be approved.',
  'inside-approved': 'That folder is approved already, as part of an approved folder.',
  'around-approved': 'That folder holds a folder that’s approved already: remove that one first.',
  'too-many': `At most ${MAX_FOLDERS} folders can be approved.`,
  'not-a-folder': 'That isn’t a folder.',
  'not-approved': 'That folder isn’t approved any more.',
  paused:
    'This folder isn’t the one you approved where you approved it (moved, renamed, deleted, replaced by another folder or drive, or now a link), so it’s paused. Remove it and add it again in Settings → File access.',
  offline: 'This folder’s drive isn’t connected.',
  'bad-name': 'That name can’t be used here.',
  elsewhere:
    'That name leads somewhere else (a short name, another spelling or a link): use the name as it’s listed.',
  link: 'Links, junctions and mount points aren’t followed.',
  shortcut: 'Shortcuts aren’t followed. Use Show in folder, then open it in Explorer.',
  credential: 'Key and credential files are never shown or read.',
  'hard-link':
    'This file has more than one name (a hard link), so the app can’t tell where it really is: it isn’t read.',
  'not-found': 'It isn’t there any more.',
  'not-a-file': 'That isn’t a file.',
  'too-large': 'The file is too large to read here.',
  changed: 'The file changed while it was being read: try again.',
  'folder-changed':
    'This folder changed while it was being read (moved, replaced or swapped for a link), so nothing from it was kept: try again.',
  removed: 'The folder was removed from File access while it was being read: nothing was kept.',
  mismatch: 'This file changed since its preview: look at it again.',
  unreadable: 'It couldn’t be read.',
  'bad-request':
    'The request wasn’t one File access takes (an approved folder’s id, names below it, a preview’s SHA-256), so nothing was done.',
  'attach-check': 'Attach’s own checks refused it (its kind, size or content).',
  'not-for-ai':
    'The AI may not read that folder: only folders with “The AI may read” on (Settings → File access).',
  'ai-limit': 'This reply has reached the file limit (what it may read in one reply).',
  'ai-request':
    'The chat model’s request wasn’t one the file tools take (a folder it may read, names below it), so nothing was read.',
  'online-only':
    'This file is probably online-only (OneDrive): reading it would download it, so the AI doesn’t read it. Make it available on this PC first.',
  'ai-kind': 'The AI can read text files only.',
  'ai-onedrive':
    'The AI can’t read a folder in OneDrive, one holding it or one named like it: a small file there may be online-only, and the app can’t tell without downloading it. Copy the files to a folder outside OneDrive and approve that one.'
}
