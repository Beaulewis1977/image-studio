// A finished chunk's results (Phase 15): OpenAI's output and error files are
// downloaded into the data folder (streamed), read a line at a time (never a
// whole file in memory), and every image is saved as masters\<id>.jpg and
// logged before the next line. Then the chunk is settled and results.csv is
// written again. Safe to run again after a crash: a recipe already saved for
// this chunk is skipped, and a master already there with the same bytes is
// just logged.
//
// Never over a file: a master's name taken by a file the app didn't write
// sends the paid image to clashes\. Redo moves the old master (and its WebP
// copies) into replaced\<date>\ just before the new one is written. Nothing
// of yours is ever deleted; the app's own temporary files are.

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, win32 } from 'node:path'
import { BATCH_HEIGHT, BATCH_WIDTH, idKey, type BatchJob } from '@shared/batch'
import { uniqueName } from '@shared/naming'
import type { Cost } from '@shared/providers/types'
import { writeFileAtomic } from '../core/json-store'
import { moveNoOverwrite, writeNewFile } from '../core/file-moves'
import { log } from '../core/logger'
import { assertRealInside } from '../core/safe-paths'
import { imageSize } from '../chat/image-store'
import type { SpendLedger } from '../chat/spend'
import { runFfmpeg, type FfmpegExe } from '../media/ffmpeg-run'
import type { BatchResult, ImageBatchOps } from '../providers/types'
import type { ChunkRecord, FailEvent, ImgEvent } from './log'
import { holdKey } from './service'
import type { BatchStore } from './store'

/** The longest results line read (an image is ~1–2 MB as base64). */
export const MAX_LINE_BYTES = 64 * 1024 * 1024

export const WEBP = { width: 1200, height: 900, quality: 86 }

export const RESULTS_HEADER = [
  'recipe_id',
  'master_file',
  'webp_file',
  'webp_large_file',
  'status',
  'cost_usd',
  'error',
  'batch_id'
]

export interface ResultsDeps {
  store: BatchStore
  spend: SpendLedger
  ops: () => ImageBatchOps | null
  dataDir: string
  /** The app's ffmpeg, for WebP copies (null: not set up). */
  ffmpeg?: () => Promise<FfmpegExe | null>
  now?: () => number
  changed?: (jobId: string) => void
  /** After a chunk is saved (the final check). */
  saved?: (job: BatchJob) => Promise<void>
}

/** Read a file's lines one at a time (each at most `max` bytes), waiting for each. */
export async function readLines(
  path: string,
  onLine: (line: string) => Promise<void>,
  max = MAX_LINE_BYTES
): Promise<void> {
  const stream = createReadStream(path, { highWaterMark: 1024 * 1024 })
  let parts: Buffer[] = []
  let size = 0
  const emit = async (): Promise<void> => {
    const line = Buffer.concat(parts).toString('utf8')
    parts = []
    size = 0
    if (line.trim()) await onLine(line)
  }
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      let start = 0
      for (;;) {
        const nl = chunk.indexOf(0x0a, start)
        const piece = chunk.subarray(start, nl < 0 ? chunk.length : nl)
        size += piece.length
        if (size > max) throw new Error('A results line is too long to read.')
        parts.push(piece)
        if (nl < 0) break
        await emit()
        start = nl + 1
      }
    }
    if (size > 0) await emit()
  } finally {
    stream.destroy()
  }
}

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')

/** The file type by its first bytes: jpg (expected), png or webp. */
function extOf(b: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'png'
  if (
    b.length > 12 &&
    b.toString('latin1', 0, 4) === 'RIFF' &&
    b.toString('latin1', 8, 12) === 'WEBP'
  )
    return 'webp'
  return null
}

/** A file's path in the job folder, as results.csv shows it (masters\RS-1.jpg). */
const rel = (...parts: string[]): string => win32.join(...parts)

function csvField(v: string | number | undefined): string {
  const s = v === undefined ? '' : String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function csvLine(fields: (string | number | undefined)[]): string {
  return fields.map(csvField).join(',') + '\r\n'
}

function dayStamp(t: number): string {
  const d = new Date(t)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export class BatchResults {
  /** results.csv couldn't be written (open in another program?), by job. */
  readonly csvProblems = new Map<string, string>()

  constructor(private readonly d: ResultsDeps) {}

  private now(): number {
    return (this.d.now ?? Date.now)()
  }

  private tmp(job: BatchJob, name: string): string {
    return join(this.d.store.jobDir(job.id), 'tmp', name)
  }

  /** Download (if needed), save every image, settle the chunk. */
  async process(job: BatchJob, c: ChunkRecord): Promise<void> {
    const ops = this.d.ops()
    if (!ops) return
    const l = await this.d.store.log(job.id)
    const files: string[] = []
    let gone = false
    for (const [kind, id] of [
      ['out', c.remote?.outputFileId],
      ['err', c.remote?.errorFileId]
    ] as const) {
      if (!id) continue
      const path = this.tmp(job, `${c.id}-${kind}.jsonl`)
      if (!(await stat(path).catch(() => null))) {
        const part = `${path}.part`
        await assertRealInside(part, [this.d.dataDir])
        await mkdir(dirname(part), { recursive: true })
        await rm(part, { force: true })
        try {
          await ops.download(id, part)
        } catch (err) {
          // OpenAI no longer has it (past its 30 days): those recipes are failed.
          if ((err as { info?: { status?: number } }).info?.status === 404) {
            gone = true
            await rm(part, { force: true })
            continue
          }
          throw err
        }
        await rename(part, path)
      }
      files.push(path)
    }
    const want = new Map(c.ids.map((id, i) => [idKey(id), { id, hash: c.hashes[i] ?? '' }]))
    const handled = new Set<string>()
    for (const id of c.ids) if (l.outcomeOf(id)?.chunk === c.id) handled.add(idKey(id))
    const share = c.ids.length ? c.bound / c.ids.length : 0
    for (const path of files)
      await readLines(path, async (text) => {
        const res = ops.parseResult(text, job.model)
        if (!res) return
        const w = want.get(idKey(res.customId))
        if (!w || handled.has(idKey(w.id))) return
        handled.add(idKey(w.id))
        await this.one(job, c, w.id, w.hash, res, share)
      })
    // Recipes with no line in either file.
    for (const w of want.values()) {
      if (handled.has(idKey(w.id))) continue
      await this.failed(job, c, {
        t: 'fail',
        id: w.id,
        chunk: c.id,
        batchId: c.batchId,
        code: gone ? 'results_gone' : 'missing',
        message: gone
          ? 'OpenAI deleted the results before they were saved.'
          : 'No result came back for it.',
        at: this.now()
      })
    }
    await this.settle(job, c)
    for (const path of files) await rm(path, { force: true }).catch(() => undefined)
    await this.writeCsv(job)
    this.d.changed?.(job.id)
    await this.d
      .saved?.(job)
      .catch((err: unknown) => log.warn(`Batch check of “${job.name}”: ${(err as Error).message}`))
  }

  private async one(
    job: BatchJob,
    c: ChunkRecord,
    id: string,
    hash: string,
    res: BatchResult,
    share: number
  ): Promise<void> {
    if (!res.ok) {
      await this.failed(job, c, {
        t: 'fail',
        id,
        chunk: c.id,
        batchId: c.batchId,
        code: res.code,
        message: res.message,
        ...(res.cost && res.cost.usd > 0 ? { cost: res.cost.usd } : {}),
        at: this.now()
      })
      return
    }
    // An image with no usage reported counts its share of the chunk's bound.
    const cost = res.cost.usd > 0 ? res.cost.usd : share
    const img = await this.save(job, c, id, hash, res.image, cost)
    const l = await this.d.store.log(job.id)
    await l.append([img])
    await this.appendCsv(job, [
      id,
      img.master,
      img.webp,
      img.webpLarge,
      'done',
      img.cost.toFixed(6),
      img.webpError,
      c.batchId
    ])
  }

  private async failed(job: BatchJob, c: ChunkRecord, f: FailEvent): Promise<void> {
    const l = await this.d.store.log(job.id)
    await l.append([f])
    await this.appendCsv(job, [
      f.id,
      '',
      '',
      '',
      'failed',
      (f.cost ?? 0).toFixed(6),
      f.message,
      c.batchId
    ])
  }

  /** Save one image (never over a file), then its WebP copies. */
  private async save(
    job: BatchJob,
    c: ChunkRecord,
    id: string,
    hash: string,
    bytes: Buffer,
    cost: number
  ): Promise<ImgEvent> {
    const l = await this.d.store.log(job.id)
    const prev = l.outcomeOf(id)
    const before = prev?.t === 'img' && prev.chunk !== c.id ? prev : null
    const ext = extOf(bytes) ?? 'jpg'
    const sum = sha256(bytes)
    const size = imageSize(bytes) ?? { width: 0, height: 0 }
    const name = `${id}.${ext}`
    let master = rel('masters', name)
    let clash = false
    const target = join(job.folder, 'masters', name)
    await mkdir(dirname(target), { recursive: true })
    const there = await readFile(target).catch(() => null)
    let write = true
    if (there) {
      const thereSum = sha256(there)
      // The old master (Redo) first, then this image saved before a crash.
      if (before && before.master === master && thereSum === before.sha256)
        await this.replace(job, before)
      else if (thereSum === sum) write = false
      else clash = true
    } else if (before) await this.replace(job, before)
    if (write && !clash) {
      try {
        await writeNewFile(target, bytes)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
        clash = true
      }
    }
    if (clash) {
      const dir = join(job.folder, 'clashes')
      await mkdir(dir, { recursive: true })
      const taken = new Set((await readdir(dir)).map((n) => n.toLowerCase()))
      const free = uniqueName(id, ext, (n) => taken.has(n.toLowerCase()))
      await writeNewFile(join(dir, free), bytes)
      master = rel('clashes', free)
    }
    const img: ImgEvent = {
      t: 'img',
      id,
      chunk: c.id,
      batchId: c.batchId ?? '',
      hash,
      master,
      ...(clash ? { clash: true } : {}),
      width: size.width,
      height: size.height,
      bytes: bytes.length,
      sha256: sum,
      cost,
      at: this.now()
    }
    if (job.webp && !clash)
      Object.assign(img, await this.webps(job, id, join(job.folder, master), size, !write))
    return img
  }

  /** Redo: the old master and its WebP copies move into replaced\<date>\ (never deleted). */
  private async replace(job: BatchJob, before: ImgEvent): Promise<void> {
    const day = join(job.folder, 'replaced', dayStamp(this.now()))
    for (const file of [before.master, before.webp, before.webpLarge]) {
      if (!file) continue
      const from = join(job.folder, file)
      if (!(await stat(from).catch(() => null))) continue
      const dir = join(day, dirname(file))
      await mkdir(dir, { recursive: true })
      const taken = new Set((await readdir(dir)).map((n) => n.toLowerCase()))
      const dot = basename(file).lastIndexOf('.')
      const free = uniqueName(basename(file).slice(0, dot), basename(file).slice(dot + 1), (n) =>
        taken.has(n.toLowerCase())
      )
      await moveNoOverwrite(from, join(dir, free))
    }
  }

  /** WebP copies with the app's ffmpeg (free, on this PC). A failure is noted, the master stays. */
  private async webps(
    job: BatchJob,
    id: string,
    master: string,
    size: { width: number; height: number },
    /** The master was saved before a crash: copies already there are its own. */
    again: boolean
  ): Promise<Partial<ImgEvent>> {
    const exe = await this.d.ffmpeg?.().catch(() => null)
    if (!exe) return { webpError: 'No WebP copies: set up ffmpeg in Settings → Video & animation.' }
    const out: Partial<ImgEvent> = {}
    const sizes: ['webp' | 'webpLarge', string, number, number][] = [
      ['webp', 'web', WEBP.width, WEBP.height]
    ]
    if (job.webpLarge) sizes.push(['webpLarge', 'web-large', BATCH_WIDTH, BATCH_HEIGHT])
    for (const [key, folder, w, h] of sizes) {
      try {
        const dir = join(job.folder, folder)
        await mkdir(dir, { recursive: true })
        const final = join(dir, `${id}.webp`)
        if (await stat(final).catch(() => null)) {
          if (!again) throw new Error(`${folder}\\${id}.webp is already there`)
          out[key] = rel(folder, `${id}.webp`)
          continue
        }
        const tmp = this.tmp(job, `${id}-${folder}-${Date.now()}.webp`)
        await assertRealInside(tmp, [this.d.dataDir])
        await mkdir(dirname(tmp), { recursive: true })
        const r = await runFfmpeg(exe, webpArgs(master, size, w, h, tmp), {
          cwd: dirname(tmp),
          timeoutMs: 120_000
        })
        if (r.code !== 0) throw new Error(r.stderr.trim().split('\n').at(-1) || 'ffmpeg failed')
        await moveNoOverwrite(tmp, final)
        out[key] = rel(folder, `${id}.webp`)
      } catch (err) {
        out.webpError = `WebP: ${(err as Error).message}`
      }
    }
    return out
  }

  /** The chunk's cost: the larger of its images' own and the batch's usage totals. */
  private async settle(job: BatchJob, c: ChunkRecord): Promise<void> {
    const ops = this.d.ops()
    const l = await this.d.store.log(job.id)
    let sum = 0
    for (const id of c.ids) {
      const o = l.outcomeOf(id)
      if (o?.chunk === c.id) sum += o.cost ?? 0
    }
    const usage = c.remote?.usage
    const fromUsage = usage && ops ? ops.usageBound(job.model, usage) : 0
    const usd = Math.max(sum, Number.isFinite(fromUsage) ? fromUsage : 0)
    const cost: Cost = {
      lines: [
        {
          category: 'image',
          model: { provider: 'openai', model: job.model },
          unit: 'image_output_token',
          quantity: c.ids.length,
          usd
        }
      ],
      usd,
      unknown: false
    }
    await this.d.spend.add(
      cost,
      { openai: usd },
      `batch:${job.id}`,
      c.id,
      holdKey(c.id),
      this.now(),
      true
    )
    this.d.spend.release(holdKey(c.id))
    await l.put({ ...c, state: 'done', cost: usd, endedAt: c.endedAt ?? this.now() })
  }

  // ─── results.csv ───────────────────────────────────────────────────────

  private csvPath(job: BatchJob): string {
    return join(job.folder, 'results.csv')
  }

  private async appendCsv(job: BatchJob, fields: (string | number | undefined)[]): Promise<void> {
    const path = this.csvPath(job)
    try {
      const head = (await stat(path).catch(() => null)) ? '' : csvLine(RESULTS_HEADER)
      await appendFile(path, head + csvLine(fields), 'utf8')
    } catch (err) {
      this.csvProblems.set(job.id, csvProblem(err))
    }
  }

  /** results.csv again, one row per recipe in the CSV's order (then those not in it). */
  async writeCsv(job: BatchJob): Promise<void> {
    const l = await this.d.store.log(job.id)
    const { list, byKey } = await this.d.store.recipesOf(job.id)
    const out: string[] = [csvLine(RESULTS_HEADER)]
    const row = (id: string): string => {
      const o = l.outcomeOf(id)
      const status = l.statusOf(id)
      const word = status === 'unsent' ? 'not_sent' : status
      if (o?.t === 'img' && status === 'done')
        return csvLine([
          id,
          o.master,
          o.webp,
          o.webpLarge,
          word,
          o.cost.toFixed(6),
          o.webpError,
          o.batchId
        ])
      if (o?.t === 'fail' && status === 'failed')
        return csvLine([id, '', '', '', word, (o.cost ?? 0).toFixed(6), o.message, o.batchId])
      return csvLine([id, '', '', '', word, '', '', ''])
    }
    for (const r of list) out.push(row(r.id))
    for (const o of l.outcomes()) if (!byKey.has(idKey(o.id))) out.push(row(o.id))
    try {
      await writeFileAtomic(this.csvPath(job), out.join(''), [job.folder])
      this.csvProblems.delete(job.id)
    } catch (err) {
      this.csvProblems.set(job.id, csvProblem(err))
    }
  }
}

function csvProblem(err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code
  return code === 'EBUSY' || code === 'EPERM'
    ? 'results.csv is open in another program: it’s written again when you close it (after the next chunk, or with Write results.csv).'
    : `results.csv couldn’t be written: ${(err as Error).message}`
}

/**
 * ffmpeg's fixed arguments for one WebP copy: centre-cropped to 4:3 only if
 * the master isn't, scaled with Lanczos when the size differs, libwebp at
 * quality 86. Every value is the app's own (no text from you or the model).
 */
export function webpArgs(
  input: string,
  size: { width: number; height: number },
  w: number,
  h: number,
  out: string
): string[] {
  const filters: string[] = []
  const { width, height } = size
  if (width > 0 && height > 0 && width * h !== height * w) {
    const cw = Math.min(width, Math.floor((height * w) / h / 2) * 2)
    const ch = Math.min(height, Math.floor((width * h) / w / 2) * 2)
    filters.push(`crop=${cw}:${ch}`)
  }
  if (width !== w || height !== h) filters.push(`scale=${w}:${h}:flags=lanczos`)
  return [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostats',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    'jpeg_pipe',
    '-i',
    input,
    ...(filters.length ? ['-vf', filters.join(',')] : []),
    '-frames:v',
    '1',
    '-c:v',
    'libwebp',
    '-lossless',
    '0',
    '-q:v',
    String(WEBP.quality),
    '-n',
    out
  ]
}
