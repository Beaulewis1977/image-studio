// Batch jobs (Phase 15): each has a name, its own folder inside the main
// folder (Settings → Batch), an imported CSV and its settings. The app's own
// records are in <data>\batch\: jobs.json (every job), and per job
// recipes.ndjson (the last import) and log.ndjson (chunks and images).
// Nothing here goes to the network.

import { createHash, randomUUID } from 'node:crypto'
import { writeFileAtomic } from '../core/json-store'
import { imageSize } from '../chat/image-store'
import { mkdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { JsonStore } from '../core/json-store'
import { readNdjson, writeNdjson } from '../core/ndjson'
import {
  BATCH_COLUMNS,
  BATCH_MODELS,
  BATCH_QUALITIES,
  DEFAULT_JOB_SETTINGS,
  LOCKED_SETTINGS,
  MAX_PROMPT_CHARS,
  MAX_REFS,
  ROW_PAGE,
  fillPrompt,
  idKey,
  idProblem,
  jobNameProblem,
  templateProblem,
  type BatchColumn,
  type BatchJob,
  type BatchJobSettings,
  type BatchRecipe,
  type BatchRef,
  type BatchRow,
  type ColumnMap,
  type ImportProblem,
  type ImportResult,
  type RowFilter,
  type RowsPage,
  type RowStatus
} from '../../shared/batch'
import { CsvError, readCsv } from './csv'
import { JobLog } from './log'

export class BatchError extends Error {}

/** At most this many problem rows are listed (the count says how many there are). */
export const MAX_LISTED_PROBLEMS = 2_000

export interface CsvHeader {
  headers: string[]
  /** Each column matched to a header with the same name (ignoring case, spaces and dashes). */
  suggested: Partial<ColumnMap>
}

interface JobsFile {
  jobs: BatchJob[]
}

/** A recipe's prompt hash (what "changed since its image" compares). */
export function promptHash(prompt: string): string {
  return createHash('sha256').update(prompt, 'utf8').digest('hex').slice(0, 32)
}

const norm = (h: string): string =>
  h
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')

export class BatchStore {
  private file: JsonStore<JobsFile>
  /** The recipes of the jobs used lately (a big import is ~50 MB in memory). */
  private recipes = new Map<string, { list: BatchRecipe[]; byKey: Map<string, BatchRecipe> }>()
  private logs = new Map<string, JobLog>()
  /** Prompt hashes, by job, for its current template and style. */
  private hashes = new Map<string, { key: string; byKey: Map<string, string> }>()

  constructor(
    private readonly dataDir: string,
    /** Settings → Batch → main folder (null: not chosen yet). */
    private readonly mainFolder: () => string | null
  ) {
    this.file = new JsonStore<JobsFile>(join(this.dir(), 'jobs.json'), [dataDir], () => ({
      jobs: []
    }))
  }

  dir(): string {
    return join(this.dataDir, 'batch')
  }

  jobDir(id: string): string {
    return join(this.dir(), id)
  }

  async load(): Promise<void> {
    await this.file.load()
    const jobs = Array.isArray(this.file.value.jobs) ? this.file.value.jobs : []
    // Jobs from before option B have no reference images.
    this.file.value.jobs = jobs
      .filter((j) => j && typeof j.id === 'string')
      .map((j) => ({ ...j, refs: Array.isArray(j.refs) ? j.refs : [] }))
    for (const j of this.file.value.jobs) await this.log(j.id)
  }

  list(): BatchJob[] {
    return [...this.file.value.jobs].sort((a, b) => b.createdAt - a.createdAt)
  }

  get(id: string): BatchJob {
    const j = this.file.value.jobs.find((x) => x.id === id)
    if (!j) throw new BatchError('That job isn’t there any more.')
    return j
  }

  /** The job's log (loaded once). */
  async log(id: string): Promise<JobLog> {
    let l = this.logs.get(id)
    if (!l) {
      l = new JobLog(join(this.jobDir(id), 'log.ndjson'), () => [this.dataDir])
      await l.load()
      this.logs.set(id, l)
    }
    return l
  }

  /**
   * A new job: its folder <main folder>\<name> is made, never an existing one
   * (a folder of that name already there refuses it).
   */
  async create(name: string): Promise<BatchJob> {
    const bad = jobNameProblem(name)
    if (bad) throw new BatchError(bad)
    const main = this.mainFolder()
    if (!main) throw new BatchError('Choose the main folder in Settings → Batch first.')
    const st = await stat(main).catch(() => null)
    if (!st?.isDirectory())
      throw new BatchError('The main folder isn’t there. Choose it again in Settings → Batch.')
    if (this.file.value.jobs.some((j) => j.name.toLowerCase() === name.toLowerCase()))
      throw new BatchError(`There’s already a job named “${name}”.`)
    const folder = join(main, name)
    try {
      // Not recursive: an existing folder of that name is refused (EEXIST).
      await mkdir(folder)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST')
        throw new BatchError(
          `A folder named “${name}” is already in the main folder. Pick another name.`
        )
      throw new BatchError(`Couldn’t make the job’s folder: ${(err as Error).message}`)
    }
    const job: BatchJob = {
      ...DEFAULT_JOB_SETTINGS,
      id: randomUUID(),
      name,
      folder,
      createdAt: Date.now(),
      locked: false,
      csv: null
    }
    this.file.value.jobs.push(job)
    await this.file.flush()
    return job
  }

  /** Change a job's settings (style, template, model and quality only until its first chunk). */
  async update(id: string, patch: Partial<BatchJobSettings>): Promise<BatchJob> {
    const job = this.get(id)
    const keys = Object.keys(patch) as (keyof BatchJobSettings)[]
    if (job.locked && keys.some((k) => LOCKED_SETTINGS.includes(k) && patch[k] !== job[k]))
      throw new BatchError(
        'This job’s style, template, model and quality are fixed after its first chunk. Make a new job to change them.'
      )
    const next = { ...job }
    for (const k of keys) {
      if (!(k in DEFAULT_JOB_SETTINGS)) continue
      ;(next as Record<string, unknown>)[k] = patch[k]
    }
    if (!BATCH_MODELS.some((m) => m.id === next.model))
      throw new BatchError('That model can’t be used in a batch.')
    if (!BATCH_QUALITIES.includes(next.quality)) throw new BatchError('Quality is Low or Medium.')
    if (!Array.isArray(next.refs) || next.refs.length > MAX_REFS)
      throw new BatchError(`At most ${MAX_REFS} reference images.`)
    if (typeof next.style !== 'string' || next.style.length > 8_000)
      throw new BatchError('The style text is longer than 8,000 characters.')
    const t = templateProblem(next.template)
    if (t) throw new BatchError(t)
    next.webp = !!next.webp
    next.webpLarge = !!next.webp && !!next.webpLarge
    Object.assign(job, next)
    this.hashes.delete(id)
    await this.file.flush()
    return job
  }

  // ─── Reference images (option B) ───────────────────────────────────────

  /** Where a job keeps its copy of a reference image (the data folder). */
  refPath(jobId: string, r: BatchRef): string {
    const ext = r.mime === 'image/png' ? 'png' : r.mime === 'image/webp' ? 'webp' : 'jpg'
    return join(this.jobDir(jobId), 'refs', `${r.sha256}.${ext}`)
  }

  /** Copy an image into the job (option B); its record (not uploaded yet). */
  async saveRef(jobId: string, bytes: Uint8Array, mime: string, name: string): Promise<BatchRef> {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime))
      throw new BatchError('A reference image must be a PNG, JPEG or WebP.')
    const size = imageSize(bytes)
    if (!size) throw new BatchError('That reference image can’t be read.')
    const r: BatchRef = {
      sha256: createHash('sha256').update(bytes).digest('hex'),
      name: name.slice(0, 200),
      mime,
      width: size.width,
      height: size.height
    }
    await writeFileAtomic(this.refPath(jobId, r), bytes, [this.dataDir])
    return r
  }

  /** Record a reference image's upload (allowed after the first chunk: the image is the same). */
  async setRefUpload(jobId: string, sha256: string, fileId: string, at: number): Promise<void> {
    const job = this.get(jobId)
    job.refs = job.refs.map((r) => (r.sha256 === sha256 ? { ...r, fileId, uploadedAt: at } : r))
    await this.file.flush()
  }

  /** Mark a job's settings as fixed (its first chunk is being sent). */
  async lock(id: string): Promise<void> {
    const job = this.get(id)
    if (job.locked) return
    job.locked = true
    await this.file.flush()
  }

  // ─── CSV ───────────────────────────────────────────────────────────────

  async readHeader(path: string): Promise<CsvHeader> {
    let headers: string[] | null = null
    try {
      await readCsv(path, (fields) => {
        headers = fields.map((f) => f.trim())
        return false
      })
    } catch (err) {
      throw new BatchError(
        err instanceof CsvError ? err.message : `Couldn’t read the CSV: ${(err as Error).message}`
      )
    }
    if (!headers) throw new BatchError('The CSV is empty.')
    const hs: string[] = headers
    const suggested: Partial<ColumnMap> = {}
    for (const col of BATCH_COLUMNS) {
      const h = hs.find((x) => norm(x) === col)
      if (h !== undefined) suggested[col] = h
    }
    return { headers: hs, suggested }
  }

  /**
   * Import a CSV into a job, replacing its recipe list. Refused (nothing
   * changes) when any ID is empty, a duplicate (ignoring case) or not safe as
   * a file name, with the rows listed.
   */
  async import(id: string, path: string, columns: ColumnMap): Promise<ImportResult> {
    const job = this.get(id)
    if (await this.hasOpenChunk(id))
      throw new BatchError('Wait until the chunk at OpenAI is finished before importing a new CSV.')
    const head: { index: Record<BatchColumn, number> | null } = { index: null }
    const list: BatchRecipe[] = []
    const problems: ImportProblem[] = []
    let total = 0
    const seen = new Map<string, number>()
    const problem = (p: ImportProblem): void => {
      total++
      if (problems.length < MAX_LISTED_PROBLEMS) problems.push(p)
    }
    try {
      await readCsv(path, (fields) => {
        if (!head.index) {
          const hs = fields.map((f) => f.trim())
          const ix = {} as Record<BatchColumn, number>
          for (const col of BATCH_COLUMNS) {
            const at = hs.indexOf(columns[col])
            if (!columns[col] || at < 0)
              throw new BatchError(`The CSV has no column “${columns[col] ?? col}”.`)
            ix[col] = at
          }
          head.index = ix
          return
        }
        const row = list.length + total + 1
        const ix = head.index
        const get = (c: BatchColumn): string => (fields[ix[c]] ?? '').trim()
        const rid = get('recipe_id')
        const bad = idProblem(rid)
        if (bad) return problem({ row, id: rid, problem: bad })
        const first = seen.get(idKey(rid))
        if (first !== undefined)
          return problem({ row, id: rid, problem: `the same ID as row ${first} (ignoring case)` })
        seen.set(idKey(rid), row)
        list.push({
          id: rid,
          title: get('title'),
          visual: get('visual_description'),
          ingredients: get('ingredient_names')
        })
      })
    } catch (err) {
      if (err instanceof BatchError) throw err
      throw new BatchError(
        err instanceof CsvError ? err.message : `Couldn’t read the CSV: ${(err as Error).message}`
      )
    }
    if (!head.index) throw new BatchError('The CSV is empty.')
    // Duplicates: the first row of each is fine on its own, but the import is refused all the same.
    if (total > 0) return { ok: false, problems, total }
    if (list.length === 0)
      return { ok: false, problems: [], total: 0, message: 'The CSV has no recipes.' }
    // Every prompt must fit OpenAI's limit.
    const long = list.findIndex(
      (r) => fillPrompt(job.template, r, job.style).length > MAX_PROMPT_CHARS
    )
    if (long >= 0)
      return {
        ok: false,
        problems: [
          {
            row: long + 1,
            id: list[long].id,
            problem: 'its prompt is longer than 32,000 characters'
          }
        ],
        total: 1
      }
    await writeNdjson(
      join(this.jobDir(id), 'recipes.ndjson'),
      list.map((r) => [r.id, r.title, r.visual, r.ingredients]),
      [this.dataDir]
    )
    this.recipes.delete(id)
    this.hashes.delete(id)
    job.csv = {
      name: basename(path),
      importedAt: Date.now(),
      rows: list.length,
      columns: { ...columns }
    }
    await this.file.flush()
    const page = await this.rows(id, 'all', 0)
    return {
      ok: true,
      rows: list.length,
      changed: page.counts.changed,
      missing: page.counts.missing
    }
  }

  /** A job's recipes (from its last import), cached. */
  async recipesOf(id: string): Promise<{ list: BatchRecipe[]; byKey: Map<string, BatchRecipe> }> {
    const hit = this.recipes.get(id)
    if (hit) return hit
    const { rows } = await readNdjson<string[]>(join(this.jobDir(id), 'recipes.ndjson'))
    const list: BatchRecipe[] = []
    for (const r of rows)
      if (Array.isArray(r) && typeof r[0] === 'string')
        list.push({ id: r[0], title: r[1] ?? '', visual: r[2] ?? '', ingredients: r[3] ?? '' })
    const byKey = new Map(list.map((r) => [idKey(r.id), r]))
    const entry = { list, byKey }
    // Two jobs at most stay in memory.
    if (this.recipes.size >= 2) this.recipes.delete(this.recipes.keys().next().value as string)
    this.recipes.set(id, entry)
    return entry
  }

  /** A recipe's prompt in this job, now. */
  promptOf(job: BatchJob, r: BatchRecipe): string {
    return fillPrompt(job.template, r, job.style)
  }

  /** Every recipe's prompt hash for the job's current template and style (cached). */
  async hashesOf(id: string): Promise<Map<string, string>> {
    const job = this.get(id)
    const key = promptHash(`${job.template}\u0000${job.style}`)
    const hit = this.hashes.get(id)
    if (hit && hit.key === key) return hit.byKey
    const { list } = await this.recipesOf(id)
    const byKey = new Map<string, string>()
    for (const r of list) byKey.set(idKey(r.id), promptHash(this.promptOf(job, r)))
    this.hashes.set(id, { key, byKey })
    return byKey
  }

  /** Any job with a chunk open now (logs are loaded at start). */
  anyOpenNow(): boolean {
    for (const l of this.logs.values()) if (l.openChunks().length) return true
    return false
  }

  async hasOpenChunk(id: string): Promise<boolean> {
    return (await this.log(id)).openChunks().length > 0
  }

  /** One page of a job's recipes, by filter, with the count for each filter. */
  async rows(id: string, filter: RowFilter, page: number, size = ROW_PAGE): Promise<RowsPage> {
    const log = await this.log(id)
    const { list, byKey } = await this.recipesOf(id)
    const hashes = await this.hashesOf(id)
    const counts: Record<RowFilter, number> = {
      all: 0,
      unsent: 0,
      sending: 0,
      sent: 0,
      done: 0,
      failed: 0,
      changed: 0,
      missing: 0
    }
    const picked: BatchRow[] = []
    const start = Math.max(0, page) * size
    let n = 0
    const take = (row: BatchRow): void => {
      const match =
        filter === 'all' ||
        (filter === 'changed'
          ? row.changed
          : filter === 'missing'
            ? row.missing
            : row.status === filter)
      if (!match) return
      if (n >= start && picked.length < size) picked.push(row)
      n++
    }
    const rowOf = (rid: string, title: string, missing: boolean): BatchRow => {
      const status: RowStatus = log.statusOf(rid)
      const o = log.outcomeOf(rid)
      const row: BatchRow = { id: rid, title, status, changed: false, missing }
      if (o?.t === 'img') {
        row.master = o.master
        row.cost = o.cost
        row.batchId = o.batchId
        row.changed = !missing && status === 'done' && hashes.get(idKey(rid)) !== o.hash
      } else if (o?.t === 'fail') {
        row.error = o.message
        row.batchId = o.batchId
      }
      return row
    }
    const count = (row: BatchRow): void => {
      counts.all++
      counts[row.status]++
      if (row.changed) counts.changed++
      if (row.missing) counts.missing++
    }
    for (const r of list) {
      const row = rowOf(r.id, r.title, false)
      count(row)
      take(row)
    }
    // Recipes with a record that aren't in the latest CSV (kept, never sent again by Next chunk).
    for (const o of log.outcomes()) {
      if (byKey.has(idKey(o.id))) continue
      const row = rowOf(o.id, '', true)
      count(row)
      take(row)
    }
    return { rows: picked, total: n, counts }
  }
}
