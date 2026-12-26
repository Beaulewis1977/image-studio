// One chat's messages, saved as they arrive (CLAUDE.md, Chat screen →
// "Nothing gets lost"). An append-only file per session,
// db/messages/<session id>.ndjson:
//
//   {"t":"put","m":{…message…}}        a message, whole (new, or changed)
//   {"t":"text","id":"…","d":"…"}       text added to a message while it streams
//   {"t":"del","id":"…"}                a queued message you removed
//   {"t":"state","s":{…}|null}          the provider's note for continuing the chat
//
// Streamed text is batched (about every 250 ms) and written without waiting
// for the disk; a message that changes status (sent, finished, stopped,
// failed) is synced to disk before the change is reported. Reading folds the
// rows back together; a torn last line (power loss) costs only that line. A
// reply that was still arriving when the app closed or crashed comes back as
// "interrupted" (its text so far is kept), unless its background job resumes.
// The file is rewritten compactly (atomically) when it grows large.

import { join } from 'node:path'
import { dropWorkingNotes, SVG_TOOLS, type Message } from '@shared/chat'
import { log } from '../core/logger'
import { appendNdjson, readNdjson, writeNdjson } from '../core/ndjson'
import type { ChatState } from '../providers/types'

type Row =
  | { t: 'put'; m: Message }
  | { t: 'text'; id: string; d: string }
  | { t: 'del'; id: string }
  | { t: 'state'; s: ChatState | null }

/** Rewrite the file compactly above this size. */
const COMPACT_BYTES = 4 * 1024 * 1024
const TEXT_FLUSH_MS = 250

export function messagesPath(dataDir: string, sessionId: string): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(sessionId)) throw new Error('Invalid session id')
  return join(dataDir, 'db', 'messages', `${sessionId}.ndjson`)
}

function isMessage(m: unknown): m is Message {
  return (
    !!m &&
    typeof m === 'object' &&
    typeof (m as Message).id === 'string' &&
    ((m as Message).role === 'user' || (m as Message).role === 'assistant')
  )
}

/**
 * A provider's note as it may be kept for the next message, or null (1.14.0):
 * one that holds a call to a tool that writes SVGs (Gemini's: Animate SVG,
 * draw_svg, edit_svg) would send the whole code again with every later
 * message, billed but not in the estimate. Never saved, and dropped when an
 * older chat (1.13.0 and before) is opened: the app's own copy goes instead.
 */
export function noteToKeep(s: ChatState | null): ChatState | null {
  if (!s) return null
  const data = JSON.stringify(s.data ?? {})
  return SVG_TOOLS.some((n) => data.includes(`"name":${JSON.stringify(n)}`)) ? null : s
}

/** Fold the file's rows into messages and state. */
export function foldRows(rows: unknown[]): {
  messages: Map<string, Message>
  state: ChatState | null
} {
  const messages = new Map<string, Message>()
  let state: ChatState | null = null
  for (const r of rows as Row[]) {
    if (!r || typeof r !== 'object') continue
    if (r.t === 'put' && isMessage(r.m)) messages.set(r.m.id, r.m)
    else if (r.t === 'text' && typeof r.id === 'string' && typeof r.d === 'string') {
      const m = messages.get(r.id)
      if (m) messages.set(r.id, { ...m, text: m.text + r.d })
    } else if (r.t === 'del' && typeof r.id === 'string') messages.delete(r.id)
    else if (r.t === 'state') state = r.s && typeof r.s === 'object' ? r.s : null
  }
  return { messages, state }
}

/**
 * A reply caught while it was being made: the app closed then, or a copy was
 * made of it then (Duplicate, 1.9.2; the same rule). One you'd pressed Stop on
 * is stopped (never picked up again), any other interrupted; a reply "may have
 * been charged"; its images still to come failed, and its tool cards that ran
 * or waited for your OK cancelled (an OK can't be given any more: Retry asks
 * again).
 */
export function caughtMidway(m: Message, now: number): Message {
  const { stopping, ...rest } = m
  return dropWorkingNotes({
    ...rest,
    status: stopping ? 'stopped' : 'interrupted',
    updatedAt: now,
    charged: m.role === 'assistant' ? 'maybe' : m.charged,
    items: m.items?.map((i) =>
      i.type === 'image' && i.status === 'pending'
        ? { ...i, status: 'failed' as const }
        : i.type === 'tool' && (i.status === 'running' || i.status === 'waiting')
          ? {
              ...i,
              status: 'cancelled' as const,
              // A card that waited for your OK: it can't be OK'd any more (Retry asks again).
              ...(i.status === 'waiting'
                ? {
                    confirm: undefined,
                    note: 'The app closed while this waited for your OK. Retry the reply to ask again.'
                  }
                : {})
            }
          : i
    )
  })
}

export class SessionLog {
  private messages = new Map<string, Message>()
  private state: ChatState | null = null
  private pending: Row[] = []
  private syncWanted = false
  private writing: Promise<void> = Promise.resolve()
  private timer: NodeJS.Timeout | undefined
  private bytes = 0
  private failures = 0
  private closed = false

  private constructor(
    readonly path: string,
    private readonly roots: () => readonly string[]
  ) {}

  /**
   * Open a session's log. Messages that were on their way when the app
   * stopped (sending, streaming) are marked interrupted: `resumable` names
   * the ones whose background job will pick up instead.
   */
  static async open(
    path: string,
    roots: () => readonly string[],
    resumable: (m: Message) => boolean = () => false
  ): Promise<SessionLog> {
    const l = new SessionLog(path, roots)
    const { rows, bytes } = await readNdjson<Row>(path)
    const folded = foldRows(rows)
    l.messages = folded.messages
    l.state = noteToKeep(folded.state)
    l.bytes = bytes
    const now = Date.now()
    for (const m of l.messages.values()) {
      if ((m.status === 'sending' || m.status === 'streaming') && !resumable(m)) {
        l.messages.set(m.id, caughtMidway(m, now))
        l.queue({ t: 'put', m: l.messages.get(m.id)! }, true)
      }
    }
    if (bytes > COMPACT_BYTES) await l.compact()
    return l
  }

  list(): Message[] {
    return [...this.messages.values()].sort(
      (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)
    )
  }

  get(id: string): Message | undefined {
    return this.messages.get(id)
  }

  get chatState(): ChatState | null {
    return this.state
  }

  /** Save a message whole. `sync`: on disk before flush() resolves (status changes). */
  put(m: Message, sync = true): void {
    this.messages.set(m.id, m)
    this.queue({ t: 'put', m }, sync)
  }

  /** Text arriving while a reply streams (batched, not synced). */
  appendText(id: string, delta: string): void {
    const m = this.messages.get(id)
    if (!m || !delta) return
    this.messages.set(id, { ...m, text: m.text + delta, updatedAt: Date.now() })
    const last = this.pending[this.pending.length - 1]
    if (last && last.t === 'text' && last.id === id) last.d += delta
    else this.pending.push({ t: 'text', id, d: delta })
    this.schedule(TEXT_FLUSH_MS)
  }

  remove(id: string): void {
    if (!this.messages.delete(id)) return
    this.queue({ t: 'del', id }, true)
  }

  setState(s: ChatState | null): void {
    this.state = noteToKeep(s)
    this.queue({ t: 'state', s: this.state }, true)
  }

  private queue(row: Row, sync: boolean): void {
    this.pending.push(row)
    if (sync) this.syncWanted = true
    this.schedule(sync ? 0 : TEXT_FLUSH_MS)
  }

  private schedule(ms: number): void {
    if (this.closed) return
    if (this.timer && ms > 0) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush().catch(() => undefined)
    }, ms)
  }

  /** Write what's pending (in order). A failed write keeps the rows and retries later. */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    const run = async (): Promise<void> => {
      if (!this.pending.length) return
      const rows = this.pending
      const sync = this.syncWanted
      this.pending = []
      this.syncWanted = false
      try {
        this.bytes += await appendNdjson(this.path, rows, this.roots(), sync)
        this.failures = 0
      } catch (err) {
        // Nothing is lost: the rows go back in front and are written again later.
        this.pending = [...rows, ...this.pending]
        this.syncWanted = this.syncWanted || sync
        this.failures++
        log.warn(`Couldn’t save chat ${this.path}: ${(err as Error).message}`)
        if (!this.closed) {
          const wait = Math.min(30_000, 1_000 * 2 ** Math.min(this.failures, 5))
          this.timer = setTimeout(() => {
            this.timer = undefined
            void this.flush().catch(() => undefined)
          }, wait)
        }
        throw err
      }
    }
    const next = this.writing.then(run, run)
    this.writing = next.catch(() => undefined)
    return next
  }

  /** Rewrite the file as one row per message (atomic: the old file stays until the new one is complete). */
  async compact(): Promise<void> {
    await this.flush().catch(() => undefined)
    if (this.pending.length) return
    const rows: Row[] = [...this.list().map((m) => ({ t: 'put' as const, m }))]
    if (this.state) rows.push({ t: 'state', s: this.state })
    const run = async (): Promise<void> => {
      await writeNdjson(this.path, rows, this.roots())
      this.bytes = Buffer.byteLength(rows.map((r) => JSON.stringify(r)).join('\n'))
    }
    const next = this.writing.then(run, run)
    this.writing = next.catch(() => undefined)
    await next
  }

  /** Big enough to compact. */
  get large(): boolean {
    return this.bytes > COMPACT_BYTES
  }

  async close(): Promise<void> {
    await this.flush().catch(() => undefined)
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
  }
}
