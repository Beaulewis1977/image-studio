// Sending batch chunks and following them (Phase 15). The money rules:
//  - a chunk is written to the job's log (synced) before anything goes to
//    OpenAI, and after each step; its most-it-can-cost is held from then
//    until it's settled (batch lane: never the daily cap);
//  - a recipe in an open chunk is never put in another one;
//  - after a restart: a chunk never uploaded is "not sent"; one uploaded but
//    with no batch id is looked up by its metadata (found: followed; not
//    found 10 minutes after the attempt: "unknown", since it may have been
//    made); a submitted one is checked again;
//  - if in doubt, never send again: a recipe whose result is unknown (its
//    batch can't be found, or OpenAI no longer has its results) is never
//    picked by Next chunk or Retry failed, only by "Send these again" (it may
//    be paid twice) or Redo selected;
//  - a batch OpenAI refused (failed validation) never ran: nothing charged;
//  - one job, one key: every request of a job goes with the key it was first
//    sent with; if that key is removed or changed, the job pauses;
//  - your OK covers exactly what it showed (the recipes, each prompt, the
//    bound, the card's part and the budgets); the limits and the card's part
//    are checked a last time right before the batch is made.
// One chunk is sent at a time (app-wide), one chunk is open per job, and a
// job does one thing at a time (a send, an import or a cancel).

import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, stat, statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import {
  BATCH_COMPRESSION,
  BATCH_SIZE,
  MAX_CHUNK,
  REF_REUPLOAD_MS,
  MAX_INPUT_BYTES,
  idKey,
  templateProblem,
  type BatchJob,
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
import { removeTemp } from './folder'
import {
  LOG_UNREADABLE,
  OPEN_STATES,
  type ChunkRecord,
  type ChunkRemote,
  type FailEvent
} from './log'
import { BREATHE_EVERY, BatchError, breathe, promptHash, type BatchStore } from './store'

/** A job's batch operations, with its own key (or why it can't go on). */
export type JobOps = { ops: ImageBatchOps; key: BatchKey } | { ops: null; problem: string }

export const NO_KEY = 'Add your OpenAI API key in Settings → Providers & accounts.'
export const CHANGED = 'The chunk changed since its estimate. Look at the estimate again.'
export const LIMITS_CHANGED = 'Your limits changed; ask again.'
export const REF_FAILED = 'A reference image couldn’t be uploaded; no images were requested.'

/**
 * The key a job uses (one job, one key): the one recorded with its first
 * chunk; before that, the key in use now. `find(id)`: a saved OpenAI key by
 * id, or (no id) the key in use; null when there's none.
 */
export function jobKey(
  job: BatchJob,
  find: (id?: string) => BatchKey | null
): { key: BatchKey } | { problem: string } {
  if (!job.key) {
    const now = find()
    return now ? { key: now } : { problem: NO_KEY }
  }
  const k = find(job.key.id)
  if (!k || k.fp !== job.key.fp)
    return {
      problem: `The OpenAI key this job was sent with (“${job.key.name}”) was removed or changed, so the job is paused: nothing is sent, checked or saved for it. Add that key again in Settings → Providers & accounts.`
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

/** A plan with what sending it needs: the approved rows, their prompt hashes, the bound. */
interface FullPlan {
  plan: ChunkPlan
  picked: BatchRecipe[]
  hashes: string[]
  bound: Cost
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
   * just before the app closed); an unknown one stays held this month.
   */
  async resume(): Promise<void> {
    for (const job of this.d.store.list()) {
      const l = await this.d.store.log(job.id)
      for (const c of l.allChunks()) {
        if (c.state === 'unknown') this.holdUnknown(c)
        if (!OPEN_STATES.has(c.state)) continue
        if (c.state === 'preparing') {
          await this.notSent(
            job,
            c,
            'The app closed before the chunk was uploaded: nothing was sent.'
          )
          continue
        }
        if (!this.d.spend.hasCounted(holdKey(c.id))) this.hold(c)
      }
    }
  }

  private hold(c: ChunkRecord): void {
    this.d.spend.reserve(holdKey(c.id), c.bound, { openai: c.bound }, false, true)
  }

  /** A chunk that may have been charged: its bound held until the end of the month it ended in. */
  private holdUnknown(c: ChunkRecord): void {
    this.d.spend.holdForMonth(
      holdKey(c.id),
      c.endedAt ?? c.createdAt,
      c.bound,
      { openai: c.bound },
      'batch'
    )
  }

  /** Anything under way in a job (a send, an import, a cancel): a backup's import waits. */
  anyBusy(): boolean {
    return this.locks.size > 0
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

  /** Import a CSV (never while the job sends or cancels, during a backup's import, or into a stopped job). */
  import(jobId: string, path: string, columns: ColumnMap): Promise<ImportResult> {
    return this.locked(jobId, 'the CSV import', async () => {
      if ((await this.d.store.log(jobId)).unreadable) throw new BatchError(LOG_UNREADABLE)
      const frozen = this.d.frozen?.()
      if (frozen) throw new BatchError(frozen)
      return this.d.store.import(jobId, path, columns)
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
    const refs = job.refs ?? []
    return {
      customId: r.id,
      model: job.model,
      prompt: this.d.store.promptOf(job, r),
      size: BATCH_SIZE,
      quality: job.quality,
      format: 'jpeg',
      compression: BATCH_COMPRESSION,
      // Option B: the reference images (their file ids once uploaded).
      ...(refs.length
        ? {
            images: refs.map((x) => x.fileId ?? 'file-pending'),
            imageDims: refs.map((x) => ({ width: x.width, height: x.height }))
          }
        : {})
    }
  }

  /**
   * Option B: each reference image uploaded with the job's key (again when
   * its upload is 25 days old, or was made with another key). Free.
   */
  private async ensureRefs(job: BatchJob, ops: ImageBatchOps, key: BatchKey): Promise<void> {
    for (const r of job.refs ?? []) {
      if (
        r.fileId &&
        r.uploadedAt &&
        r.keyFp === key.fp &&
        this.now() - r.uploadedAt < REF_REUPLOAD_MS
      )
        continue
      const id = await ops.uploadImage(this.d.store.refPath(job.id, r), r.mime)
      await this.d.store.setRefUpload(job.id, r.sha256, id, this.now(), key.fp)
    }
  }

  async plan(jobId: string, req: ChunkRequest): Promise<ChunkPlan> {
    return (await this.planFull(jobId, req)).plan
  }

  /** The budgets and the card's part for a chunk at its most (`bound`), now. */
  private checkNow(bound: Cost): BatchCheck {
    return batchCheck(
      bound.usd,
      this.d.spend.budgets(['openai']),
      this.d.spend.snapshot(bound).card,
      this.d.spending().warnAt
    )
  }

  private async planFull(jobId: string, req: ChunkRequest): Promise<FullPlan> {
    const job = this.d.store.get(jobId)
    const k = this.d.opsFor(job)
    const ops = k.ops
    const problems: string[] = []
    const l = await this.d.store.log(jobId)
    if (l.unreadable) problems.push(LOG_UNREADABLE)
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
    const estimate = new CostSum()
    const boundSum = new CostSum()
    let bytes = 0
    if (ops)
      for (let i = 0; i < picked.length; i++) {
        if (i % BREATHE_EVERY === 0) await breathe()
        const line = this.lineOf(job, picked[i])
        hashes.push(promptHash(line.prompt))
        bytes += Buffer.byteLength(ops.line(line), 'utf8') + 1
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
        token: tokenOf(jobId, req.kind, ids, hashes, bound.usd, check)
      },
      picked,
      hashes,
      bound
    }
  }

  // ─── Sending ───────────────────────────────────────────────────────────

  /**
   * Send a chunk you OK'd on the PC (the same plan: its token). One send at a
   * time, and the job is locked from now until its batch is made (or nothing
   * was sent): no import, cancel or other send for it meanwhile.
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
    const full = await this.planFull(jobId, req)
    const plan = full.plan
    if (plan.problems.length) throw new BatchError(plan.problems[0])
    if (plan.check.blocks.length) throw new BatchError(plan.check.blocks[0].message)
    if (plan.token !== token) throw new BatchError(CHANGED)
    const k = this.d.opsFor(job)
    if (!k.ops) throw new BatchError(k.problem)
    const ops = k.ops
    // The rows you OK'd, never picked again; their prompts must still be the ones you OK'd.
    const picked = full.picked
    if (picked.some((r, i) => promptHash(this.d.store.promptOf(job, r)) !== full.hashes[i]))
      throw new BatchError(CHANGED)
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
      await l.put(c)
      this.hold(c)
      this.changed(jobId)
      await this.d.store.lock(jobId, k.key)
      // Option B: the reference images, only now (recorded and held): one
      // that can't be uploaded ends the chunk before any image is asked for.
      try {
        await this.ensureRefs(job, ops, k.key)
      } catch (err) {
        await this.notSent(job, c, REF_FAILED)
        throw new BatchError(`${REF_FAILED} (${(err as Error).message})`)
      }
      const lines = picked.map((r) => this.lineOf(job, r))
      // 2. The input file, then the upload.
      const file = this.tmpFile(jobId, `${c.id}.jsonl`)
      let fileId: string
      try {
        await this.writeLines(
          file,
          lines.map((x) => ops.line(x))
        )
        fileId = await ops.uploadInput(file)
      } catch (err) {
        await this.notSent(job, c, `The upload didn’t work: ${(err as Error).message}`)
        throw new BatchError(
          `Nothing was sent: the upload didn’t work (${(err as Error).message}).`
        )
      }
      c = { ...c, state: 'uploaded', inputFileId: fileId, submittedAt: this.now() }
      await l.put(c)
      // 3. The limits and the card's part a last time, right before the batch
      // is made (its own hold set aside, then held again in the same step).
      // Anything different from your OK: nothing is made.
      this.d.spend.release(holdKey(c.id))
      const last = this.checkNow(full.bound)
      if (last.blocks.length || checkKey(last) !== checkKey(plan.check)) {
        await this.notSent(job, c, LIMITS_CHANGED)
        throw new BatchError(
          last.blocks.length ? `${LIMITS_CHANGED} ${last.blocks[0].message}` : LIMITS_CHANGED
        )
      }
      this.hold(c)
      // 4. The batch.
      let info: BatchInfo
      try {
        info = await ops.create(
          fileId,
          { app: 'image-studio', job: jobId, chunk: c.id },
          (job.refs ?? []).length > 0
        )
      } catch (err) {
        const status = (err as { info?: { status?: number } }).info?.status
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
      await removeTemp(this.d.dataDir, file).catch(() => undefined)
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

  /** A chunk that was never created at OpenAI: nothing ran, nothing charged. */
  private async notSent(job: BatchJob, c: ChunkRecord, why: string): Promise<void> {
    const l = await this.d.store.log(job.id)
    await l.put({ ...c, state: 'not-sent', endedAt: this.now(), error: why })
    this.d.spend.release(holdKey(c.id))
    await removeTemp(this.d.dataDir, this.tmpFile(job.id, `${c.id}.jsonl`)).catch(() => undefined)
    this.changed(job.id)
  }

  /**
   * An uploaded chunk whose batch can't be found: it may have been made (and
   * be paid), so it ends as "unknown". Its recipes are never sent again by
   * Next chunk or Retry failed, and its bound stays held this month.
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
        'OpenAI didn’t answer when its batch was made, and the batch can’t be found: it may have been made, and be paid. Check your batches on OpenAI’s site; its recipes are sent again only with Send these again (they may be paid twice) or Redo selected.'
    }
    await l.put(next)
    this.d.spend.release(holdKey(c.id))
    this.holdUnknown(next)
    await removeTemp(this.d.dataDir, this.tmpFile(job.id, `${c.id}.jsonl`)).catch(() => undefined)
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
      await removeTemp(this.d.dataDir, this.tmpFile(job.id, `${c.id}.jsonl`)).catch(() => undefined)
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
      const next: ChunkRecord = {
        ...c,
        state: 'downloaded',
        remote,
        endedAt: info.endedAt ?? this.now()
      }
      await l.put(next)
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

/** The OK's token: the recipes, each prompt's hash, the bound, the budgets and the card's part. */
function tokenOf(
  jobId: string,
  kind: string,
  ids: string[],
  hashes: string[],
  bound: number,
  check: BatchCheck
): string {
  const h = createHash('sha256').update(
    `${jobId}\u0000${kind}\u0000${bound.toFixed(6)}\u0000${checkKey(check)}\u0000`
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
