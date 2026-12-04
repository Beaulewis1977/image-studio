// Sending batch chunks and following them (Phase 15). The money rules:
//  - a chunk is written to the job's log (synced) before anything goes to
//    OpenAI, and after each step; its most-it-can-cost is held from then
//    until it's settled (batch lane: never the daily cap);
//  - a recipe in an open chunk is never put in another one;
//  - after a restart: a chunk never uploaded is "not sent"; one uploaded but
//    with no batch id is looked up by its metadata (found: followed; not
//    found 10 minutes after the attempt: not sent); a submitted one is
//    checked again;
//  - a batch OpenAI refused (failed validation) never ran: nothing charged.
// One chunk is sent at a time (app-wide), and one chunk is open per job.

import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rm, stat, statfs } from 'node:fs/promises'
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
  type BatchRecipe,
  type ChunkPlan,
  type ChunkRequest
} from '@shared/batch'
import { batchCheck } from '@shared/gate'
import { addCosts } from '@shared/pricing'
import type { Cost } from '@shared/providers/types'
import type { SpendingSettings } from '@shared/types'
import { log } from '../core/logger'
import { assertRealInside } from '../core/safe-paths'
import type { SpendLedger } from '../chat/spend'
import type { BatchImageLine, BatchInfo, ImageBatchOps } from '../providers/types'
import { OPEN_STATES, type ChunkRecord, type ChunkRemote } from './log'
import { BatchError, promptHash, type BatchStore } from './store'

export interface BatchDeps {
  store: BatchStore
  spend: SpendLedger
  /** OpenAI's batch operations (null: no key). */
  ops: () => ImageBatchOps | null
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

export class BatchService {
  private sending: Promise<unknown> = Promise.resolve()
  private busy = new Set<string>()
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

  /** At start: chunks never uploaded are not sent; every other open chunk's bound is held again. */
  async resume(): Promise<void> {
    for (const job of this.d.store.list()) {
      const l = await this.d.store.log(job.id)
      for (const c of l.openChunks()) {
        if (c.state === 'preparing') {
          await this.notSent(
            job,
            c,
            'The app closed before the chunk was uploaded: nothing was sent.'
          )
          continue
        }
        this.d.spend.reserve(holdKey(c.id), c.bound, { openai: c.bound }, false, true)
      }
    }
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

  /** Any chunk open in any job (a backup's import waits for none). */
  async anyOpen(): Promise<boolean> {
    for (const job of this.d.store.list())
      if ((await this.d.store.log(job.id)).openChunks().length) return true
    return false
  }

  // ─── Planning ──────────────────────────────────────────────────────────

  private async pick(job: BatchJob, req: ChunkRequest): Promise<BatchRecipe[]> {
    const l = await this.d.store.log(job.id)
    const { list, byKey } = await this.d.store.recipesOf(job.id)
    const limit = Math.min(MAX_CHUNK, Math.max(1, Math.floor(req.size ?? MAX_CHUNK)))
    if (req.kind === 'redo') {
      const out: BatchRecipe[] = []
      const seen = new Set<string>()
      for (const id of req.ids ?? []) {
        const r = byKey.get(idKey(id))
        if (!r || seen.has(idKey(id))) continue
        const s = l.statusOf(r.id)
        if (s !== 'done' && s !== 'failed') continue
        seen.add(idKey(id))
        out.push(r)
        if (out.length >= MAX_CHUNK) break
      }
      return out
    }
    const want = req.kind === 'next' ? 'unsent' : 'failed'
    const out: BatchRecipe[] = []
    for (const r of list) {
      if (l.statusOf(r.id) !== want) continue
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

  /** Option B: each reference image uploaded (again when its upload is 25 days old). Free. */
  private async ensureRefs(job: BatchJob, ops: ImageBatchOps): Promise<void> {
    for (const r of job.refs ?? []) {
      if (r.fileId && r.uploadedAt && this.now() - r.uploadedAt < REF_REUPLOAD_MS) continue
      const id = await ops.uploadImage(this.d.store.refPath(job.id, r), r.mime)
      await this.d.store.setRefUpload(job.id, r.sha256, id, this.now())
    }
  }

  async plan(jobId: string, req: ChunkRequest): Promise<ChunkPlan> {
    const job = this.d.store.get(jobId)
    const ops = this.d.ops()
    const problems: string[] = []
    const l = await this.d.store.log(jobId)
    const open = l.openChunks()[0]
    if (open) problems.push(`Chunk ${open.seq} isn’t finished yet: one chunk at a time per job.`)
    if (!ops) problems.push('Add your OpenAI API key in Settings → Providers & accounts.')
    const frozen = this.d.frozen?.()
    if (frozen) problems.push(frozen)
    const bad = templateProblem(job.template)
    if (bad) problems.push(bad)
    if (!job.csv) problems.push('Import a CSV first.')
    const picked = await this.pick(job, req)
    if (!picked.length)
      problems.push(
        req.kind === 'next'
          ? 'Every recipe has been sent.'
          : req.kind === 'retry'
            ? 'No failed recipes.'
            : 'Select recipes that have an image or failed.'
      )
    let estimate: Cost = { lines: [], usd: 0, unknown: false }
    let bound: Cost = { lines: [], usd: 0, unknown: false }
    let bytes = 0
    if (ops)
      for (const r of picked) {
        const line = this.lineOf(job, r)
        bytes += Buffer.byteLength(ops.line(line), 'utf8') + 1
        const e = ops.estimate(line)
        if (!e) {
          problems.push('This model’s price isn’t known for a batch.')
          break
        }
        estimate = addCosts(estimate, ops.price(e.estimate))
        bound = addCosts(bound, ops.price(e.bound))
      }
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
    const s = this.d.spending()
    const snap = this.d.spend.snapshot(bound)
    const check = batchCheck(bound.usd, this.d.spend.budgets(['openai']), snap.card, s.warnAt)
    const ids = picked.map((r) => r.id)
    return {
      jobId,
      kind: req.kind,
      count: picked.length,
      firstIds: ids.slice(0, 5),
      estimateUsd: estimate.usd,
      boundUsd: bound.usd,
      inputBytes: bytes,
      check,
      problems,
      token: tokenOf(jobId, req.kind, ids, bound.usd)
    }
  }

  // ─── Sending ───────────────────────────────────────────────────────────

  /** Send a chunk you OK'd on the PC (the same plan: its token). One send at a time. */
  send(jobId: string, req: ChunkRequest, token: string): Promise<ChunkRecord> {
    const run = this.sending.then(() => this.sendNow(jobId, req, token))
    this.sending = run.catch(() => undefined)
    return run
  }

  private async sendNow(jobId: string, req: ChunkRequest, token: string): Promise<ChunkRecord> {
    const job = this.d.store.get(jobId)
    const plan = await this.plan(jobId, req)
    if (plan.problems.length) throw new BatchError(plan.problems[0])
    if (plan.check.blocks.length) throw new BatchError(plan.check.blocks[0].message)
    if (plan.token !== token)
      throw new BatchError('The chunk changed since its estimate. Look at the estimate again.')
    const ops = this.d.ops()
    if (!ops) throw new BatchError('Add your OpenAI API key in Settings → Providers & accounts.')
    try {
      await this.ensureRefs(job, ops)
    } catch (err) {
      throw new BatchError(
        `Nothing was sent: a reference image couldn’t be uploaded (${(err as Error).message}).`
      )
    }
    const picked = await this.pick(job, req)
    const lines = picked.map((r) => this.lineOf(job, r))
    const l = await this.d.store.log(jobId)
    let c: ChunkRecord = {
      id: randomUUID(),
      jobId,
      seq: l.nextSeq(),
      kind: req.kind,
      ids: picked.map((r) => r.id),
      hashes: lines.map((x) => promptHash(x.prompt)),
      estimate: plan.estimateUsd,
      bound: plan.boundUsd,
      state: 'preparing',
      createdAt: this.now()
    }
    this.busy.add(c.id)
    try {
      // 1. On disk before anything else.
      await l.put(c)
      // 2. The limits once more, then the hold, in one step (nothing can come between).
      const again = batchCheck(
        c.bound,
        this.d.spend.budgets(['openai']),
        plan.check.card,
        this.d.spending().warnAt
      )
      if (again.blocks.length) {
        await this.notSent(job, c, 'Your limits changed; ask again.')
        throw new BatchError(`Your limits changed; ask again. ${again.blocks[0].message}`)
      }
      this.d.spend.reserve(holdKey(c.id), c.bound, { openai: c.bound }, false, true)
      this.changed(jobId)
      await this.d.store.lock(jobId)
      // 3. The input file, then the upload.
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
        await this.findUploaded(job, c).catch(() => undefined)
        return l.chunk(c.id) ?? c
      }
      c = { ...c, state: 'submitted', batchId: info.id, remote: remoteOf(info) }
      await l.put(c)
      await rm(file, { force: true }).catch(() => undefined)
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
    await rm(this.tmpFile(job.id, `${c.id}.jsonl`), { force: true }).catch(() => undefined)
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
    if (c.state === 'uploaded') return this.findUploaded(job, c)
    if (c.state === 'submitted') return this.check(job, c)
    if (c.state === 'downloaded' && this.d.results) return this.d.results(job, c)
  }

  /** An uploaded chunk with no batch id: find its batch by metadata, or call it not sent. */
  private async findUploaded(job: BatchJob, c: ChunkRecord): Promise<void> {
    const ops = this.d.ops()
    if (!ops) return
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
      await rm(this.tmpFile(job.id, `${c.id}.jsonl`), { force: true }).catch(() => undefined)
      this.changed(job.id)
      return
    }
    if (this.now() - (c.submittedAt ?? c.createdAt) > NOT_FOUND_AFTER_MS)
      await this.notSent(job, c, 'OpenAI has no batch for this chunk: it was never created.')
  }

  /** A submitted chunk: what OpenAI says now. */
  private async check(job: BatchJob, c: ChunkRecord): Promise<void> {
    const ops = this.d.ops()
    if (!ops || !c.batchId) return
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
  async cancel(jobId: string, chunkId: string): Promise<ChunkRecord> {
    const job = this.d.store.get(jobId)
    const l = await this.d.store.log(jobId)
    const c = l.chunk(chunkId)
    if (!c || !OPEN_STATES.has(c.state)) throw new BatchError('That chunk isn’t at OpenAI.')
    if (c.state !== 'submitted' || !c.batchId)
      throw new BatchError(
        'This chunk can’t be cancelled yet: its batch isn’t known. Try again in a minute.'
      )
    const ops = this.d.ops()
    if (!ops) throw new BatchError('Add your OpenAI API key in Settings → Providers & accounts.')
    const info = await ops.cancel(c.batchId)
    const next = { ...c, remote: remoteOf(info) }
    await l.put(next)
    this.changed(job.id)
    return next
  }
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

function tokenOf(jobId: string, kind: string, ids: string[], bound: number): string {
  return createHash('sha256')
    .update(`${jobId}\u0000${kind}\u0000${bound.toFixed(6)}\u0000${ids.join('\u0000')}`)
    .digest('hex')
    .slice(0, 24)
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
