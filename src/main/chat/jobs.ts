// The background jobs journal (db/jobs.ndjson): every request that may cost
// money is written down, synced to disk, BEFORE it's sent ("submitting"), and
// the provider's id for it as soon as that arrives ("running"). After a
// restart:
//   - a job with a provider id carries on: the app checks it and downloads the
//     result (a paid job is never lost);
//   - a job that never got an id is "unknown": it may or may not have reached
//     the provider, so it's never sent again by itself (you decide: Retry asks
//     first, and says it may charge again).
// Rows: {"t":"job","j":{…}} (the latest row for an id wins). Finished jobs
// are dropped when the file is rewritten (after a week).

import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { log } from '../core/logger'
import { appendNdjson, readNdjson, writeNdjson } from '../core/ndjson'
import type { Cost } from '@shared/providers/types'
import type { Lineage } from '@shared/edits'
import type { JobHandle } from '../providers/types'

export type JobState = 'submitting' | 'running' | 'done' | 'failed' | 'cancelled' | 'unknown'

/**
 * A chat round's hold in parts (USD), so a round that's stopped can let go of
 * what it can't have cost: `fixed` (its input, billed once it's accepted),
 * `tokens` output tokens at `perToken` each (reasoning ones too), and `image`
 * (the provider's own image tool, one image: billed only if it started).
 */
export interface HoldParts {
  fixed: number
  perToken: number
  tokens: number
  image: number
}

/**
 * How far a chat round got when it ended early (stopped, or the app quit):
 * when it stopped at the provider (closing the connection, or a cancel it
 * acknowledged), the bytes of text that came, and whether an image started
 * (true when it can't be told).
 */
export interface RoundProgress {
  endedAt: number
  outBytes: number
  image: boolean
}

export interface JobRecord {
  id: string
  sessionId: string
  /** The assistant message it belongs to. */
  messageId: string
  /** The reply item (a tool call or image), when it's one part of a reply. */
  key?: string
  /**
   * tool: a call to a tool that isn't a provider request (e.g. an add-on's).
   * It's written down before it runs like any other, so after a restart it's
   * never run again (it has no provider id to check, so it's closed).
   */
  op: 'chat' | 'image' | 'video' | 'tool'
  /** The provider it went to (a tool that isn't a provider's: where it's from, e.g. "app"). */
  provider: string
  model: string
  state: JobState
  handle?: JobHandle
  /** Paid, but some results couldn't be saved: kept open so they're fetched again (never made again). */
  unsaved?: boolean
  /**
   * It completed: what it cost, and whether it was its reply's last request.
   * Written (synced) before the cost is counted and the reply saved, so the
   * next start can finish both from here, even with no provider id to ask.
   */
  settle?: { cost: Cost; final: boolean; at?: number }
  /** What was held against the daily cap for it (USD): kept while it may still be running, until it's settled or over. */
  hold?: number
  /** A chat request: how images were to be made (the provider's own tool, the app's tools, none), so a resumed one is handled the same way. */
  chatMode?: 'native' | 'tools' | 'none'
  /** An image request: the prompt it sent and how its results came from earlier images (kept for results fetched after a restart). */
  prompt?: string
  lineage?: Lineage
  /**
   * A chat request with the provider's own image tool: the image a reported
   * "edit" most likely changed and the file that went for it, as they were
   * when it started (results fetched after a restart use these, never a
   * guess made again from a chat that has moved on).
   */
  editParent?: { assetId: string; sentId: string }
  /**
   * Closed after a restart without knowing whether it was charged (it was
   * under way, with no provider id to ask): what was held for it keeps
   * counting against the daily cap of the day it was sent.
   */
  maybeCharged?: boolean
  /** A chat round: its hold in parts (see HoldParts). */
  holdParts?: HoldParts
  /** A chat round that ended early: how far it got (see RoundProgress). */
  progress?: RoundProgress
  /**
   * A chat round that ended early may have started an image (seen in its
   * stream, or it couldn't be seen): what its provider reports later counts as
   * its cost only with the image in it.
   */
  imageStarted?: boolean
  /**
   * You pressed Stop on it (when): written (synced) before it's stopped, so it's
   * never picked up again after a restart. If its cancel wasn't confirmed, the
   * next start cancels it again while its provider says it's still running.
   */
  stopRequested?: number
  /**
   * You stopped it and no cancel has been confirmed yet (it may still be
   * running there): every start cancels it again and reads it back until its
   * provider says it has ended. Kept in the journal until then (never dropped
   * as old).
   */
  cancelPending?: boolean
  /**
   * You stopped it and its provider had finished images in it that aren't
   * saved yet: written in the same row that closes it (so a quit right after
   * can't lose them), then cleared once they're saved. Every start reads it
   * back and saves them.
   */
  imagesOwed?: boolean
  /**
   * You marked it resolved in Billing (when): it's no longer checked at
   * OpenAI, and its record is kept (never dropped as old).
   */
  resolvedAt?: number
  /**
   * A video that finishes in the background (Phase 9b): its call returned to
   * the chat model once the provider had its id, and the clip runner
   * (clips.ts) finishes it, and picks it up after a restart even when its
   * reply has moved on or you stopped waiting (it's never sent again).
   */
  detached?: boolean
  /** You stopped waiting for this clip (when): a clip its provider still finishes is saved. */
  clipStopped?: number
  /**
   * The provider still keeps this request (Gemini: the stored interaction):
   * deleted there once its result is saved or it has ended, tried again at
   * every start until that works. Kept in the journal until then.
   */
  forgetPending?: boolean
  /** A video's length, resolution and aspect ratio (Phase 9b): kept with its clip in the gallery. */
  videoOptions?: { duration?: number; resolution?: string; aspectRatio?: string }
  createdAt: number
  updatedAt: number
}

const KEEP_FINISHED_MS = 7 * 86_400_000
/** A month and a day: a maybe-charged video's hold lasts until its calendar month ends. */
const KEEP_MAYBE_VIDEO_MS = 32 * 86_400_000

/**
 * A finished job that's still owed something: a stopped one whose cancel
 * isn't confirmed, or whose finished images weren't saved yet. Looked at
 * again at every start, and never dropped from the journal as old.
 */
export function stillOwed(j: JobRecord): boolean {
  if (j.resolvedAt) return false
  return !!j.cancelPending || !!j.imagesOwed
}

/**
 * A stopped job closed by the stop path (cancelled) with finished images that
 * weren't saved, as builds f70e369–4b16be9 wrote it: `unsaved` with
 * `stopRequested`, before `imagesOwed` existed. (A settled job kept open, or a
 * fetch that failed for good, is another `unsaved`: not this.)
 */
function owesImagesTheOldWay(j: JobRecord): boolean {
  return (
    j.state === 'cancelled' && !!j.stopRequested && !!j.unsaved && !j.imagesOwed && !j.resolvedAt
  )
}

/** After this long a job still being checked can be marked resolved in Billing. */
export const RESOLVE_AFTER_MS = 7 * 86_400_000
const CURSOR_SAVE_MS = 2_000

export class JobJournal {
  private jobs = new Map<string, JobRecord>()
  private writing: Promise<void> = Promise.resolve()
  private cursorTimer: NodeJS.Timeout | undefined
  private dirtyCursors = new Set<string>()
  private closeListeners = new Set<(id: string) => void>()
  /** Jobs whose provider id is on disk (its write finished), not just in memory. */
  private idOnDisk = new Set<string>()
  private idWaiters = new Map<string, Set<(onDisk: boolean) => void>>()
  private stopWrites = new Map<string, Promise<boolean>>()
  /** Jobs whose stop mark is on disk (its write finished), not just in memory. */
  private stopOnDisk = new Set<string>()

  constructor(
    readonly path: string,
    private readonly roots: () => readonly string[],
    private readonly now: () => number = Date.now
  ) {}

  static pathIn(dataDir: string): string {
    return join(dataDir, 'db', 'jobs.ndjson')
  }

  /** Read the journal. Jobs that were submitting when the app stopped become "unknown". */
  async load(): Promise<void> {
    const { rows } = await readNdjson<{ t: string; j: JobRecord }>(this.path)
    for (const r of rows)
      if (r?.t === 'job' && r.j && typeof r.j.id === 'string') this.jobs.set(r.j.id, r.j)
    const changed: JobRecord[] = []
    for (const j of this.jobs.values())
      if (j.state === 'submitting') {
        const u = { ...j, state: 'unknown' as const, updatedAt: this.now() }
        this.jobs.set(j.id, u)
        changed.push(u)
      } else if (owesImagesTheOldWay(j)) {
        // Written by an earlier build: owed images were `unsaved` on a stopped,
        // closed job. Now `imagesOwed` (kept, and saved at this start).
        const u: JobRecord = { ...j, imagesOwed: true }
        this.jobs.set(j.id, u)
        changed.push(u)
      }
    // Rewrite compactly without old finished jobs.
    // (A stopped job whose cancel isn't confirmed stays, however old.)
    const keep = [...this.jobs.values()].filter(
      (j) =>
        !['done', 'failed', 'cancelled'].includes(j.state) ||
        stillOwed(j) ||
        !!j.resolvedAt ||
        !!j.forgetPending ||
        this.now() - j.updatedAt < KEEP_FINISHED_MS ||
        // A video that may have been charged holds against its month's budgets until it's over.
        (j.op === 'video' && !!j.maybeCharged && this.now() - j.createdAt < KEEP_MAYBE_VIDEO_MS)
    )
    this.jobs = new Map(keep.map((j) => [j.id, j]))
    for (const j of this.jobs.values()) {
      if (j.handle) this.idOnDisk.add(j.id)
      if (j.stopRequested) this.stopOnDisk.add(j.id)
    }
    if (changed.length || keep.length !== rows.length)
      await this.serial(() =>
        writeNdjson(
          this.path,
          keep.map((j) => ({ t: 'job', j })),
          this.roots()
        )
      )
  }

  private serial(fn: () => Promise<unknown>): Promise<void> {
    const next = this.writing.then(fn, fn).then(() => undefined)
    this.writing = next.catch((err: unknown) => log.warn(`Jobs journal: ${(err as Error).message}`))
    return next
  }

  private write(j: JobRecord, sync: boolean): Promise<void> {
    return this.serial(() => appendNdjson(this.path, [{ t: 'job', j }], this.roots(), sync))
  }

  /** A job was settled or ended: whatever was held for it can go. */
  onClose(fn: (id: string) => void): () => void {
    this.closeListeners.add(fn)
    return () => this.closeListeners.delete(fn)
  }

  private closed(id: string): void {
    for (const l of this.closeListeners) l(id)
  }

  get(id: string): JobRecord | undefined {
    return this.jobs.get(id)
  }

  /** Jobs still to finish (running, or unknown: waiting for your decision). */
  open(): JobRecord[] {
    return [...this.jobs.values()].filter((j) => j.state === 'running' || j.state === 'unknown')
  }

  /** Jobs under way in any state, one being submitted right now included. */
  active(): JobRecord[] {
    return [...this.jobs.values()].filter(
      (j) => j.state === 'submitting' || j.state === 'running' || j.state === 'unknown'
    )
  }

  /**
   * Why no new paid request may start now (a backup is being made or
   * imported), or null. Every paid request is written down here first, so
   * none can start while it's set.
   */
  frozen: string | null = null

  /** Every job in the journal (finished ones are kept for a week). */
  all(): JobRecord[] {
    return [...this.jobs.values()]
  }

  forMessage(messageId: string): JobRecord[] {
    return [...this.jobs.values()].filter((j) => j.messageId === messageId)
  }

  /** Write the job down (synced) before its request is sent. Rejects if it can't be saved: then nothing is sent. */
  async begin(j: Omit<JobRecord, 'id' | 'state' | 'createdAt' | 'updatedAt'>): Promise<JobRecord> {
    if (this.frozen) throw new Error(this.frozen)
    const t = this.now()
    const rec: JobRecord = {
      ...j,
      id: randomUUID(),
      state: 'submitting',
      createdAt: t,
      updatedAt: t
    }
    this.jobs.set(rec.id, rec)
    await this.write(rec, true)
    return rec
  }

  /** The provider's id for it (synced before anything else happens). */
  async attach(id: string, handle: JobHandle): Promise<void> {
    const j = this.jobs.get(id)
    if (!j) return
    const u: JobRecord = {
      ...j,
      state: 'running',
      handle,
      // The provider keeps it (Gemini video): deleted there once it's saved or over.
      ...(handle.data?.kept === true ? { forgetPending: true } : {}),
      updatedAt: this.now()
    }
    this.jobs.set(id, u)
    try {
      await this.write(u, true)
    } catch (err) {
      // In memory only: whoever waits for it is told now (and can write it again).
      this.wakeIdWaiters(id, false)
      throw err
    }
    // Only now is the id on disk (a failed write leaves it in memory only).
    this.idOnDisk.add(id)
    this.wakeIdWaiters(id, true)
  }

  /** Its provider id is on disk (written, not just received). */
  handleOnDisk(id: string): boolean {
    return this.idOnDisk.has(id)
  }

  /**
   * Its provider id arrived but writing it failed: written again (synced).
   * True once it's on disk.
   */
  async persistHandle(id: string): Promise<boolean> {
    if (this.idOnDisk.has(id)) return true
    const j = this.jobs.get(id)
    if (!j?.handle) return false
    try {
      await this.write(j, true)
    } catch {
      return false
    }
    if (this.jobs.get(id)?.handle?.id !== j.handle.id) return false
    this.idOnDisk.add(id)
    this.wakeIdWaiters(id, true)
    return true
  }

  /** Its stop mark is on disk (written, not just set in memory). */
  stopMarkOnDisk(id: string): boolean {
    return this.stopOnDisk.has(id)
  }

  /**
   * Wait until its provider id is on disk: true then; false when it ends
   * without one, or after `ms`.
   */
  whenHandleOnDisk(id: string, ms: number): Promise<boolean> {
    if (this.idOnDisk.has(id)) return Promise.resolve(true)
    const j = this.jobs.get(id)
    if (!j || (j.state !== 'submitting' && j.state !== 'running')) return Promise.resolve(false)
    return new Promise((resolve) => {
      const set = this.idWaiters.get(id) ?? new Set()
      this.idWaiters.set(id, set)
      const done = (v: boolean): void => {
        clearTimeout(timer)
        set.delete(done)
        resolve(v)
      }
      const timer = setTimeout(() => done(false), ms)
      set.add(done)
    })
  }

  private wakeIdWaiters(id: string, onDisk: boolean): void {
    const set = this.idWaiters.get(id)
    if (!set) return
    this.idWaiters.delete(id)
    for (const f of [...set]) f(onDisk)
  }

  /**
   * You pressed Stop on it: written down (synced) first, so it's never picked
   * up again after a restart. True once it's on disk; false if the write
   * failed (then it isn't kept in memory either, and can be written again).
   */
  markStop(id: string): Promise<boolean> {
    const j = this.jobs.get(id)
    if (!j) return Promise.resolve(false)
    const pending = this.stopWrites.get(id)
    if (pending) return pending
    if (this.stopOnDisk.has(id)) return Promise.resolve(true)
    const at = j.stopRequested ?? this.now()
    // In memory first, so every row written after this one keeps it.
    const u: JobRecord = { ...j, stopRequested: at, updatedAt: at }
    this.jobs.set(id, u)
    const p = this.write(u, true).then(
      () => {
        this.stopOnDisk.add(id)
        return true
      },
      (err: unknown) => {
        log.warn(`Couldn’t write down a stop: ${(err as Error).message}`)
        const now = this.jobs.get(id)
        if (now?.stopRequested === at) {
          const { stopRequested: _gone, ...rest } = now
          this.jobs.set(id, rest)
        }
        return false
      }
    )
    this.stopWrites.set(id, p)
    void p.finally(() => this.stopWrites.delete(id))
    return p
  }

  /**
   * A clip's flags (Phase 9b), synced: it finishes in the background, you
   * stopped waiting for it, or what its provider keeps is still to be deleted.
   */
  async setClip(
    id: string,
    f: { detached?: boolean; clipStopped?: number; forgetPending?: boolean }
  ): Promise<void> {
    const j = this.jobs.get(id)
    if (!j) return
    const next: JobRecord = { ...j }
    if (f.detached) next.detached = true
    if (f.clipStopped) next.clipStopped ??= f.clipStopped
    if (f.forgetPending === true) next.forgetPending = true
    else if (f.forgetPending === false) delete next.forgetPending
    const u: JobRecord = { ...next, updatedAt: this.now() }
    this.jobs.set(id, u)
    await this.write(u, true)
  }

  /** It completed: its settlement, synced before anything else is done with it. */
  async settling(
    id: string,
    cost: Cost,
    final: boolean,
    unsaved = false,
    at = this.now()
  ): Promise<void> {
    const j = this.jobs.get(id)
    if (!j) return
    const u: JobRecord = {
      ...j,
      settle: { cost, final, at },
      ...(unsaved ? { unsaved: true } : {}),
      updatedAt: this.now()
    }
    this.jobs.set(id, u)
    await this.write(u, true)
    // Its cost is known (and counted next): the hold for it goes.
    this.closed(id)
  }

  /** Some of its results couldn't be saved: it stays open, to be fetched again (synced). */
  async markUnsaved(id: string): Promise<void> {
    const j = this.jobs.get(id)
    if (!j) return
    const u: JobRecord = { ...j, unsaved: true, updatedAt: this.now() }
    this.jobs.set(id, u)
    await this.write(u, true)
  }

  /** A newer resume position (saved every few seconds, not on each event). */
  cursor(id: string, cursor: string): void {
    const j = this.jobs.get(id)
    if (!j?.handle) return
    this.jobs.set(id, { ...j, handle: { ...j.handle, cursor }, updatedAt: this.now() })
    this.dirtyCursors.add(id)
    if (!this.cursorTimer)
      this.cursorTimer = setTimeout(() => {
        this.cursorTimer = undefined
        const ids = [...this.dirtyCursors]
        this.dirtyCursors.clear()
        for (const i of ids) {
          const r = this.jobs.get(i)
          if (r && r.state === 'running') void this.write(r, false).catch(() => undefined)
        }
      }, CURSOR_SAVE_MS)
  }

  /** Whether a stopped job's cancel is still to be confirmed (synced). */
  setCancelPending(id: string, pending: boolean): Promise<void> {
    return this.setFlags(id, { cancelPending: pending })
  }

  /**
   * Whether a stopped job's finished images are still to be saved (synced).
   * Unlike markUnsaved, it doesn't keep the job open: it stays stopped.
   */
  setImagesOwed(id: string, owed: boolean): Promise<void> {
    return this.setFlags(id, { imagesOwed: owed })
  }

  /**
   * You marked it resolved (Billing): no more read-backs or cancels for it,
   * and nothing more to fetch; the record stays (synced).
   */
  async resolve(id: string): Promise<void> {
    const j = this.jobs.get(id)
    if (!j) return
    const { cancelPending: _c, imagesOwed: _o, ...rest } = j
    const at = this.now()
    const u: JobRecord = { ...rest, resolvedAt: at, updatedAt: at }
    this.jobs.set(id, u)
    await this.write(u, true)
  }

  private async setFlags(
    id: string,
    f: { cancelPending?: boolean; imagesOwed?: boolean }
  ): Promise<void> {
    const j = this.jobs.get(id)
    if (!j) return
    const next: JobRecord = { ...j }
    let changed = false
    for (const k of ['cancelPending', 'imagesOwed'] as const) {
      const v = f[k]
      if (v === undefined || !!j[k] === v) continue
      changed = true
      if (v) next[k] = true
      else delete next[k]
    }
    if (!changed) return
    const u: JobRecord = { ...next, updatedAt: this.now() }
    this.jobs.set(id, u)
    await this.write(u, true)
  }

  /** It ended (synced). */
  async end(
    id: string,
    state: Exclude<JobState, 'submitting' | 'running'>,
    o: {
      maybeCharged?: boolean
      hold?: number
      progress?: RoundProgress
      imageStarted?: boolean
      cancelPending?: boolean
      imagesOwed?: boolean
    } = {}
  ): Promise<void> {
    const j = this.jobs.get(id)
    if (!j) return
    const u: JobRecord = {
      ...j,
      state,
      ...(o.maybeCharged ? { maybeCharged: true } : {}),
      // What stays held for the day (a stopped round: only what it can have cost).
      ...(o.hold !== undefined ? { hold: o.hold } : {}),
      ...(o.progress ? { progress: o.progress } : {}),
      ...(o.imageStarted ? { imageStarted: true } : {}),
      ...(o.cancelPending ? { cancelPending: true } : {}),
      ...(o.imagesOwed ? { imagesOwed: true } : {}),
      updatedAt: this.now()
    }
    this.jobs.set(id, u)
    this.dirtyCursors.delete(id)
    this.closed(id)
    this.wakeIdWaiters(id, this.idOnDisk.has(id))
    await this.write(u, true)
  }

  /** How far a round got as the app quits (synced): the next start holds only what it can have cost. */
  async progress(id: string, p: RoundProgress): Promise<void> {
    const j = this.jobs.get(id)
    if (!j) return
    const u: JobRecord = { ...j, progress: p, updatedAt: this.now() }
    this.jobs.set(id, u)
    await this.write(u, true)
  }

  /**
   * What a request that may have been charged really cost, reported by its
   * provider later (and counted already): it's no longer "maybe" (synced).
   */
  async chargedLate(id: string, cost: Cost): Promise<void> {
    const j = this.jobs.get(id)
    if (!j?.maybeCharged) return
    const { maybeCharged: _known, ...rest } = j
    const u: JobRecord = {
      ...rest,
      settle: { cost, final: false, at: j.createdAt },
      updatedAt: this.now()
    }
    this.jobs.set(id, u)
    await this.write(u, true)
  }

  async flush(): Promise<void> {
    if (this.cursorTimer) {
      clearTimeout(this.cursorTimer)
      this.cursorTimer = undefined
      for (const i of this.dirtyCursors) {
        const r = this.jobs.get(i)
        if (r) void this.write(r, true).catch(() => undefined)
      }
      this.dirtyCursors.clear()
    }
    await this.writing
  }
}
