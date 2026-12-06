// Sending batch chunks and following them (Phase 15). The money rules:
//  - a chunk is written to the job's log (synced) before anything goes to
//    OpenAI, and after each step; its most-it-can-cost is held from then
//    until it's settled (batch lane: never the daily cap);
//  - every recipe of a chunk is on both sent lists (synced) before its
//    upload; Next chunk never picks one, Retry failed only one OpenAI's error
//    file reported with an error;
//  - after a restart: a chunk never uploaded is "not sent"; one uploaded but
//    with no batch id is looked up by its metadata (found: followed; not
//    found 10 minutes after the attempt: "unknown", since it may have been
//    made); a submitted one is checked again; an unknown one stays held (in
//    every month) until you resolve it, and a chunk you resolved is never
//    held again;
//  - if in doubt, never send again: a recipe whose result is unknown (its
//    batch can't be found, or OpenAI no longer has its results) is never
//    picked by Next chunk or Retry failed, only by "Send these again" or Redo
//    selected; every resend (anything but Next chunk) says "may be paid twice";
//  - a settled chunk counts OpenAI's reported usage, or its whole bound when
//    none is reported (per-image costs are for information only);
//  - batch spend is treated as billed to card (no credit split);
//  - one job, one key: every request of a job goes with the key it was first
//    sent with (matched by its fingerprint, so the same key added again
//    resumes it); if that key is removed, the job pauses;
//  - your OK covers exactly the upload: the request file is made at the
//    estimate (its SHA-256 in the OK) and exactly that file is uploaded; any
//    change to the job's settings or CSV since asks again; the limits are
//    checked a last time right before the batch is made.
// One chunk is sent at a time (app-wide), one chunk is open per job, and a
// job does one thing at a time (a send, an import, a settings change or a
// cancel).

import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, readdir, stat, statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import {
  BATCH_COMPRESSION,
  BATCH_SIZE,
  MAX_CHUNK,
  MAX_INPUT_BYTES,
  idKey,
  templateProblem,
  type BatchJob,
  type BatchJobRecord,
  type BatchJobSettings,
  type BatchKey,
  type BatchRecipe,
  type ChunkPlan,
  type ChunkRequest,
  type ColumnMap,
  type ImportResult
} from '@shared/batch'
import { batchCheck, type BatchCheck } from '@shared/gate'
import type { Cost, CostLine } from '@shared/providers/types'
import type { SpendingSettings } from '@shared/types'
import { log } from '../core/logger'
import { assertRealInside } from '../core/safe-paths'
import type { SpendLedger } from '../chat/spend'
import type { BatchImageLine, BatchInfo, ImageBatchOps } from '../providers/types'
import { folderProblem, removeTemp, writingIn } from './folder'
import { OPEN_STATES, type ChunkRecord, type ChunkRemote, type FailEvent } from './log'
import { BREATHE_EVERY, BatchError, breathe, promptHash, type BatchStore } from './store'

/** A job's batch operations, with its own key (or why it can't go on). */
export type JobOps = { ops: ImageBatchOps; key: BatchKey } | { ops: null; problem: string }

export const NO_KEY = 'Add your OpenAI API key in Settings → Providers & accounts.'
export const CHANGED = 'The chunk changed since its estimate. Look at the estimate again.'

/**
 * Why an OK was dropped, named (1.8.1): only the message changes. What's
 * compared, and the rule that any change drops the OK, are as in 1.8.0.
 */
export function changedMessage(what: readonly string[] | null): string {
  const refused = !!what?.includes(IMPORT_REFUSED)
  what = what?.filter((w) => w !== IMPORT_REFUSED) ?? null
  // Only a refused import dropped it: nothing in the job changed.
  if (refused && !what?.length)
    return 'Your estimate was dropped when a CSV import was refused (nothing in the job changed). Look at the estimate again.'
  if (!what?.length)
    return 'The chunk changed since its estimate: it isn’t the latest estimate any more (a newer one was made, or the app restarted). Look at the estimate again.'
  const list =
    what.length === 1 ? what[0] : `${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}`
  return `The chunk changed since its estimate: ${list} changed. Look at the estimate again.`
}

/** A refused import dropped the OK (it changed nothing): said as such, never "the CSV changed". */
export const IMPORT_REFUSED = '(a refused CSV import)'

/** A job setting's name in that message. */
const SETTING_NAMES: Partial<Record<keyof BatchJobSettings, string>> = {
  presetId: 'the style',
  style: 'the style',
  template: 'the prompt template',
  model: 'the model',
  quality: 'the quality',
  webp: 'WebP copies',
  webpLarge: 'large WebP copies'
}
export const LIMITS_CHANGED = 'Your limits changed; ask again.'
export const SPEND_UNREADABLE =
  'Your spending record (spend.ndjson in the app’s data folder) can’t be read, so batch sending is paused: the budgets can’t be checked. Close any program that has it open, then restart the app.'
/** Batch spend is always treated as billed to card (no credit split). */
export const BATCH_CARD =
  'Batch spend is treated as billed to your card: the app doesn’t count on your credit for it.'
export const SET_ASIDE =
  'This job was set aside: it’s read-only and never sends, imports or redoes again.'

/** A stopped or set-aside job can't go to the Trash (1.8.1). */
export const TRASH_STAYS = 'A stopped or set-aside job stays on the Batch page.'

export const NO_JOB_KEY =
  'This job sent a chunk before the app recorded which key it uses (an earlier build), so it’s paused and sends nothing. Make a new job for new chunks.'

/**
 * The key a job uses (one job, one key): the one recorded with its first
 * chunk, found by its fingerprint (the same key added again resumes the job);
 * before that, the key in use now. A job that sent a chunk with no key
 * recorded (an earlier build) is paused. `find(fp)`: a saved OpenAI key with
 * that fingerprint, or (no fp) the key in use; null when there's none.
 */
/**
 * The Trash's batch job hooks (1.8.1). Restore and Empty Trash work from the
 * job store alone, so a Trash operation finished at start (an interrupted
 * Empty Trash, automatic emptying) handles batch jobs before the batch
 * service exists. Moving a job to the Trash needs the service (its checks).
 */
export function batchTrashHooks(
  store: BatchStore,
  service: () => BatchService | undefined,
  now: () => number = Date.now,
  /** The Trash list changed for a batch job (the window's Trash count). */
  changed?: () => void
): {
  trash(id: string, item: string): Promise<BatchJobRecord>
  restore(rec: BatchJobRecord): Promise<void>
  remove(rec: BatchJobRecord): Promise<void>
  changed?: () => void
} {
  return {
    changed,
    trash: (id, item) => {
      const s = service()
      if (!s) return Promise.reject(new BatchError('Batch jobs aren’t ready yet.'))
      return s.trash(id, item)
    },
    // The job list can't be read (jobs.json): nothing changes for batch jobs
    // or their Trash entries; the Trash keeps them for a start that can read it.
    restore: async (rec) => {
      if (store.jobsProblem) throw new BatchError(store.jobsProblem)
      const s = service()
      if (s) await s.untrash(rec)
      else await store.unmarkTrashed(rec.id, rec.item)
    },
    remove: async (rec) => {
      if (store.jobsProblem) throw new BatchError(store.jobsProblem)
      await store.markRemoved(rec.id, rec.item, now())
    }
  }
}

export function jobKey(
  job: BatchJob,
  find: (fp?: string) => BatchKey | null
): { key: BatchKey } | { problem: string } {
  if (!job.key) {
    if (job.locked) return { problem: NO_JOB_KEY }
    const now = find()
    return now ? { key: now } : { problem: NO_KEY }
  }
  const k = find(job.key.fp)
  if (!k)
    return {
      problem: `The OpenAI key this job was sent with (“${job.key.name}”) isn’t saved any more, so the job is paused: nothing is sent, checked or saved for it. Add that same key again in Settings → Providers & accounts.`
    }
  return { key: k }
}

export interface BatchDeps {
  store: BatchStore
  spend: SpendLedger
  /** OpenAI's batch operations with the job's own key (jobKey). */
  opsFor: (job: BatchJob) => JobOps
  spending: () => SpendingSettings
  dataDir: string
  /** A backup or an import is running: nothing is sent. */
  frozen?: () => string | null
  now?: () => number
  /** A job's chunks or rows changed (the Batch page refreshes). */
  changed?: (jobId: string) => void
  /** Results of an ended chunk (saving images; settles the chunk). */
  results?: (job: BatchJob, chunk: ChunkRecord) => Promise<void>
  /** How often open batches are checked (default POLL_MS; fixtures mode: a few seconds). */
  pollMs?: number
}

/** How often open batches are checked while the app runs. */
export const POLL_MS = 60_000
/** An uploaded chunk whose batch can't be found this long after the attempt was never created. */
export const NOT_FOUND_AFTER_MS = 10 * 60_000
/** Disk needed per image (master, results line, WebP), and spare. */
export const DISK_PER_IMAGE = 3 * 1024 * 1024
export const DISK_SPARE = 1024 * 1024 * 1024

export const holdKey = (chunkId: string): string => `batch:${chunkId}`

/** A plan with what sending it needs: the approved rows, their prompt hashes, the bound, the request file. */
interface FullPlan {
  plan: ChunkPlan
  picked: BatchRecipe[]
  hashes: string[]
  bound: Cost
  /** The request file's lines and its SHA-256 (what's uploaded). */
  lines: string[]
  sha: string
}

/** Your OK: the estimate's token and the exact request file it covers. */
interface Approval {
  token: string
  file: string
  sha: string
  /** What the OK covers, part by part (only to name what changed). */
  parts: Parts
}

/** The parts of an OK (each one is in its token too). */
interface Parts {
  recipes: string
  prompts: string
  bound: string
  budgets: string
  file: string
}

/** Each part's name in the "changed since its estimate" message. */
const PART_NAMES: Record<keyof Parts, string> = {
  recipes: 'the recipes in the chunk',
  prompts: 'the prompts',
  bound: 'the most it can cost',
  budgets: 'the budgets (a limit, or spending since)',
  file: 'the request file'
}

export class BatchService {
  private sending: Promise<unknown> = Promise.resolve()
  private busy = new Set<string>()
  /** What each job is doing now (a send, an import, a cancel): one thing at a time. */
  private locks = new Map<string, string>()
  /** The last problem following a chunk (tried again every minute), by chunk. */
  readonly problems = new Map<string, string>()
  private timer: NodeJS.Timeout | undefined
  private ticking = false
  /** The last estimate of each job, with its request file (made when it was shown). */
  private approvals = new Map<string, Approval>()
  /** Why a job's last OK was dropped (a settings change, an import), to name it if Send is refused. */
  private dropped = new Map<string, string[]>()

  constructor(private readonly d: BatchDeps) {}

  private now(): number {
    return (this.d.now ?? Date.now)()
  }

  private changed(jobId: string): void {
    this.d.changed?.(jobId)
  }

  /**
   * At start: chunks never uploaded are not sent; every other open chunk's
   * bound is held again, unless its cost is already recorded (it was settled
   * just before the app closed); an unknown one stays held until you resolve
   * it, and one you resolved is never held again. A stopped or set-aside job
   * is only read (its holds from the journal alone): nothing is written.
   * Estimates' request files left by the last run are removed (the app's
   * own, through the delete rule).
   */
  async resume(): Promise<void> {
    for (const job of this.d.store.list()) {
      const tmp = join(this.d.store.jobDir(job.id), 'tmp')
      for (const n of await readdir(tmp).catch(() => [] as string[]))
        if (/^plan-[0-9a-f]{32}\.jsonl$/.test(n))
          await removeTemp(this.d.dataDir, join(tmp, n)).catch(() => undefined)
      const l = await this.d.store.log(job.id)
      const inactive = !!l.stopped || !!job.setAside
      for (const c of l.allChunks()) {
        if (c.state === 'preparing' && !inactive) {
          await this.notSent(
            job,
            c,
            'The app closed before the chunk was uploaded: nothing was sent.'
          )
          continue
        }
        if (
          c.state === 'unknown' ||
          (OPEN_STATES.has(c.state) && !this.d.spend.hasCounted(holdKey(c.id)))
        )
          this.hold(job, c)
      }
    }
  }

  /**
   * A chunk's bound held (in every month) until it's settled or you resolve
   * it. A chunk you resolved is never held again, whatever its state.
   */
  private hold(job: BatchJob, c: ChunkRecord): void {
    if (resolved(job, c)) return
    this.d.spend.reserve(holdKey(c.id), c.bound, { openai: c.bound }, false, true)
  }

  /** One thing at a time per job: refused while another is under way. */
  private async locked<T>(jobId: string, what: string, fn: () => Promise<T>): Promise<T> {
    const busy = this.locks.get(jobId)
    if (busy) throw new BatchError(`Wait until ${busy} is done.`)
    this.locks.set(jobId, what)
    try {
      return await fn()
    } finally {
      this.locks.delete(jobId)
    }
  }

  /** Import a CSV (never while the job sends or cancels, during a backup's import, or into a stopped job). Your last OK is gone. */
  import(jobId: string, path: string, columns: ColumnMap): Promise<ImportResult> {
    return this.locked(jobId, 'the CSV import', async () => {
      if (this.d.store.get(jobId).setAside) throw new BatchError(SET_ASIDE)
      const stopped = (await this.d.store.log(jobId)).stopped
      if (stopped) throw new BatchError(stopped)
      const frozen = this.d.frozen?.()
      if (frozen) throw new BatchError(frozen)
      // The OK is dropped by any import (as in 1.8.0); what's named depends on
      // how it went: "the CSV" when it was imported, "refused" when it wasn't.
      const dropped = await this.forget(jobId)
      const name = (why: string): void => {
        if (dropped) this.dropped.set(jobId, [...(this.dropped.get(jobId) ?? []), why])
      }
      try {
        const r = await this.d.store.import(jobId, path, columns)
        name(r.ok ? 'the CSV' : IMPORT_REFUSED)
        return r
      } catch (err) {
        name(IMPORT_REFUSED)
        throw err
      }
    })
  }

  /** Change a job's settings (never while it sends). Your last OK is gone. */
  update(jobId: string, patch: Partial<BatchJobSettings>): Promise<BatchJob> {
    return this.locked(jobId, 'the settings change', async () => {
      const job = this.d.store.get(jobId)
      if (job.setAside) throw new BatchError(SET_ASIDE)
      // Any settings change drops the OK (as in 1.8.0); what changed is named.
      const what = new Set<string>()
      for (const k of Object.keys(patch) as (keyof BatchJobSettings)[])
        if (patch[k] !== job[k] && SETTING_NAMES[k]) what.add(SETTING_NAMES[k])
      await this.forget(jobId, what.size ? [...what] : ['the job’s settings'])
      return this.d.store.update(jobId, patch)
    })
  }

  /**
   * Set a stopped job aside (you confirmed the warning): read-only for good,
   * and the app-wide pause lifts for the other jobs. Holds the app can still
   * read for it stay until Resolve…; its folder and files stay as they are.
   */
  setAside(jobId: string): Promise<BatchJob> {
    return this.locked(jobId, 'setting the job aside', async () => {
      await this.forget(jobId)
      const job = await this.d.store.setAside(jobId, this.now())
      this.changed(jobId)
      return job
    })
  }

  // ─── The Trash (1.8.1) ────────────────────────────────────────────────

  /**
   * Why a job can't go to the Trash now, or null: only a job with nothing
   * open (no chunk uploaded, at OpenAI or being saved; no unresolved hold; no
   * send, import, estimate or cancel under way; no results.csv or report
   * being written), and never a stopped or set-aside job.
   */
  async trashBlock(jobId: string): Promise<string | null> {
    const busy = this.locks.get(jobId)
    if (busy) return `Wait until ${busy} is done.`
    return this.trashProblem(jobId)
  }

  private async trashProblem(jobId: string): Promise<string | null> {
    const job = this.d.store.find(jobId)
    if (!job || job.removed) return 'That job isn’t there any more.'
    if (job.trashed) return 'That job is already in the Trash.'
    const l = await this.d.store.log(jobId)
    if (job.setAside || l.stopped) return TRASH_STAYS
    if (l.openChunks().length || [...this.busy].some((id) => l.chunk(id)))
      return 'A chunk is still at OpenAI or being saved: wait until it’s done.'
    if (l.allChunks().some((c) => c.state === 'unknown' && !resolved(job, c)))
      return 'A chunk’s most is still held: Resolve… it first.'
    if (writingIn(job))
      return 'Its results.csv or check report is being written: try again in a moment.'
    return null
  }

  /**
   * Move a job to the Trash (the Trash calls this with its new item's id):
   * checked again inside the job's lock, then only marked in jobs.json. Its
   * folder, records, sent lists, spending and holds are left as they are.
   */
  trash(jobId: string, item: string): Promise<BatchJobRecord> {
    return this.locked(jobId, 'moving the job to the Trash', async () => {
      const why = await this.trashProblem(jobId)
      if (why) throw new BatchError(why)
      const job = this.d.store.get(jobId)
      // Checked once more with no wait before the mark (a save or a write can't start in between).
      const l = await this.d.store.log(jobId)
      if (l.openChunks().length || writingIn(job))
        throw new BatchError('The job just started something: try again in a moment.')
      // The mark is set before markTrashed's first wait: from here, nothing writes to the folder.
      await this.d.store.markTrashed(jobId, item, this.now())
      await this.forget(jobId)
      this.changed(jobId)
      return { id: job.id, name: job.name, folder: job.folder, item }
    })
  }

  /** Back from the Trash as it was (only a job marked with that Trash item; anything else: nothing happens). */
  async untrash(rec: BatchJobRecord): Promise<void> {
    if (await this.d.store.unmarkTrashed(rec.id, rec.item)) this.changed(rec.id)
  }

  /** Emptied from the Trash: hidden for good; nothing deleted (only a job marked with that Trash item). */
  async removeTrashed(rec: BatchJobRecord): Promise<void> {
    await this.d.store.markRemoved(rec.id, rec.item, this.now())
  }

  /** Drop a job's last OK and its request file (`why`: what changed, kept to name it). */
  private async forget(jobId: string, why?: readonly string[]): Promise<boolean> {
    const a = this.approvals.get(jobId)
    this.approvals.delete(jobId)
    if (why) this.dropped.set(jobId, [...new Set([...(this.dropped.get(jobId) ?? []), ...why])])
    if (a) await removeTemp(this.d.dataDir, a.file).catch(() => undefined)
    return !!a
  }

  /**
   * An unknown chunk you resolved (you checked on OpenAI's site): its bound
   * is no longer held. Its recipes stay unknown (Send these again or Redo).
   */
  resolve(jobId: string, chunkId: string): Promise<ChunkRecord> {
    return this.locked(jobId, 'the chunk being resolved', async () => {
      const job = this.d.store.get(jobId)
      const l = await this.d.store.log(jobId)
      const c = l.chunk(chunkId)
      // An unknown chunk; in a stopped or set-aside job, an open one too
      // (nothing follows it any more).
      const inactive = !!l.stopped || !!job.setAside
      if (!c || !(c.state === 'unknown' || (inactive && OPEN_STATES.has(c.state))))
        throw new BatchError(
          'Only an unknown chunk (or, in a stopped or set-aside job, one at OpenAI) is resolved.'
        )
      const at = this.now()
      if (!resolved(job, c)) {
        // Recorded in jobs.json (never in the job's own records): only this chunk's hold goes.
        await this.d.store.resolve(jobId, c.id, at)
        this.d.spend.release(holdKey(c.id))
        this.changed(jobId)
      }
      return { ...c, resolvedAt: c.resolvedAt ?? job.resolved?.[c.id] ?? at }
    })
  }

  /** Check open batches now and every POLL_MS. */
  start(): void {
    void this.tick()
    this.timer = setInterval(() => void this.tick(), this.d.pollMs ?? POLL_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  // ─── Planning ──────────────────────────────────────────────────────────

  /**
   * The rows a request picks, never one in the job's open chunk or not in
   * the latest CSV. Next chunk: unsent rows. Retry failed: failed rows.
   * Send these again: rows whose result is unknown. Redo selected: done (or
   * unknown) rows you chose; failed ones go through Retry failed.
   */
  private async pick(job: BatchJob, req: ChunkRequest): Promise<BatchRecipe[]> {
    const l = await this.d.store.log(job.id)
    const { list, byKey } = await this.d.store.recipesOf(job.id)
    const limit = Math.min(MAX_CHUNK, Math.max(1, Math.floor(req.size ?? MAX_CHUNK)))
    if (req.kind === 'redo') {
      const out: BatchRecipe[] = []
      const seen = new Set<string>()
      for (const id of req.ids ?? []) {
        const r = byKey.get(idKey(id))
        if (!r || r.missing || seen.has(idKey(id))) continue
        const s = l.statusOf(r.id)
        if (s !== 'done' && s !== 'unknown') continue
        seen.add(idKey(id))
        out.push(r)
        if (out.length >= MAX_CHUNK) break
      }
      return out
    }
    const want = req.kind === 'next' ? 'unsent' : req.kind === 'retry' ? 'failed' : 'unknown'
    const out: BatchRecipe[] = []
    for (let i = 0; i < list.length; i++) {
      if (i % (BREATHE_EVERY * 5) === 0) await breathe()
      const r = list[i]
      if (r.missing || l.statusOf(r.id) !== want) continue
      out.push(r)
      if (out.length >= limit) break
    }
    return out
  }

  private lineOf(job: BatchJob, r: BatchRecipe): BatchImageLine {
    return {
      customId: r.id,
      model: job.model,
      prompt: this.d.store.promptOf(job, r),
      size: BATCH_SIZE,
      quality: job.quality,
      format: 'jpeg',
      compression: BATCH_COMPRESSION
    }
  }

  /**
   * The estimate you're shown. When it can be sent, its request file is made
   * now (in the job's tmp folder) and its SHA-256 is part of the OK: Send
   * uploads exactly that file.
   */
  async plan(jobId: string, req: ChunkRequest): Promise<ChunkPlan> {
    return this.locked(jobId, 'the estimate', async () => {
      const full = await this.planFull(jobId, req)
      await this.forget(jobId)
      // A new estimate: what dropped the last one no longer matters.
      this.dropped.delete(jobId)
      if (full.plan.problems.length || full.plan.check.blocks.length) return full.plan
      const file = this.tmpFile(jobId, `plan-${full.plan.token}.jsonl`)
      await this.writeLines(file, full.lines)
      this.approvals.set(jobId, {
        token: full.plan.token,
        file,
        sha: full.sha,
        parts: partsOf(full)
      })
      return full.plan
    })
  }

  /**
   * The budgets for a chunk at its most (`bound`), now. Batch spend is
   * always treated as billed to card: no credit split.
   */
  private checkNow(bound: Cost): BatchCheck {
    return batchCheck(
      bound.usd,
      this.d.spend.budgets(['openai']),
      { cardUsd: bound.usd, notes: [BATCH_CARD] },
      this.d.spending().warnAt
    )
  }

  private async planFull(jobId: string, req: ChunkRequest): Promise<FullPlan> {
    const job = this.d.store.get(jobId)
    const k = this.d.opsFor(job)
    const ops = k.ops
    const problems: string[] = []
    const l = await this.d.store.log(jobId)
    if (job.setAside) problems.push(SET_ASIDE)
    if (l.stopped) problems.push(l.stopped)
    // Any job's records (or the job list) damaged or unreadable, or the
    // spending record unreadable: sending pauses for every job.
    const other = this.d.store.stoppedJob()
    if (other && !l.stopped)
      problems.push(
        other.name === 'jobs.json'
          ? other.why
          : `Batch sending is paused for every job: the records of the job “${other.name}” can’t be read or are damaged. Nothing is sent until they can be read again (put them back as they were, then restart the app) or you set that job aside, and no budget held for it is freed.`
      )
    if (this.d.spend.unreadable) problems.push(SPEND_UNREADABLE)
    const moved = await folderProblem(job)
    if (moved) problems.push(moved)
    const open = l.openChunks()[0]
    if (open) problems.push(`Chunk ${open.seq} isn’t finished yet: one chunk at a time per job.`)
    if (!k.ops) problems.push(k.problem)
    const frozen = this.d.frozen?.()
    if (frozen) problems.push(frozen)
    const bad = templateProblem(job.template)
    if (bad) problems.push(bad)
    if (!job.csv) problems.push('Import a CSV first.')
    const picked = await this.pick(job, req)
    if (!picked.length)
      problems.push(
        req.kind === 'next'
          ? 'No recipe is left to send.'
          : req.kind === 'retry'
            ? 'No failed recipes.'
            : req.kind === 'again'
              ? 'No recipes with an unknown result.'
              : 'Select recipes that have an image (or an unknown result).'
      )
    // Redo: never while the old image is a clash you haven't resolved.
    if (req.kind === 'redo') {
      const clashes: string[] = []
      for (const r of picked) {
        const o = l.outcomeOf(r.id)
        if (o?.t !== 'img' || !o.clash) continue
        if (await stat(join(job.folder, 'masters', `${r.id}.jpg`)).catch(() => null))
          clashes.push(r.id)
      }
      if (clashes.length)
        problems.push(
          `Resolve the clash first for ${clashes.slice(0, 5).join(', ')}${clashes.length > 5 ? ' and more' : ''}: masters\\ has a file of that name the app didn’t make. Move it out of masters\\, then Redo.`
        )
    }
    // The lines, the estimate and the bound (added up as it goes: a
    // 50,000-image chunk never blocks the app).
    const hashes: string[] = []
    const lines: string[] = []
    const file = createHash('sha256')
    const estimate = new CostSum()
    const boundSum = new CostSum()
    let bytes = 0
    if (ops)
      for (let i = 0; i < picked.length; i++) {
        if (i % BREATHE_EVERY === 0) await breathe()
        const line = this.lineOf(job, picked[i])
        hashes.push(promptHash(line.prompt))
        const text = ops.line(line)
        lines.push(text)
        file.update(`${text}\n`, 'utf8')
        bytes += Buffer.byteLength(text, 'utf8') + 1
        const e = ops.estimate(line)
        if (!e) {
          problems.push('This model’s price isn’t known for a batch.')
          break
        }
        estimate.add(ops.price(e.estimate))
        boundSum.add(ops.price(e.bound))
      }
    const bound = boundSum.cost()
    if (estimate.unknown || bound.unknown) problems.push('Part of the price isn’t known.')
    if (bytes > MAX_INPUT_BYTES)
      problems.push('The chunk’s file would be over 200 MB: send a smaller chunk.')
    // Never over a file that's already there (Redo moves the old one when the new one is saved).
    if (req.kind !== 'redo' && picked.length) {
      const taken: string[] = []
      for (const r of picked) {
        const there = await stat(join(job.folder, 'masters', `${r.id}.jpg`)).catch(() => null)
        if (there) taken.push(r.id)
        if (taken.length > 5) break
      }
      if (taken.length)
        problems.push(
          `A file is already in masters\\ for ${taken.slice(0, 5).join(', ')}${taken.length > 5 ? ' and more' : ''}: move it away first.`
        )
    }
    // Disk: the job's folder and the data folder (results files are kept there while they're saved).
    if (picked.length) {
      const need = picked.length * DISK_PER_IMAGE + DISK_SPARE
      for (const [what, dir] of [
        ['the job’s folder', job.folder],
        ['the app’s data folder', this.d.dataDir]
      ] as const) {
        const free = await freeBytes(dir)
        if (free === null) {
          if (dir === job.folder) problems.push('The job’s folder isn’t there any more.')
        } else if (free < need)
          problems.push(
            `Not enough free space for ${what} (${gb(free)} free, ${gb(need)} needed). Free some space or send a smaller chunk.`
          )
      }
    }
    const check = this.checkNow(bound)
    const ids = picked.map((r) => r.id)
    const sha = file.digest('hex')
    return {
      plan: {
        jobId,
        kind: req.kind,
        count: picked.length,
        firstIds: ids.slice(0, 5),
        estimateUsd: estimate.usd,
        boundUsd: bound.usd,
        inputBytes: bytes,
        check,
        problems,
        token: tokenOf(jobId, req.kind, ids, hashes, bound.usd, check, sha)
      },
      picked,
      hashes,
      bound,
      lines,
      sha
    }
  }

  // ─── Sending ───────────────────────────────────────────────────────────

  /**
   * Send a chunk you OK'd on the PC (the same plan: its token, and exactly
   * its request file). One send at a time, and the job is locked from now
   * until its batch is made (or nothing was sent): no import, settings
   * change, cancel or other send for it meanwhile.
   */
  send(jobId: string, req: ChunkRequest, token: string): Promise<ChunkRecord> {
    return this.locked(jobId, 'the chunk being sent', () => {
      const run = this.sending.then(() => this.sendNow(jobId, req, token))
      this.sending = run.catch(() => undefined)
      return run
    })
  }

  private async sendNow(jobId: string, req: ChunkRequest, token: string): Promise<ChunkRecord> {
    const job = this.d.store.get(jobId)
    // Your OK: the last estimate shown, and nothing changed since (settings,
    // CSV, rows, prices, budgets: the same token), and its file as it was made.
    const ok = this.approvals.get(jobId)
    const match = ok?.token === token ? ok : null
    if (match) this.approvals.delete(jobId)
    const file = match?.file ?? ''
    const drop = (): Promise<void> =>
      file ? removeTemp(this.d.dataDir, file).catch(() => undefined) : Promise.resolve()
    const refuse = async (why: string): Promise<never> => {
      await drop()
      throw new BatchError(why)
    }
    const full = await this.planFull(jobId, req)
    const plan = full.plan
    if (plan.problems.length) return refuse(plan.problems[0])
    if (plan.check.blocks.length) return refuse(plan.check.blocks[0].message)
    // The file is read once: exactly the bytes hashed here are uploaded.
    const bytes = match ? await readFile(file).catch(() => null) : null
    if (!match || plan.token !== token || !bytes || sha256(bytes) !== match.sha) {
      // Refused exactly as in 1.8.0; the message names what changed, when it's known.
      let what: string[] | null = null
      if (!ok) what = this.dropped.get(jobId) ?? null
      else if (match) {
        what = partsChanged(match.parts, partsOf(full), !!bytes && sha256(bytes) === match.sha)
      }
      return refuse(changedMessage(what))
    }
    const k = this.d.opsFor(job)
    if (!k.ops) return refuse(k.problem)
    const ops = k.ops
    // The rows you OK'd, never picked again.
    const picked = full.picked
    const l = await this.d.store.log(jobId)
    let c: ChunkRecord = {
      id: randomUUID(),
      jobId,
      seq: l.nextSeq(),
      kind: req.kind,
      ids: picked.map((r) => r.id),
      hashes: full.hashes,
      estimate: plan.estimateUsd,
      bound: plan.boundUsd,
      state: 'preparing',
      createdAt: this.now()
    }
    this.busy.add(c.id)
    try {
      // 1. On disk before anything else, then its bound held; the job's
      // settings and key are fixed from now on.
      try {
        await l.put(c)
      } catch (err) {
        return await refuse(`Nothing was sent: ${(err as Error).message}`)
      }
      this.hold(job, c)
      this.changed(jobId)
      let fileId: string
      try {
        await this.d.store.lock(jobId, k.key)
        // 2. Every recipe on both sent lists (synced), then the approved file is uploaded.
        await this.d.store.addSent(job, c, c.ids, this.now())
        fileId = await ops.uploadInput(bytes)
      } catch (err) {
        await this.notSent(job, c, `The upload didn’t work: ${(err as Error).message}`)
        await drop()
        throw new BatchError(
          `Nothing was sent: the upload didn’t work (${(err as Error).message}).`
        )
      }
      c = { ...c, state: 'uploaded', inputFileId: fileId, submittedAt: this.now() }
      await l.put(c)
      // 3. The job's folders a last time (moved or now a link: nothing is made).
      const moved = await folderProblem(job)
      if (moved) {
        await this.notSent(job, c, moved)
        await drop()
        throw new BatchError(`Nothing was made: ${moved}`)
      }
      // The limits, the very last step before Create (its own hold set aside,
      // then held again), with no other await in between. Anything different
      // from your OK: nothing is made.
      this.d.spend.release(holdKey(c.id))
      const last = this.checkNow(full.bound)
      if (last.blocks.length || checkKey(last) !== checkKey(plan.check)) {
        await this.notSent(job, c, LIMITS_CHANGED)
        await drop()
        throw new BatchError(
          last.blocks.length ? `${LIMITS_CHANGED} ${last.blocks[0].message}` : LIMITS_CHANGED
        )
      }
      this.hold(job, c)
      // 4. The batch.
      let info: BatchInfo
      try {
        info = await ops.create(fileId, { app: 'image-studio', job: jobId, chunk: c.id })
      } catch (err) {
        const status = (err as { info?: { status?: number } }).info?.status
        await drop()
        if (status !== undefined && status >= 400 && status < 500) {
          await this.notSent(job, c, (err as Error).message)
          throw new BatchError(`OpenAI refused the batch: ${(err as Error).message}`)
        }
        // It may have been made: looked up by its metadata (now, and on the next checks).
        log.warn(`Batch create didn’t answer for chunk ${c.id}: ${(err as Error).message}`)
        await this.findUploaded(job, c, ops).catch(() => undefined)
        return l.chunk(c.id) ?? c
      }
      c = { ...c, state: 'submitted', batchId: info.id, remote: remoteOf(info) }
      await l.put(c)
      await drop()
      this.changed(jobId)
      return c
    } finally {
      this.busy.delete(c.id)
    }
  }

  private tmpFile(jobId: string, name: string): string {
    return join(this.d.store.jobDir(jobId), 'tmp', name)
  }

  private async writeLines(file: string, lines: string[]): Promise<void> {
    await assertRealInside(file, [this.d.dataDir])
    await mkdir(dirname(file), { recursive: true })
    const out = createWriteStream(file, { flags: 'w' })
    try {
      for (const line of lines) if (!out.write(`${line}\n`)) await once(out, 'drain')
      out.end()
      await once(out, 'finish')
    } catch (err) {
      out.destroy()
      throw err
    }
  }

  /**
   * A chunk that was never created at OpenAI: nothing ran, nothing charged.
   * Its recipes stay on the sent lists (unknown: Send these again or Redo).
   */
  private async notSent(job: BatchJob, c: ChunkRecord, why: string): Promise<void> {
    const l = await this.d.store.log(job.id)
    await l.put({ ...c, state: 'not-sent', endedAt: this.now(), error: why })
    this.d.spend.release(holdKey(c.id))
    this.changed(job.id)
  }

  /**
   * An uploaded chunk whose batch can't be found: it may have been made (and
   * be paid), so it ends as "unknown". Its recipes are never sent again by
   * Next chunk or Retry failed, and its bound stays held until you resolve it.
   */
  private async markUnknown(job: BatchJob, c: ChunkRecord): Promise<void> {
    const l = await this.d.store.log(job.id)
    const at = this.now()
    // The recipes first (still in the open chunk), then the chunk's end.
    const fails: FailEvent[] = c.ids
      .filter((id) => l.outcomeOf(id)?.t !== 'img')
      .map((id) => ({
        t: 'fail',
        id,
        chunk: c.id,
        code: 'unknown',
        message: 'Unknown: OpenAI may have made its batch (it can’t be found). It may be paid.',
        at
      }))
    await l.append(fails)
    const next: ChunkRecord = {
      ...c,
      state: 'unknown',
      endedAt: at,
      error:
        'OpenAI didn’t answer when its batch was made, and the batch can’t be found: it may have been made, and be paid. Check OpenAI’s Batches page; its recipes are sent again only with Send these again (they may be paid twice) or Redo selected.'
    }
    await l.put(next)
    this.hold(job, next)
    this.changed(job.id)
  }

  // ─── Following ─────────────────────────────────────────────────────────

  /** Check every open chunk once (one pass at a time). */
  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      for (const job of this.d.store.list()) {
        const l = await this.d.store.log(job.id)
        // A stopped job is left as it is: nothing checked, saved or freed (its holds stay).
        // Stopped or set aside: nothing checked, saved, written or freed.
        if (l.stopped || job.setAside) {
          for (const c of l.openChunks()) this.problems.set(c.id, l.stopped ?? SET_ASIDE)
          continue
        }
        for (const c of l.openChunks()) {
          if (this.busy.has(c.id)) continue
          this.busy.add(c.id)
          try {
            await this.follow(job, c)
            this.problems.delete(c.id)
          } catch (err) {
            this.problems.set(c.id, (err as Error).message)
            log.warn(`Batch chunk ${c.seq} of “${job.name}”: ${(err as Error).message}`)
            this.changed(job.id)
          } finally {
            this.busy.delete(c.id)
          }
        }
      }
    } finally {
      this.ticking = false
    }
  }

  private async follow(job: BatchJob, c: ChunkRecord): Promise<void> {
    // Only with the job's own key: removed or changed, the job pauses (and says why).
    const k = this.d.opsFor(job)
    if (!k.ops) throw new BatchError(k.problem)
    const moved = await folderProblem(job)
    if (moved) throw new BatchError(moved)
    if (c.state === 'uploaded') return this.findUploaded(job, c, k.ops)
    if (c.state === 'submitted') return this.check(job, c, k.ops)
    if (c.state === 'downloaded' && this.d.results) return this.d.results(job, c)
  }

  /** An uploaded chunk with no batch id: find its batch by metadata; not found in time, it's unknown (never "not sent"). */
  private async findUploaded(job: BatchJob, c: ChunkRecord, ops: ImageBatchOps): Promise<void> {
    let after: string | undefined
    let found: BatchInfo | undefined
    for (let page = 0; page < 50 && !found; page++) {
      const { data, more } = await ops.list(after)
      for (const b of data) if (b.metadata.chunk === c.id) found = b
      const last = data.at(-1)
      // Listed newest first: past the chunk's own time, it isn't there.
      if (!more || !last || last.createdAt < c.createdAt - 60_000) break
      after = last.id
    }
    const l = await this.d.store.log(job.id)
    if (found) {
      await l.put({ ...c, state: 'submitted', batchId: found.id, remote: remoteOf(found) })
      this.changed(job.id)
      return
    }
    // Not found, whatever the reason (the list's 50-page limit too): if in doubt, never send again.
    if (this.now() - (c.submittedAt ?? c.createdAt) > NOT_FOUND_AFTER_MS)
      await this.markUnknown(job, c)
  }

  /** A submitted chunk: what OpenAI says now. */
  private async check(job: BatchJob, c: ChunkRecord, ops: ImageBatchOps): Promise<void> {
    if (!c.batchId) return
    const info = await ops.get(c.batchId)
    const l = await this.d.store.log(job.id)
    const remote = remoteOf(info)
    if (info.ended && info.refused) {
      await l.put({ ...c, remote })
      await this.notSent(job, c, info.errors ?? 'OpenAI refused the batch (it never ran).')
      return
    }
    if (info.ended) {
      // The batch as it ended, usage totals priced, recorded now: settling uses only this.
      const usd = info.usage ? ops.usageBound(job.model, info.usage) : null
      const next: ChunkRecord = {
        ...c,
        state: 'downloaded',
        remote: { ...remote, usageUsd: usd !== null && Number.isFinite(usd) ? usd : null },
        endedAt: info.endedAt ?? this.now()
      }
      if (!(await l.put(next))) return
      this.changed(job.id)
      if (this.d.results) await this.d.results(job, next)
      return
    }
    if (JSON.stringify(remote) !== JSON.stringify(c.remote)) {
      await l.put({ ...c, remote })
      this.changed(job.id)
    }
  }

  /** Cancel a chunk at OpenAI (images already made are still charged). */
  cancel(jobId: string, chunkId: string): Promise<ChunkRecord> {
    return this.locked(jobId, 'the cancel', async () => {
      const job = this.d.store.get(jobId)
      const l = await this.d.store.log(jobId)
      const c = l.chunk(chunkId)
      if (!c || !OPEN_STATES.has(c.state)) throw new BatchError('That chunk isn’t at OpenAI.')
      if (c.state !== 'submitted' || !c.batchId)
        throw new BatchError(
          'This chunk can’t be cancelled yet: its batch isn’t known. Try again in a minute.'
        )
      const k = this.d.opsFor(job)
      if (!k.ops) throw new BatchError(k.problem)
      const info = await k.ops.cancel(c.batchId)
      // As it is now: if it ended meanwhile, OpenAI's late answer never reopens it.
      const now = l.chunk(chunkId) ?? c
      if (now.state !== 'submitted') return now
      const next = { ...now, remote: remoteOf(info) }
      await l.put(next)
      this.changed(job.id)
      return next
    })
  }
}

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

/** A chunk you resolved: in its record (d8719cb's builds) or in jobs.json. Once resolved, always resolved. */
const resolved = (job: BatchJob, c: ChunkRecord): boolean =>
  !!c.resolvedAt || !!job.resolved?.[c.id]

/** Costs added up, merged by model and unit (linear, however many recipes). */
class CostSum {
  private lines = new Map<string, CostLine>()
  usd = 0
  unknown = false

  add(c: Cost): void {
    this.usd += c.usd
    this.unknown ||= c.unknown
    for (const l of c.lines) {
      const key = `${l.category}|${l.model.provider}|${l.model.model}|${l.unit}`
      const cur = this.lines.get(key)
      if (!cur) this.lines.set(key, { ...l })
      else {
        cur.quantity += l.quantity
        cur.usd = cur.usd === null || l.usd === null ? null : cur.usd + l.usd
      }
    }
  }

  cost(): Cost {
    return { lines: [...this.lines.values()], usd: this.usd, unknown: this.unknown }
  }
}

/** What your OK covers of the budgets and the card: the budgets that block or warn (and how far), and the card's part. */
function checkKey(c: BatchCheck): string {
  return JSON.stringify([c.blocks.map((b) => b.scope), c.levels, c.card.cardUsd.toFixed(4)])
}

function remoteOf(b: BatchInfo): ChunkRemote {
  return {
    status: b.status,
    total: b.counts.total,
    completed: b.counts.completed,
    failed: b.counts.failed,
    outputFileId: b.outputFileId,
    errorFileId: b.errorFileId,
    // Results files expire 30 days after they're made (OpenAI's default).
    resultsExpireAt: b.ended && b.endedAt ? b.endedAt + 30 * 24 * 3_600_000 : null,
    usage: b.usage,
    errors: b.errors
  }
}

/**
 * What changed between an OK and now, named by cause: other recipes (their
 * prompts, bound and file follow), else the prompts, else the most it can
 * cost (prices); the budgets on their own; the request file only when
 * nothing else explains it (or it was changed on disk).
 */
function partsChanged(was: Parts, now: Parts, fileIntact: boolean): string[] {
  const out: (keyof Parts)[] = []
  if (was.recipes !== now.recipes) out.push('recipes')
  else if (was.prompts !== now.prompts) out.push('prompts')
  else if (was.bound !== now.bound) out.push('bound')
  if (was.budgets !== now.budgets) out.push('budgets')
  if (!fileIntact || (!out.some((k) => k !== 'budgets') && was.file !== now.file)) out.push('file')
  return out.map((k) => PART_NAMES[k])
}

/** An OK's parts (the same things as its token), each one hashed. */
function partsOf(full: {
  picked: { id: string }[]
  hashes: string[]
  bound: Cost
  sha: string
  plan: { check: BatchCheck }
}): Parts {
  const h = (xs: readonly string[]): string =>
    createHash('sha256').update(xs.join('\u0000'), 'utf8').digest('hex')
  return {
    recipes: h(full.picked.map((r) => r.id)),
    prompts: h(full.hashes),
    bound: full.bound.usd.toFixed(6),
    // The card's part is the whole bound (no credit split): named as the bound.
    budgets: JSON.stringify([full.plan.check.blocks.map((b) => b.scope), full.plan.check.levels]),
    file: full.sha
  }
}

/** The OK's token: the recipes, each prompt's hash, the bound, the budgets, the card's part and the request file. */
function tokenOf(
  jobId: string,
  kind: string,
  ids: string[],
  hashes: string[],
  bound: number,
  check: BatchCheck,
  /** The request file's SHA-256. */
  file: string
): string {
  const h = createHash('sha256').update(
    `${jobId}\u0000${kind}\u0000${bound.toFixed(6)}\u0000${checkKey(check)}\u0000${file}\u0000`
  )
  for (let i = 0; i < ids.length; i++) h.update(`${ids[i]}\u0000${hashes[i] ?? ''}\u0000`)
  return h.digest('hex').slice(0, 32)
}

async function freeBytes(dir: string): Promise<number | null> {
  try {
    const s = await statfs(dir)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

function gb(n: number): string {
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}
