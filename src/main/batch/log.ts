// A batch job's own log (Phase 15): append-only NDJSON in the app's data
// folder, one row per chunk step (the latest row per chunk wins) and one per
// image saved or failed. Never jobs.ndjson: its startup closes jobs that have
// no chat.
//
// Two permanent "sent" lists back it up: <data>\batch\sent.ndjson and
// .sent.ndjson in the job's folder. Every recipe of a chunk is on both
// (synced) before its upload. Next chunk never picks a recipe on either list;
// Retry failed picks only recipes OpenAI's error file reported with an error
// (in the chunk they were last sent in). A recipe whose result is unknown (it
// may be paid) goes again only with "Send these again" or Redo selected.
//
// The log or a list that's missing, unreadable or has a damaged line while the
// job has any chunk is never taken as empty: the job stops (every recipe
// unknown, nothing sent or imported).

import { readFile } from 'node:fs/promises'
import { appendNdjson, writeNdjson } from '../core/ndjson'
import { idKey, type ChunkRequest, type RowStatus } from '../../shared/batch'

/**
 * A chunk's steps: written (synced) before anything goes to OpenAI, then
 * after each step. `preparing`: recorded, nothing uploaded yet. `uploaded`:
 * the input file is at OpenAI, the batch may or may not have been created.
 * `submitted`: the batch exists (its id is known). `downloaded`: OpenAI
 * finished it and the results are being saved. `done`: every result saved
 * and the cost settled. `not-sent`: no batch was ever created (nothing ran,
 * nothing charged). `unknown`: it was uploaded but its batch couldn't be
 * found; it may have been made (and be paid), so its recipes are never sent
 * again by Next chunk or Retry failed. A chunk's state only moves forward.
 */
export type ChunkState =
  'preparing' | 'uploaded' | 'submitted' | 'downloaded' | 'done' | 'not-sent' | 'unknown'

/** How far each state is (a chunk never goes back; the ends are final). */
const RANK: Record<ChunkState, number> = {
  preparing: 0,
  uploaded: 1,
  submitted: 2,
  downloaded: 3,
  done: 4,
  'not-sent': 4,
  unknown: 4
}

/** Why a job is stopped: one of its records is missing, unreadable or damaged. */
export const stoppedBecause = (what: string): string =>
  `This job is stopped: ${what} is missing, can’t be read or has a damaged line, so the app can’t tell which recipes were sent. Nothing is sent or imported for it, and no recipe counts as not sent. Put the file back as it was (or close the program that has it open), then restart the app.`

/** How a record file read: every line, or why not. */
export type StrictRead<T> =
  { state: 'ok'; rows: T[] } | { state: 'missing' | 'unreadable' | 'damaged'; rows: T[] }

/** Read an NDJSON record strictly: any line that isn't JSON makes it damaged (never skipped). */
export async function readStrict<T>(path: string): Promise<StrictRead<T>> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException)?.code === 'ENOENT'
    return { state: missing ? 'missing' : 'unreadable', rows: [] }
  }
  const rows: T[] = []
  for (const line of text.split('\n')) {
    const l = line.trim()
    if (!l) continue
    try {
      rows.push(JSON.parse(l) as T)
    } catch {
      return { state: 'damaged', rows: [] }
    }
  }
  return { state: 'ok', rows }
}

/** One row of a sent list: a chunk's recipes, before its upload. */
export interface SentRow {
  job: string
  chunk: string
  ids: string[]
  at: number
}

/** A sent list as read at start (`what`: how the stop message names it). */
export interface SentList {
  what: string
  read: StrictRead<SentRow> | { state: 'refused'; rows: SentRow[]; why: string }
}

export const OPEN_STATES: ReadonlySet<ChunkState> = new Set([
  'preparing',
  'uploaded',
  'submitted',
  'downloaded'
])

/** What OpenAI last said about a chunk's batch. */
export interface ChunkRemote {
  status: string
  total: number
  completed: number
  failed: number
  outputFileId?: string | null
  errorFileId?: string | null
  /** When OpenAI deletes the results (ms; 30 days after they're made). */
  resultsExpireAt?: number | null
  /** Its usage totals, when OpenAI reports them. */
  usage?: { input: number; output: number } | null
  /** Those totals at the dearest rates (USD), worked out when the batch ended. */
  usageUsd?: number | null
  errors?: string | null
}

export interface ChunkRecord {
  id: string
  jobId: string
  /** 1, 2, 3… in the job. */
  seq: number
  kind: ChunkRequest['kind']
  /** The recipe IDs sent, and each one's prompt hash (same order). */
  ids: string[]
  hashes: string[]
  /** The estimate and the most it can cost (USD, batch price), from the OK. */
  estimate: number
  bound: number
  state: ChunkState
  createdAt: number
  inputFileId?: string
  batchId?: string
  submittedAt?: number
  remote?: ChunkRemote
  endedAt?: number
  /** Settled cost (USD). */
  cost?: number
  /** Why it was not sent, or OpenAI's message for a failed batch. */
  error?: string
  /** An unknown chunk you resolved: its bound is no longer held. */
  resolvedAt?: number
}

/** An image saved for a recipe. */
export interface ImgEvent {
  t: 'img'
  id: string
  chunk: string
  batchId: string
  hash: string
  /** Its file in the job folder (masters\<id>.jpg, or clashes\… if the name was taken). */
  master: string
  clash?: boolean
  width: number
  height: number
  bytes: number
  sha256: string
  cost: number
  webp?: string
  webpLarge?: string
  webpError?: string
  at: number
}

/** A recipe that came back without an image (failed, expired, cancelled or missing). */
export interface FailEvent {
  t: 'fail'
  id: string
  chunk: string
  batchId?: string
  code: string
  message: string
  /** What OpenAI reported it cost, if anything (usually nothing). */
  cost?: number
  /** OpenAI's error file reported it with an error: Retry failed may send it again. */
  retry?: true
  at: number
}

export type LogEvent = { t: 'chunk'; c: ChunkRecord } | ImgEvent | FailEvent

export class JobLog {
  private chunks = new Map<string, ChunkRecord>()
  private outcome = new Map<string, ImgEvent | FailEvent>()
  /** Recipes in an open chunk → that chunk. */
  private open = new Map<string, string>()
  /** Recipes on either sent list → the last chunk they were sent in. */
  private sent = new Map<string, string>()
  private rows = 0
  /** Why the job is stopped (a record missing, unreadable or damaged): nothing is sent or written. */
  stopped: string | null = null
  /** Every write, one at a time (a chunk's state is checked when it's written). */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    readonly path: string,
    private readonly roots: () => readonly string[]
  ) {}

  /**
   * Load the log and the sent lists. `hadChunks`: the job sent a chunk before
   * (its settings are fixed). The log or a list missing then, or any of them
   * unreadable or damaged: the job is stopped.
   */
  async load(lists: SentList[] = [], hadChunks = false): Promise<void> {
    const r = await readStrict<LogEvent>(this.path)
    this.chunks.clear()
    this.outcome.clear()
    this.sent.clear()
    this.stopped = null
    for (const e of r.rows) this.apply(e)
    for (const list of lists) for (const row of list.read.rows) this.noteSent(row.chunk, row.ids)
    this.rows = r.rows.length
    const any = hadChunks || this.chunks.size > 0 || this.sent.size > 0
    if (r.state === 'unreadable' || r.state === 'damaged' || (any && r.state === 'missing'))
      this.stopped = stoppedBecause('its log (log.ndjson in the app’s data folder)')
    for (const list of lists)
      if (this.stopped) break
      else if (list.read.state === 'refused') this.stopped = list.read.why
      else if (list.read.state !== 'ok' && (any || list.read.state !== 'missing'))
        this.stopped = stoppedBecause(list.what)
    if (this.stopped) {
      this.chunks.clear()
      this.outcome.clear()
      this.open.clear()
      return
    }
    this.reopen()
    // Superseded chunk rows add up: written again compactly (atomic) when
    // there are many more rows than facts.
    const facts = this.chunks.size + this.outcome.size
    if (this.rows > facts * 2 + 1000) await this.serial(() => this.compact())
  }

  private noteSent(chunk: string, ids: unknown): void {
    if (typeof chunk !== 'string' || !Array.isArray(ids)) return
    for (const id of ids) if (typeof id === 'string') this.sent.set(idKey(id), chunk)
  }

  /** A chunk's recipes are on both sent lists now (written by the store). */
  markSent(chunk: string, ids: string[]): void {
    this.noteSent(chunk, ids)
  }

  /** Is a recipe on a sent list? */
  wasSent(id: string): boolean {
    return this.sent.has(idKey(id))
  }

  private apply(e: LogEvent): void {
    if (!e || typeof e !== 'object') return
    if (e.t === 'chunk' && e.c && typeof e.c.id === 'string') this.chunks.set(e.c.id, e.c)
    else if ((e.t === 'img' || e.t === 'fail') && typeof e.id === 'string')
      this.outcome.set(idKey(e.id), e)
  }

  private reopen(): void {
    this.open.clear()
    for (const c of this.chunks.values())
      if (OPEN_STATES.has(c.state)) for (const id of c.ids) this.open.set(idKey(id), c.id)
  }

  private async compact(): Promise<void> {
    const out: LogEvent[] = [...this.chunks.values()].map((c) => ({ t: 'chunk', c }))
    out.push(...this.outcome.values())
    await writeNdjson(this.path, out, this.roots())
    this.rows = out.length
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn)
    this.chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async write(events: LogEvent[]): Promise<void> {
    if (this.stopped) throw new Error(this.stopped)
    await appendNdjson(this.path, events, this.roots(), true)
    for (const e of events) this.apply(e)
    this.rows += events.length
    if (events.some((e) => e.t === 'chunk')) this.reopen()
  }

  /** Write events (synced to disk before this resolves), then apply them. */
  append(events: LogEvent[]): Promise<void> {
    return this.serial(() => this.write(events))
  }

  /**
   * The one writer of a chunk's state (synced), one write at a time: checked
   * against the state on record when it's written. Never backwards, and an
   * ended chunk stays as it ended (a late answer can't reopen it): false,
   * nothing written.
   */
  put(c: ChunkRecord): Promise<boolean> {
    return this.serial(async () => {
      const cur = this.chunks.get(c.id)
      if (
        cur &&
        (RANK[c.state] < RANK[cur.state] || (RANK[cur.state] === 4 && c.state !== cur.state))
      )
        return false
      await this.write([{ t: 'chunk', c }])
      return true
    })
  }

  chunk(id: string): ChunkRecord | undefined {
    return this.chunks.get(id)
  }

  allChunks(): ChunkRecord[] {
    return [...this.chunks.values()].sort((a, b) => a.seq - b.seq)
  }

  openChunks(): ChunkRecord[] {
    return this.allChunks().filter((c) => OPEN_STATES.has(c.state))
  }

  nextSeq(): number {
    let n = 0
    for (const c of this.chunks.values()) n = Math.max(n, c.seq)
    return n + 1
  }

  outcomeOf(id: string): ImgEvent | FailEvent | undefined {
    return this.outcome.get(idKey(id))
  }

  /** Every recipe that has an outcome (for "not in the latest CSV"). */
  outcomes(): IterableIterator<ImgEvent | FailEvent> {
    return this.outcome.values()
  }

  /** The chunk a recipe is in, while that chunk is open. */
  openChunkOf(id: string): string | undefined {
    return this.open.get(idKey(id))
  }

  /**
   * A recipe's status. Only an outcome of the chunk it was last sent in
   * counts; anything else on a sent list is unknown (it may be paid). Failed
   * (Retry failed) only when OpenAI's error file reported it.
   */
  statusOf(id: string): RowStatus {
    if (this.stopped) return 'unknown'
    const k = idKey(id)
    const open = this.open.get(k)
    if (open) {
      const c = this.chunks.get(open)
      return c && (c.state === 'preparing' || c.state === 'uploaded') ? 'sending' : 'sent'
    }
    const last = this.sent.get(k)
    const o = this.outcome.get(k)
    if (!o) return last ? 'unknown' : 'unsent'
    if (o.chunk !== last) return 'unknown'
    if (o.t === 'img') return 'done'
    return o.retry ? 'failed' : 'unknown'
  }
}
