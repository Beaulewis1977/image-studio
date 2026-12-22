// The file-access log (Phase 12a): file-access-log.ndjson in the app's data
// folder, one line per event. What it records: a folder approved or removed,
// a preview shown, a file attached (its size, SHA-256 and the chat it went
// to), Show in folder, and every refusal (what was tried and why). Never a
// file's content, never a key. Your own listings, searches and thumbnails
// aren't recorded (only names and pictures on your own screen). "The AI may
// read" turned on or off is recorded too (Phase 12b).
//
// Kept 90 days and at most 10,000 lines: trimmed when the app starts, and
// whenever a line would pass 10,000 (down to 9,500, so a burst of lines
// doesn't rewrite the file for each one); a line older than 90 days is never
// listed, trimmed yet or not. Never backed up, never sent to the phone. Clear
// log (Settings → File access, after you confirm) empties it. A line that
// can't be written is said so in the app's log; nothing else stops because
// of it.

import { LOG_KEEP_DAYS, LOG_MAX_LINES, type AccessLogEntry, type LogAction } from '@shared/files'
import { log } from '../core/logger'
import { appendNdjson, readNdjson, writeNdjson } from '../core/ndjson'

export const FILE_ACCESS_LOG = 'file-access-log.ndjson'

const DAY = 24 * 60 * 60 * 1000
/** A line that would pass LOG_MAX_LINES trims the log to this many fewer. */
const ROOM = 500
const ACTIONS: readonly LogAction[] = [
  'approve',
  'remove',
  'preview',
  'attach',
  'show',
  'refused',
  'ai-on',
  'ai-off',
  'list',
  'search',
  'read'
]

/** A line read back: only the shape the app writes. */
function valid(r: unknown): r is AccessLogEntry {
  const e = r as Partial<AccessLogEntry> | null
  return (
    !!e &&
    typeof e === 'object' &&
    typeof e.t === 'number' &&
    Number.isFinite(e.t) &&
    (e.by === 'you' || e.by === 'ai') &&
    ACTIONS.includes(e.action as LogAction)
  )
}

export interface LogFilter {
  folderId?: string
  refusedOnly?: boolean
  /** The AI's lines only (its file tools, Phase 12b). */
  aiOnly?: boolean
  /** Newest first, at most this many (default 500). */
  limit?: number
}

export class AccessLog {
  /** Writes run one at a time (lines in order, a trim never between a read and its rewrite). */
  private queue: Promise<unknown> = Promise.resolve()
  /** Lines in the file, as last counted (null: not counted yet). */
  private lines: number | null = null
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly path: string,
    private readonly roots: readonly string[],
    private readonly now: () => number = Date.now
  ) {}

  /** Called once a line is written, or the log is cleared (1.12.1: Settings shows it). */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private changed(): void {
    for (const l of this.listeners) l()
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  /**
   * Add a line (`by`: you unless said; the AI's file tools say so). Never
   * throws: a line that can't be written is said so in the app's log.
   */
  add(e: Omit<AccessLogEntry, 't' | 'by'> & { by?: AccessLogEntry['by'] }): Promise<void> {
    const { by = 'you', ...rest } = e
    const entry: AccessLogEntry = { t: this.now(), by, ...rest }
    return this.serial(async () => {
      // Never past 10,000 lines: not counted yet, or full, trims first (a trim
      // that fails is said so; the line is still written).
      if (this.lines === null || this.lines >= LOG_MAX_LINES)
        await this.trimNow(LOG_MAX_LINES - ROOM - 1).catch((err: unknown) => {
          log.warn(`Couldn’t trim the file-access log: ${(err as Error).message}`)
        })
      try {
        await appendNdjson(this.path, [entry], this.roots)
        if (this.lines !== null) this.lines++
        this.changed()
      } catch (err) {
        log.warn(`Couldn’t write the file-access log: ${(err as Error).message}`)
      }
    })
  }

  /** Keep the last 90 days, at most 10,000 lines (when the app starts). */
  trim(): Promise<void> {
    return this.serial(() =>
      this.trimNow().catch((err: unknown) => {
        log.warn(`Couldn’t trim the file-access log: ${(err as Error).message}`)
      })
    )
  }

  /** Keep the last 90 days, at most `max` lines; counts what's kept. */
  private async trimNow(max = LOG_MAX_LINES): Promise<void> {
    this.lines = null
    const { rows, unreadable } = await readNdjson<unknown>(this.path)
    if (unreadable) return
    const from = this.now() - LOG_KEEP_DAYS * DAY
    const kept = rows.filter((r): r is AccessLogEntry => valid(r) && r.t >= from).slice(-max)
    if (kept.length !== rows.length) await writeNdjson(this.path, kept, this.roots)
    this.lines = kept.length
  }

  /** The lines, newest first (never one older than 90 days, trimmed yet or not). */
  async list(f: LogFilter = {}): Promise<AccessLogEntry[]> {
    await this.queue
    const { rows } = await readNdjson<unknown>(this.path)
    const out: AccessLogEntry[] = []
    const limit = Math.max(1, Math.min(f.limit ?? 500, LOG_MAX_LINES))
    const from = this.now() - LOG_KEEP_DAYS * DAY
    for (let i = rows.length - 1; i >= 0 && out.length < limit; i--) {
      const r = rows[i]
      if (!valid(r) || r.t < from) continue
      if (f.folderId && r.folderId !== f.folderId) continue
      if (f.refusedOnly && r.action !== 'refused') continue
      if (f.aiOnly && r.by !== 'ai') continue
      out.push(r)
    }
    return out
  }

  /** Empty the log (after you confirm). */
  clear(): Promise<void> {
    return this.serial(async () => {
      await writeNdjson(this.path, [], this.roots)
      this.lines = 0
      this.changed()
      log.info('The file-access log was cleared')
    })
  }
}
