// A batch job's own log (Phase 15): append-only NDJSON in the app's data
// folder, one row per chunk step (the latest row per chunk wins) and one per
// image saved or failed. Never jobs.ndjson: its startup closes jobs that have
// no chat. A recipe in a chunk that's open (being sent, at OpenAI, or being
// saved) is never picked for another chunk; one that's done or failed only
// by Redo selected or Retry failed.

import { appendNdjson, readNdjson, writeNdjson } from '../core/ndjson'
import { idKey, type RowStatus } from '../../shared/batch'

/**
 * A chunk's steps: written (synced) before anything goes to OpenAI, then
 * after each step. `preparing`: recorded, nothing uploaded yet. `uploaded`:
 * the input file is at OpenAI, the batch may or may not have been created.
 * `submitted`: the batch exists (its id is known). `downloaded`: OpenAI
 * finished it and the results are being saved. `done`: every result saved
 * and the cost settled. `not-sent`: no batch was ever created (nothing ran,
 * nothing charged).
 */
export type ChunkState = 'preparing' | 'uploaded' | 'submitted' | 'downloaded' | 'done' | 'not-sent'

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
  errors?: string | null
}

export interface ChunkRecord {
  id: string
  jobId: string
  /** 1, 2, 3… in the job. */
  seq: number
  kind: 'next' | 'retry' | 'redo'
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
  at: number
}

export type LogEvent = { t: 'chunk'; c: ChunkRecord } | ImgEvent | FailEvent

export class JobLog {
  private chunks = new Map<string, ChunkRecord>()
  private outcome = new Map<string, ImgEvent | FailEvent>()
  /** Recipes in an open chunk → that chunk. */
  private open = new Map<string, string>()
  private rows = 0

  constructor(
    readonly path: string,
    private readonly roots: () => readonly string[]
  ) {}

  async load(): Promise<void> {
    const { rows } = await readNdjson<LogEvent>(this.path)
    this.chunks.clear()
    this.outcome.clear()
    for (const e of rows) this.apply(e)
    this.rows = rows.length
    this.reopen()
    // Superseded chunk rows add up: written again compactly (atomic) when
    // there are many more rows than facts.
    const facts = this.chunks.size + this.outcome.size
    if (this.rows > facts * 2 + 1000) await this.compact()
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

  /** Write events (synced to disk before this resolves), then apply them. */
  async append(events: LogEvent[]): Promise<void> {
    await appendNdjson(this.path, events, this.roots(), true)
    for (const e of events) this.apply(e)
    this.rows += events.length
    if (events.some((e) => e.t === 'chunk')) this.reopen()
  }

  /** Record a chunk's new state (synced). */
  async put(c: ChunkRecord): Promise<void> {
    await this.append([{ t: 'chunk', c }])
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

  statusOf(id: string): RowStatus {
    const open = this.open.get(idKey(id))
    if (open) {
      const c = this.chunks.get(open)
      return c && (c.state === 'preparing' || c.state === 'uploaded') ? 'sending' : 'sent'
    }
    const o = this.outcome.get(idKey(id))
    if (!o) return 'unsent'
    return o.t === 'img' ? 'done' : 'failed'
  }
}
