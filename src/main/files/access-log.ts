// The file-access log (Phase 12a): file-access-log.ndjson in the app's data
// folder, one line per event. What it records: a folder approved or removed,
// a preview shown, a file attached (its size, SHA-256 and the chat it went
// to), Show in folder, and every refusal (what was tried and why). Never a
// file's content, never a key. Listings, searches and thumbnails aren't
// recorded (only names and pictures on your own screen).
//
// Kept 90 days and at most 10,000 lines: trimmed when the app starts and
// every 500 lines after. Never backed up, never sent to the phone. Clear log
// (Settings → File access, after you confirm) empties it. A line that can't
// be written is said so in the app's log; nothing else stops because of it.

import { LOG_KEEP_DAYS, LOG_MAX_LINES, type AccessLogEntry, type LogAction } from '@shared/files'
import { log } from '../core/logger'
import { appendNdjson, readNdjson, writeNdjson } from '../core/ndjson'

export const FILE_ACCESS_LOG = 'file-access-log.ndjson'

const DAY = 24 * 60 * 60 * 1000
const TRIM_EVERY = 500
const ACTIONS: readonly LogAction[] = ['approve', 'remove', 'preview', 'attach', 'show', 'refused']

/** A line read back: only the shape the app writes. */
function valid(r: unknown): r is AccessLogEntry {
  const e = r as Partial<AccessLogEntry> | null
  return (
    !!e &&
    typeof e === 'object' &&
    typeof e.t === 'number' &&
    Number.isFinite(e.t) &&
    e.by === 'you' &&
    ACTIONS.includes(e.action as LogAction)
  )
}

export interface LogFilter {
  folderId?: string
  refusedOnly?: boolean
  /** Newest first, at most this many (default 500). */
  limit?: number
}

export class AccessLog {
  /** Writes run one at a time (lines in order, a trim never between a read and its rewrite). */
  private queue: Promise<unknown> = Promise.resolve()
  private appended = 0

  constructor(
    private readonly path: string,
    private readonly roots: readonly string[],
    private readonly now: () => number = Date.now
  ) {}

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  /** Add a line. Never throws: a line that can't be written is said so in the app's log. */
  add(e: Omit<AccessLogEntry, 't' | 'by'>): Promise<void> {
    const entry: AccessLogEntry = { t: this.now(), by: 'you', ...e }
    return this.serial(async () => {
      try {
        await appendNdjson(this.path, [entry], this.roots)
        if (++this.appended % TRIM_EVERY === 0) await this.trimNow()
      } catch (err) {
        log.warn(`Couldn’t write the file-access log: ${(err as Error).message}`)
      }
    })
  }

  /** Keep the last 90 days, at most 10,000 lines (when the app starts, and every 500 lines). */
  trim(): Promise<void> {
    return this.serial(() =>
      this.trimNow().catch((err: unknown) => {
        log.warn(`Couldn’t trim the file-access log: ${(err as Error).message}`)
      })
    )
  }

  private async trimNow(): Promise<void> {
    const { rows, unreadable } = await readNdjson<unknown>(this.path)
    if (unreadable) return
    const from = this.now() - LOG_KEEP_DAYS * DAY
    const kept = rows
      .filter((r): r is AccessLogEntry => valid(r) && r.t >= from)
      .slice(-LOG_MAX_LINES)
    if (kept.length !== rows.length) await writeNdjson(this.path, kept, this.roots)
  }

  /** The lines, newest first. */
  async list(f: LogFilter = {}): Promise<AccessLogEntry[]> {
    await this.queue
    const { rows } = await readNdjson<unknown>(this.path)
    const out: AccessLogEntry[] = []
    const limit = Math.max(1, Math.min(f.limit ?? 500, LOG_MAX_LINES))
    for (let i = rows.length - 1; i >= 0 && out.length < limit; i--) {
      const r = rows[i]
      if (!valid(r)) continue
      if (f.folderId && r.folderId !== f.folderId) continue
      if (f.refusedOnly && r.action !== 'refused') continue
      out.push(r)
    }
    return out
  }

  /** Empty the log (after you confirm). */
  clear(): Promise<void> {
    return this.serial(async () => {
      await writeNdjson(this.path, [], this.roots)
      this.appended = 0
      log.info('The file-access log was cleared')
    })
  }
}
