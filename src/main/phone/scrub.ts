// Everything the phone gets (answers, live updates, errors) goes through
// toPhone: no file path on this PC ever reaches it. A field holding a path
// (an image's `path`, a library folder) is dropped; a path inside a text (an
// error message) is replaced; the data folder, the library folder and your
// user folder are replaced wherever they appear. Keys never reach this point
// (the phone's allow-list has no handler that returns one), and any text
// that looks like a key or secret is masked anyway: the app's own redactor
// (sk-…, Bearer …, api_key= / key= …) and token= / secret= / password= forms.
// An approved folder's id (a file card's `folderId`, 1.12.0) never goes
// either: the phone has no use for it, and it stays in the chat on the PC.

import { redactKeys } from '@shared/errors'

const ABS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/
/** A Windows path inside a text: from the drive letter (or \\server) to the next quote, space-free run or end. */
const PATH_IN_TEXT = /(?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/])[^\s"'`“”‘’<>|]*/g
// Keys, Bearer values and labelled secrets are masked whatever their length,
// from their first character: a reply that streams in never shows the start of one.
const KEY_IN_TEXT = /\b(?:sk|fk)-[A-Za-z0-9_*.-]+/g
const BEARER_IN_TEXT = /\bBearer\s+[^\s"'`,;&]+/gi
/** A labelled secret: token=, secret:, password =, api_key=, key=… (with or without quotes). */
const SECRET_IN_TEXT =
  /\b((?:access[_-]?|refresh[_-]?|auth[_-]?)?token|(?:client[_-]?)?secret|password|passwd|pwd|api[_-]?key|x-api-key|private[_-]?key|key)(["']?\s*[:=]\s*["']?)[^\s"'`,;&]+/gi
/** Fields that hold a path on this PC: left out entirely (any other text keeps its field, paths masked). */
const PATH_FIELDS: ReadonlySet<string> = new Set([
  'path',
  'dir',
  'folder',
  'dataDir',
  'libraryDir',
  'logsDir',
  'libraryRoot',
  'filePath'
])
/** Fields the phone never gets, whatever they hold: an approved folder's id (Codex round 3 of 1.12.0). */
const PC_ONLY_FIELDS: ReadonlySet<string> = new Set(['folderId'])
const ON_PC = '(a folder on the PC)'
const MAX_DEPTH = 40

export interface ScrubOptions {
  /** Folders to hide wherever they appear (the data folder, the library folder, your user folder). */
  hide: readonly string[]
}

/** The rest of a path after a folder: up to a space, quote or the end. */
const PATH_TAIL = '[^\\s"\'`“”‘’<>|]*'
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function cleanText(s: string, hide: readonly string[]): string {
  let out = s
  // Windows paths aren't case-sensitive: a hidden folder goes in any case, with what follows it.
  for (const h of hide)
    if (h && h.length > 2) out = out.replace(new RegExp(escapeRe(h) + PATH_TAIL, 'gi'), ON_PC)
  out = out.replace(PATH_IN_TEXT, ON_PC).replace(KEY_IN_TEXT, '(a key)')
  return redactKeys(out).replace(BEARER_IN_TEXT, 'Bearer …').replace(SECRET_IN_TEXT, '$1$2…')
}

function walk(v: unknown, o: ScrubOptions, depth: number): unknown {
  if (depth > MAX_DEPTH) return undefined
  if (typeof v === 'string') return cleanText(v, o.hide)
  if (v === null || typeof v !== 'object') return typeof v === 'function' ? undefined : v
  // Bytes never go out this way (images go through the image endpoints).
  if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return undefined
  if (v instanceof Date) return v.toISOString()
  if (Array.isArray(v)) return v.map((x) => walk(x, o, depth + 1))
  if (v instanceof Map || v instanceof Set) return undefined
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (PC_ONLY_FIELDS.has(k)) continue
    // A path field (an image's file, a folder) is left out entirely. Any other
    // text keeps its field (a message may start with a path): the path in it is masked.
    if (typeof x === 'string' && PATH_FIELDS.has(k) && ABS_PATH.test(x)) continue
    const y = walk(x, o, depth + 1)
    if (y !== undefined) out[k] = y
  }
  return out
}

/** `value` as the phone may see it (a copy; the original isn't changed). */
export function toPhone<T>(value: T, o: ScrubOptions): unknown {
  return walk(value, o, 0)
}

/** An error's message as the phone may see it. */
export function phoneError(err: unknown, o: ScrubOptions): string {
  const m = err instanceof Error ? err.message : String(err)
  return cleanText(m, o.hide).slice(0, 500)
}
