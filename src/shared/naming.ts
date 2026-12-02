// File names for saved images: the name pattern from Settings → Library &
// files, made safe for Windows, and never overwriting (a taken name gets a
// suffix). Pure functions; the main process checks which names exist.

export interface NameParts {
  project?: string
  session?: string
  title?: string
  model?: string
  /** The image's number within its message (1-based). */
  n?: number
  date?: Date
}

/** Names Windows reserves (in any case, with or without an extension). */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i

/** One file or folder name: no characters Windows forbids, no trailing dots/spaces, not reserved. */
export function safeSegment(s: string, fallback = 'untitled', max = 60): string {
  let out = s
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (out.length > max) out = out.slice(0, max).trim()
  out = out.replace(/[. ]+$/g, '')
  if (!out || /^\.+$/.test(out)) out = fallback
  if (RESERVED.test(out)) out = `_${out}`
  return out
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0')
}

export function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function localTime(d: Date): string {
  return `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/**
 * The relative path (with `/` between folders, no extension) a pattern makes,
 * e.g. `{project}/{date}_{title}_{n}` → `Brand kit/2026-11-17_red fox_1`.
 */
export function renderPattern(pattern: string, parts: NameParts): string {
  const date = parts.date ?? new Date()
  const values: Record<string, string> = {
    project: parts.project?.trim() || 'No project',
    session: parts.session?.trim() || 'Untitled chat',
    title: parts.title?.trim() || 'image',
    model: parts.model?.trim() || 'model',
    n: String(parts.n ?? 1),
    date: localDate(date),
    time: localTime(date)
  }
  const filled = pattern.replace(/\{(\w+)\}/g, (all, key: string) =>
    key in values ? values[key].replace(/[\\/]/g, ' ') : all
  )
  const segments = filled
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..')
  if (!segments.length) return 'image'
  return segments
    .map((s, i) => safeSegment(s, i === segments.length - 1 ? 'image' : 'folder'))
    .join('/')
}

/**
 * The first free name: `name.ext`, then `name (2).ext`, `name (3).ext` …
 * `taken` says whether a name (compared case-insensitively, as on Windows) is used.
 */
export function uniqueName(base: string, ext: string, taken: (name: string) => boolean): string {
  const dot = ext ? (ext.startsWith('.') ? ext : `.${ext}`) : ''
  const first = `${base}${dot}`
  if (!taken(first)) return first
  for (let i = 2; i < 100_000; i++) {
    const candidate = `${base} (${i})${dot}`
    if (!taken(candidate)) return candidate
  }
  throw new Error(`No free file name for ${first}`)
}

/** The most a file name from the chat model or the Name box keeps (Phase 14a). */
export const FILE_NAME_MAX = 60

/**
 * A file name you or the chat model gave (Phase 14a), made safe for {title}:
 * no folders (only the last part of a path), no extension, no characters
 * Windows forbids, not reserved, at most 60 characters. Empty when nothing
 * usable is left (the usual naming is used then).
 */
export function cleanFileName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const last =
    raw
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop() ?? ''
  const noExt = last.trim().replace(/\.(png|jpe?g|webp|gif|svg|avif|mp4|webm|apng)$/i, '')
  const out = safeSegment(noExt, '', FILE_NAME_MAX)
  return /^_?\.*$/.test(out) ? '' : out
}

/**
 * An image's name from the Name box (wins) or the chat model, numbered
 * `_1`, `_2`… when one request makes several. Null: the usual naming.
 */
export function givenName(
  box: string | undefined,
  model: string | undefined,
  n: number,
  count: number
): { value: string; from: 'box' | 'model' } | null {
  const b = cleanFileName(box)
  const m = cleanFileName(model)
  const base = b || m
  if (!base) return null
  return { value: count > 1 ? `${base}_${n}` : base, from: b ? 'box' : 'model' }
}
