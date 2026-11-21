// Everything the phone gets (answers, live updates, errors) goes through
// toPhone: no file path on this PC ever reaches it. A field holding a path
// (an image's `path`, a library folder) is dropped; a path inside a text (an
// error message) is replaced; the data folder, the library folder and your
// user folder are replaced wherever they appear. Keys never reach this point
// (the phone's allow-list has no handler that returns one), and any text
// that looks like a key or secret is masked anyway: the app's own redactor
// (sk-…, Bearer …, api_key= / key= …) and token= / secret= / password= forms.

import { redactKeys } from '@shared/errors'

const ABS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/
/** A Windows path inside a text: from the drive letter (or \\server) to the next quote, space-free run or end. */
const PATH_IN_TEXT = /(?:[A-Za-z]:[\\/]|\\\\[^\\/\s]+[\\/])[^\s"'`“”‘’<>|]*/g
const KEY_IN_TEXT = /\b(?:sk|fk)-[A-Za-z0-9_-]{8,}/g
/** Secrets after token=, secret: or password = (with or without quotes). */
const SECRET_IN_TEXT =
  /\b((?:access[_-]?|refresh[_-]?|auth[_-]?)?token|secret|password|passwd|pwd)(["']?\s*[:=]\s*["']?)[^\s"'`,;&]{8,}/gi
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
  return redactKeys(out).replace(SECRET_IN_TEXT, '$1$2…')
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
    // A field that is a path on this PC is left out entirely.
    if (typeof x === 'string' && ABS_PATH.test(x)) continue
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
