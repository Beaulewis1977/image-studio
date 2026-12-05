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

/** The first line of every record file, written when the job is made. */
export type RecordKind = 'log' | 'sent'
export const headerOf = (kind: RecordKind): { t: 'header'; file: string; v: 1 } => ({
  t: 'header',
  file: `image-studio-batch-${kind}`,
  v: 1
})

/** Why a job is stopped: one of its records is missing, unreadable or damaged. */
export const stoppedBecause = (what: string): string =>
  `This job is stopped: ${what} is missing, can’t be read or has a damaged line, so the app can’t tell which recipes were sent. Nothing is sent or imported for it, and no recipe counts as not sent. Put the file back as it was (or close the program that has it open), then restart the app.`

/**
 * How a record file read. `rows`: every valid row, even when the file is
 * damaged (the job is stopped then, but its holds still come from them).
 */
export interface StrictRead<T> {
  state: 'ok' | 'missing' | 'unreadable' | 'damaged'
  rows: T[]
}

// Exact types only: a value of another type (a string time, a number flag,
// an unknown status) makes the record damaged.
type Row = Record<string, unknown>
const isObj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const text = (v: unknown): v is string => typeof v === 'string'
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const int = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0
const seqOk = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every(str)
const opt = (v: unknown, ok: (x: unknown) => boolean): boolean => v === undefined || ok(v)
const orNull = (v: unknown, ok: (x: unknown) => boolean): boolean => v === null || ok(v)
const KINDS: readonly unknown[] = ['next', 'retry', 'redo', 'again']

function validRemote(r: unknown): boolean {
  if (!isObj(r)) return false
  return (
    text(r.status) &&
    int(r.total) &&
    int(r.completed) &&
    int(r.failed) &&
    opt(r.outputFileId, (v) => orNull(v, str)) &&
    opt(r.errorFileId, (v) => orNull(v, str)) &&
    opt(r.resultsExpireAt, (v) => orNull(v, num)) &&
    opt(r.usage, (v) => orNull(v, (u) => isObj(u) && num(u.input) && num(u.output))) &&
    opt(r.usageUsd, (v) => orNull(v, num)) &&
    opt(r.errors, (v) => orNull(v, text))
  )
}

function validChunk(c: unknown): boolean {
  if (!isObj(c)) return false
  return (
    str(c.id) &&
    str(c.jobId) &&
    seqOk(c.seq) &&
    KINDS.includes(c.kind) &&
    strs(c.ids) &&
    Array.isArray(c.hashes) &&
    c.hashes.every(text) &&
    c.hashes.length === c.ids.length &&
    num(c.estimate) &&
    num(c.bound) &&
    typeof c.state === 'string' &&
    Object.hasOwn(RANK, c.state) &&
    num(c.createdAt) &&
    opt(c.inputFileId, str) &&
    opt(c.batchId, str) &&
    opt(c.submittedAt, num) &&
    opt(c.remote, validRemote) &&
    opt(c.endedAt, num) &&
    opt(c.cost, num) &&
    opt(c.error, text) &&
    opt(c.resolvedAt, num)
  )
}

/** A journal row with every field it needs, each of exactly the right type. */
export function validEvent(e: unknown): e is LogEvent {
  if (!isObj(e)) return false
  if (e.t === 'chunk') return validChunk(e.c)
  if (e.t === 'img')
    return (
      str(e.id) &&
      str(e.chunk) &&
      text(e.batchId) &&
      text(e.hash) &&
      str(e.master) &&
      opt(e.clash, (v) => v === true) &&
      int(e.width) &&
      int(e.height) &&
      int(e.bytes) &&
      str(e.sha256) &&
      num(e.cost) &&
      opt(e.webp, str) &&
      opt(e.webpLarge, str) &&
      opt(e.webpError, text) &&
      num(e.at)
    )
  if (e.t === 'fail')
    return (
      str(e.id) &&
      str(e.chunk) &&
      opt(e.batchId, text) &&
      str(e.code) &&
      text(e.message) &&
      opt(e.cost, num) &&
      opt(e.retry, (v) => v === true) &&
      num(e.at)
    )
  return false
}

/** A sent-list row with every field it needs, each of exactly the right type (`job` in the app's list). */
export function validSent(r: unknown, needJob: boolean): r is SentRow {
  if (!isObj(r)) return false
  return (
    str(r.chunk) &&
    seqOk(r.seq) &&
    strs(r.ids) &&
    num(r.at) &&
    (needJob ? str(r.job) : r.job === undefined)
  )
}

/**
 * Read a record file strictly: it starts with its header line; an empty
 * file, no header, a line that isn't JSON or a row with missing or wrong
 * fields makes it damaged (never skipped silently, never a throw).
 */
export async function readStrict<T>(
  path: string,
  kind: RecordKind,
  valid: (row: unknown) => row is T
): Promise<StrictRead<T>> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException)?.code === 'ENOENT'
    return { state: missing ? 'missing' : 'unreadable', rows: [] }
  }
  const rows: T[] = []
  let damaged = false
  let first = true
  const want = headerOf(kind)
  for (const line of text.split('\n')) {
    const l = line.trim()
    if (!l) continue
    let row: unknown
    try {
      row = JSON.parse(l)
    } catch {
      damaged = true
      continue
    }
    if (first) {
      first = false
      const h = row as Record<string, unknown> | null
      const exact =
        isObj(h) &&
        Object.keys(h).length === 3 &&
        h.t === 'header' &&
        h.file === want.file &&
        h.v === want.v
      if (!exact) damaged = true
      else continue
    }
    if (valid(row)) rows.push(row)
    else damaged = true
  }
  if (first) damaged = true
  return { state: damaged ? 'damaged' : 'ok', rows }
}

/** One row of a sent list: a chunk's recipes, before its upload (`job`: the app's list only). */
export interface SentRow {
  job?: string
  chunk: string
  /** The chunk's journal sequence number (what orders chunks; never the time). */
  seq: number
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
  /** Recipes on either sent list. */
  private listed = new Set<string>()
  /** Each recipe's latest chunk, across both sent lists and the journal (by journal sequence number). */
  private latest = new Map<string, { chunk: string; seq: number }>()
  /** The highest chunk sequence number on either sent list. */
  private listedSeq = 0
  private rows = 0
  /** Why the job is stopped (a record missing, unreadable or damaged): nothing is sent or written. */
  stopped: string | null = null
  /** The journal itself is missing or damaged (nothing can be written to it). */
  private logBad = false
  /** Every write, one at a time (a chunk's state is checked when it's written). */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    readonly path: string,
    private readonly roots: () => readonly string[]
  ) {}

  /**
   * Load the journal and the sent lists (merged as a union). Any of them
   * missing, unreadable or damaged: the job is stopped. Its chunks are still
   * known from the journal's valid rows (their holds come from them).
   */
  async load(lists: SentList[] = []): Promise<void> {
    const r = await readStrict(this.path, 'log', validEvent)
    this.chunks.clear()
    this.outcome.clear()
    this.listed.clear()
    this.latest.clear()
    this.listedSeq = 0
    this.stopped = null
    this.logBad = r.state !== 'ok'
    for (const e of r.rows) this.apply(e)
    for (const list of lists)
      for (const row of list.read.rows) this.noteSent(row.chunk, row.ids, row.seq)
    this.rows = r.rows.length
    if (this.logBad) this.stopped = stoppedBecause('its log (log.ndjson in the app’s data folder)')
    for (const list of lists)
      if (this.stopped) break
      else if (list.read.state === 'refused') this.stopped = list.read.why
      else if (list.read.state !== 'ok') this.stopped = stoppedBecause(list.what)
    this.reopen()
    if (this.stopped) return
    // Superseded chunk rows add up: written again compactly (atomic) when
    // there are many more rows than facts.
    const facts = this.chunks.size + this.outcome.size
    if (this.rows > facts * 2 + 1000) await this.serial(() => this.compact())
  }

  /** On a sent list: listed, and its latest chunk if this one is later (a union, never an overwrite). */
  private noteSent(chunk: string, ids: string[], seq: number): void {
    this.listedSeq = Math.max(this.listedSeq, seq)
    for (const id of ids) {
      this.listed.add(idKey(id))
      this.noteLatest(id, chunk, seq)
    }
  }

  /** The later chunk by its journal sequence number only (never by time). */
  private noteLatest(id: string, chunk: string, seq: number): void {
    const k = idKey(id)
    const cur = this.latest.get(k)
    if (!cur || seq >= cur.seq) this.latest.set(k, { chunk, seq })
  }

  /** A chunk's recipes are on both sent lists now (written by the store). */
  markSent(chunk: string, ids: string[], seq: number): void {
    this.noteSent(chunk, ids, seq)
  }

  /** Is a recipe on a sent list? */
  wasSent(id: string): boolean {
    return this.listed.has(idKey(id))
  }

  /** OpenAI ended its batch without running it (completed counted only the outputs saved): nothing was charged. */
  neverRan(id: string): boolean {
    const o = this.outcomeOf(id)
    return (
      o?.t === 'fail' && o.code === 'never_ran' && o.chunk === this.latest.get(idKey(id))?.chunk
    )
  }

  /** Its latest chunk never became a batch at OpenAI (nothing was charged for it). */
  neverCreated(id: string): boolean {
    const last = this.latest.get(idKey(id))
    return !!last && this.chunks.get(last.chunk)?.state === 'not-sent' && !this.outcomeOf(id)
  }

  private apply(e: LogEvent): void {
    if (e.t === 'chunk') {
      this.chunks.set(e.c.id, e.c)
      for (const id of e.c.ids) this.noteLatest(id, e.c.id, e.c.seq)
    } else this.outcome.set(idKey(e.id), e)
  }

  private reopen(): void {
    this.open.clear()
    for (const c of this.chunks.values())
      if (OPEN_STATES.has(c.state)) for (const id of c.ids) this.open.set(idKey(id), c.id)
  }

  private async compact(): Promise<void> {
    const out: unknown[] = [headerOf('log')]
    for (const c of this.chunks.values()) out.push({ t: 'chunk', c })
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

  /** `evenStopped`: allowed in a stopped job whose journal itself is fine (Resolve…). */
  private async write(events: LogEvent[], evenStopped = false): Promise<void> {
    if (this.stopped && (!evenStopped || this.logBad)) throw new Error(this.stopped)
    // Never makes a missing journal: if it went while the app was open, this stops.
    await appendNdjson(this.path, events, this.roots(), true, true)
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
  put(c: ChunkRecord, evenStopped = false): Promise<boolean> {
    return this.serial(async () => {
      const cur = this.chunks.get(c.id)
      if (
        cur &&
        (RANK[c.state] < RANK[cur.state] || (RANK[cur.state] === 4 && c.state !== cur.state))
      )
        return false
      await this.write([{ t: 'chunk', c }], evenStopped)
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

  /** The next chunk's sequence number: past every chunk in the journal and on the sent lists. */
  nextSeq(): number {
    let n = this.listedSeq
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
   * A recipe's status. Only an outcome of its latest chunk (across both sent
   * lists and the journal) counts; anything else on a sent list is unknown.
   * Failed (Retry failed) only when OpenAI's error file reported it.
   */
  statusOf(id: string): RowStatus {
    if (this.stopped) return 'unknown'
    const k = idKey(id)
    const open = this.open.get(k)
    if (open) {
      const c = this.chunks.get(open)
      return c && (c.state === 'preparing' || c.state === 'uploaded') ? 'sending' : 'sent'
    }
    const o = this.outcome.get(k)
    if (!o) return this.listed.has(k) ? 'unknown' : 'unsent'
    if (o.chunk !== this.latest.get(k)?.chunk) return 'unknown'
    if (o.t === 'img') return 'done'
    return o.retry ? 'failed' : 'unknown'
  }
}
