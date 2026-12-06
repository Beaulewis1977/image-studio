// Batch jobs (Phase 15): each has a name, its own folder inside the main
// folder (Settings → Batch), an imported CSV and its settings. The app's own
// records are in <data>\batch\: jobs.json (every job), sent.ndjson (every
// recipe ever put in a chunk, by job), and per job recipes.ndjson (the last
// import) and log.ndjson (chunks and images). A job's folder carries its own
// sent list too (.sent.ndjson). Nothing here goes to the network.

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { JsonStore, writeFileAtomic } from '../core/json-store'
import { appendNdjson, readNdjson } from '../core/ndjson'
import { assertRealInside, isInside } from '../core/safe-paths'
import {
  BATCH_COLUMNS,
  BATCH_MODELS,
  BATCH_QUALITIES,
  DEFAULT_JOB_SETTINGS,
  LOCKED_SETTINGS,
  MAX_PROMPT_CHARS,
  ROW_PAGE,
  fillPrompt,
  idKey,
  idProblem,
  jobNameProblem,
  templateProblem,
  type BatchColumn,
  type BatchJob,
  type BatchJobSettings,
  type BatchKey,
  type BatchRecipe,
  type BatchRow,
  type ColumnMap,
  type ImportProblem,
  type ImportResult,
  type OwnFile,
  type RowFilter,
  type RowsPage,
  type RowStatus
} from '../../shared/batch'
import { CsvError, readCsv } from './csv'
import { assertJobPath, folderProblem, readJobFile } from './folder'
import {
  JobLog,
  headerOf,
  readStrict,
  validSent,
  type RecordKind,
  type SentList,
  type SentRow
} from './log'

export class BatchError extends Error {}

/** At most this many problem rows are listed (the count says how many there are). */
export const MAX_LISTED_PROBLEMS = 2_000

/** Long loops wait for the event loop every so many rows (a 100,000-row job never blocks the app). */
export const BREATHE_EVERY = 2_000
export const breathe = (): Promise<void> => new Promise((r) => setImmediate(r))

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

/** Make a record file with its header line (never over one that's there). */
async function startRecord(
  path: string,
  kind: RecordKind,
  roots: readonly string[]
): Promise<void> {
  await assertRealInside(path, roots)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(headerOf(kind))}\n`, { flag: 'wx' })
}

/**
 * Why `folder` can't be the main folder for batch jobs: it's in (or is) the
 * app's data folder or the image library. null: it can.
 */
export async function mainFolderProblem(
  folder: string,
  notIn: readonly string[]
): Promise<string | null> {
  const real = await realpath(folder).catch(() => null)
  if (!real) return 'That folder isn’t there.'
  for (const dir of notIn) {
    const other = await realpath(dir).catch(() => dir)
    if (isInside(real, other) || real.toLowerCase() === other.toLowerCase())
      return 'The main folder can’t be inside the app’s data folder or the image library. Choose another folder.'
  }
  return null
}

/** Why batch sending pauses when jobs.json can't be used. */
export const JOBS_BROKEN =
  'The batch job list (jobs.json in the app’s data folder) can’t be read or is damaged, so batch sending is paused for every job and the file is left as it is. Put it back as it was, then restart the app.'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const optional = (v: unknown, ok: (x: unknown) => boolean): boolean => v === undefined || ok(v)
const strOrNull = (v: unknown): boolean => v === null || isStr(v)

/** A job in jobs.json with every field it needs, each of exactly the right type (as written since 1.8). */
export function validJob(j: unknown): j is BatchJob {
  if (!isObj(j)) return false
  const csv = j.csv
  const csvOk =
    csv === null ||
    (isObj(csv) &&
      isStr(csv.name) &&
      isNum(csv.importedAt) &&
      Number.isInteger(csv.rows) &&
      isObj(csv.columns) &&
      BATCH_COLUMNS.every((c) => isStr((csv.columns as Obj)[c])))
  return (
    isStr(j.id) &&
    j.id.length > 0 &&
    isStr(j.name) &&
    isStr(j.folder) &&
    isNum(j.createdAt) &&
    typeof j.locked === 'boolean' &&
    csvOk &&
    strOrNull(j.presetId) &&
    strOrNull(j.presetName) &&
    isStr(j.style) &&
    isStr(j.template) &&
    BATCH_MODELS.some((m) => m.id === j.model) &&
    (BATCH_QUALITIES as readonly unknown[]).includes(j.quality) &&
    typeof j.webp === 'boolean' &&
    typeof j.webpLarge === 'boolean' &&
    optional(j.folderReal, isStr) &&
    optional(j.mainReal, isStr) &&
    optional(j.key, (k) => isObj(k) && isStr(k.id) && isStr(k.fp) && isStr(k.name)) &&
    optional(j.written, (w) => isObj(w) && Object.values(w).every(isStr)) &&
    optional(j.setAside, isNum) &&
    optional(j.trashed, (t) => isObj(t) && isNum(t.at) && isStr(t.item)) &&
    optional(j.removed, (r) => isObj(r) && isNum(r.at)) &&
    optional(j.resolved, (r) => isObj(r) && Object.values(r).every(isNum))
  )
}

const norm = (h: string): string =>
  h
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')

/** In the Trash, or taken out of it for good (1.8.1): not on the Batch page. */
export const hidden = (j: BatchJob): boolean => !!j.trashed || !!j.removed

export const IN_TRASH = 'That job is in the Trash: restore it first.'

export class BatchStore {
  private file: JsonStore<JobsFile>
  /** The recipes of the jobs used lately (a big import is ~50 MB in memory). */
  private recipes = new Map<string, { list: BatchRecipe[]; byKey: Map<string, BatchRecipe> }>()
  private logs = new Map<string, JobLog>()
  /** jobs.json is there but unreadable or damaged: nothing is sent, and it's never written over. */
  private broken: string | null = null
  /** Prompt hashes, by job, for its current template and style. */
  private hashes = new Map<string, { key: string; byKey: Map<string, string> }>()

  constructor(
    private readonly dataDir: string,
    /** Settings → Batch → main folder (null: not chosen yet). */
    private readonly mainFolder: () => string | null,
    /** Its real path, recorded when it was chosen (a job is made only while it's the same). */
    private readonly mainReal: () => string | null = () => null,
    /** Folders the main folder can't be in: the image library (the data folder always). */
    private readonly notIn: () => readonly string[] = () => []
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

  /** The app's sent list (every job's). */
  sentPath(): string {
    return join(this.dir(), 'sent.ndjson')
  }

  /** A job's own sent list, in its folder. */
  jobSentPath(job: BatchJob): string {
    return join(job.folder, '.sent.ndjson')
  }

  /**
   * Load jobs.json strictly, like the journal: missing (first use) starts
   * empty; there but unreadable or damaged (not JSON, or a job with a missing
   * or wrong field), batch sending pauses for every job and the file is never
   * written over.
   */
  async load(): Promise<void> {
    const path = join(this.dir(), 'jobs.json')
    this.broken = null
    let text: string | null = null
    try {
      text = await readFile(path, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.broken = JOBS_BROKEN
    }
    if (text !== null) {
      let raw: unknown
      try {
        raw = JSON.parse(text)
      } catch {
        raw = null
      }
      const jobs = isObj(raw) && Array.isArray(raw.jobs) ? raw.jobs : null
      if (!jobs || !jobs.every(validJob)) this.broken = JOBS_BROKEN
    }
    if (this.broken) {
      this.file.value.jobs = []
      return
    }
    await this.file.load()
    for (const j of this.file.value.jobs) await this.log(j.id)
  }

  /**
   * A stopped, set-aside, trashed or removed job (records are read at start):
   * nothing is written to its folder.
   */
  inactive(job: BatchJob): boolean {
    return !!job.setAside || hidden(job) || !!this.logs.get(job.id)?.stopped
  }

  /** Why jobs.json can't be used (unreadable or damaged), or null. */
  get jobsProblem(): string | null {
    return this.broken
  }

  /** Save jobs.json: never while it's damaged (it's never written over then). */
  private async save(): Promise<void> {
    if (this.broken) throw new BatchError(this.broken)
    await this.file.flush()
  }

  /**
   * An open or unknown chunk you resolved (Resolve…), recorded in jobs.json
   * (never in the job's own records, which may be the damaged ones): its
   * hold is no longer kept.
   */
  async resolve(id: string, chunkId: string, at: number): Promise<void> {
    const job = this.get(id)
    if (job.resolved?.[chunkId]) return
    job.resolved = { ...job.resolved, [chunkId]: at }
    await this.save()
  }

  /** Every job, those in the Trash or taken out of it included (for following, holds and Billing). */
  list(): BatchJob[] {
    return [...this.file.value.jobs].sort((a, b) => b.createdAt - a.createdAt)
  }

  /** The jobs on the Batch page: none in the Trash or taken out of it. */
  shown(): BatchJob[] {
    return this.list().filter((j) => !hidden(j))
  }

  /** A job on the Batch page (one in the Trash is refused: restore it first). */
  get(id: string): BatchJob {
    const j = this.find(id)
    if (!j || j.removed) throw new BatchError('That job isn’t there any more.')
    if (j.trashed) throw new BatchError(IN_TRASH)
    return j
  }

  /**
   * A master for the Batch page's thumbnails (studio-batch://): only for a
   * job on the Batch page (one in the Trash or removed is unknown, 1.8.1),
   * only a recorded master that's done, through the folder rule, and only
   * with the bytes recorded.
   */
  async thumbFile(jobId: string, recipeId: string): Promise<Buffer | null> {
    const job = this.find(jobId)
    if (!job || hidden(job)) return null
    const l = await this.log(job.id)
    const o = l.outcomeOf(recipeId)
    if (o?.t !== 'img' || l.statusOf(recipeId) !== 'done') return null
    if (!/^(masters|clashes)\\[^\\/]+$/.test(o.master)) return null
    return readJobFile(job, join(job.folder, o.master), o.sha256)
  }

  /** Any job, in the Trash or not. */
  find(id: string): BatchJob | undefined {
    return this.file.value.jobs.find((x) => x.id === id)
  }

  /**
   * Into the Trash (1.8.1): only the mark in jobs.json (the caller checked
   * it can go). Nothing in its folder or its records changes.
   */
  async markTrashed(id: string, item: string, at: number): Promise<void> {
    const job = this.get(id)
    job.trashed = { at, item }
    try {
      await this.save()
    } catch (err) {
      delete job.trashed
      throw err
    }
  }

  /** Back from the Trash, as it was: only when it's marked with that Trash item (else nothing happens). */
  async unmarkTrashed(id: string, item: string): Promise<boolean> {
    const job = this.find(id)
    if (!job || job.removed || job.trashed?.item !== item) return false
    const was = job.trashed
    delete job.trashed
    try {
      await this.save()
    } catch (err) {
      job.trashed = was
      throw err
    }
    return true
  }

  /**
   * Emptied from the Trash: hidden for good, every record kept (only when
   * it's marked with that Trash item; else nothing happens). Its name is free again.
   */
  async markRemoved(id: string, item: string, at: number): Promise<boolean> {
    const job = this.find(id)
    if (!job || job.removed || job.trashed?.item !== item) return false
    const was = job.trashed
    delete job.trashed
    job.removed = { at }
    try {
      await this.save()
    } catch (err) {
      job.trashed = was
      delete job.removed
      throw err
    }
    return true
  }

  /**
   * At start: a job marked as trashed whose Trash item isn't there (the app
   * closed between the two writes, or a backup brought back an older Trash)
   * is back on the Batch page.
   */
  async untrashOrphans(items: ReadonlySet<string>): Promise<number> {
    if (this.broken) return 0
    const back = this.file.value.jobs.filter((j) => j.trashed && !items.has(j.trashed.item))
    if (!back.length) return 0
    for (const j of back) delete j.trashed
    await this.save()
    return back.length
  }

  /** The job's log and sent lists (loaded once, at start). */
  async log(id: string): Promise<JobLog> {
    let l = this.logs.get(id)
    if (!l) {
      // In the Trash or not: its records are read the same way (holds, Billing, a restore).
      const job = this.find(id)
      if (!job) throw new BatchError('That job isn’t there any more.')
      l = new JobLog(join(this.jobDir(id), 'log.ndjson'), () => [this.dataDir])
      const app = await readStrict(this.sentPath(), 'sent', (r): r is SentRow => validSent(r, true))
      const own: SentList['read'] = await assertJobPath(job, this.jobSentPath(job)).then(
        () => readStrict(this.jobSentPath(job), 'sent', (r): r is SentRow => validSent(r, false)),
        async () => ({
          state: 'refused' as const,
          rows: [],
          why: (await folderProblem(job)) ?? 'The job’s folder can’t be read.'
        })
      )
      await l.load([
        {
          what: 'the app’s sent list (sent.ndjson in the app’s data folder)',
          read: { ...app, rows: app.rows.filter((r) => r && r.job === id) }
        },
        { what: 'the job folder’s sent list (.sent.ndjson)', read: own }
      ])
      this.logs.set(id, l)
    }
    return l
  }

  /**
   * Put a chunk's recipes on both sent lists (synced), before its upload: the
   * app's, then the job folder's (through the folder rule). Never makes a
   * list: one that went missing while the app was open stops the send.
   */
  async addSent(
    job: BatchJob,
    c: { id: string; seq: number },
    ids: string[],
    at: number
  ): Promise<void> {
    const l = await this.log(job.id)
    if (l.stopped) throw new BatchError(l.stopped)
    const chunk = c.id
    const row: SentRow = { job: job.id, chunk, seq: c.seq, ids, at }
    const gone = (what: string) => (err: unknown) => {
      throw (err as NodeJS.ErrnoException).code === 'ENOENT'
        ? new BatchError(
            `${what} is missing, so nothing was sent. Put it back, then restart the app.`
          )
        : err
    }
    await appendNdjson(this.sentPath(), [row], [this.dataDir], true, true).catch(
      gone('The app’s sent list (sent.ndjson)')
    )
    l.markSent(chunk, ids, c.seq)
    const own = this.jobSentPath(job)
    await assertJobPath(job, own)
    await appendNdjson(own, [{ chunk, seq: c.seq, ids, at }], [job.folder], true, true).catch(
      gone('The job folder’s sent list (.sent.ndjson)')
    )
  }

  /**
   * A new job: its folder <main folder>\<name> is made, never an existing one
   * (a folder of that name already there refuses it).
   */
  async create(name: string): Promise<BatchJob> {
    if (this.broken) throw new BatchError(this.broken)
    const bad = jobNameProblem(name)
    if (bad) throw new BatchError(bad)
    const main = this.mainFolder()
    if (!main) throw new BatchError('Choose the main folder in Settings → Batch first.')
    const st = await stat(main).catch(() => null)
    if (!st?.isDirectory())
      throw new BatchError('The main folder isn’t there. Choose it again in Settings → Batch.')
    const mainReal = await realpath(main)
    const inside = await mainFolderProblem(main, [this.dataDir, ...this.notIn()])
    if (inside) throw new BatchError(inside)
    const recorded = this.mainReal()
    if (recorded && recorded.toLowerCase() !== mainReal.toLowerCase())
      throw new BatchError(
        'The main folder isn’t the folder it was when you chose it (moved, or now a link). Choose it again in Settings → Batch.'
      )
    // A job in the Trash keeps its name; one taken out of the Trash doesn't.
    const same = this.file.value.jobs.find(
      (j) => !j.removed && j.name.toLowerCase() === name.toLowerCase()
    )
    if (same)
      throw new BatchError(
        `There’s already a job named “${name}”${same.trashed ? ' (in the Trash)' : ''}.`
      )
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
      folderReal: await realpath(folder),
      mainReal,
      createdAt: Date.now(),
      locked: false,
      csv: null
    }
    // Its records exist from the start, each with its header line: later, a
    // missing or headerless one was lost or damaged. The app's sent list is
    // made only with the first job (missing later, every job stops).
    await startRecord(join(this.jobDir(job.id), 'log.ndjson'), 'log', [this.dataDir])
    if (!this.file.value.jobs.length)
      await startRecord(this.sentPath(), 'sent', [this.dataDir]).catch((err: unknown) => {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      })
    await assertJobPath(job, this.jobSentPath(job))
    await startRecord(this.jobSentPath(job), 'sent', [folder])
    this.file.value.jobs.push(job)
    await this.save()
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
    if (typeof next.style !== 'string' || next.style.length > 8_000)
      throw new BatchError('The style text is longer than 8,000 characters.')
    const t = templateProblem(next.template)
    if (t) throw new BatchError(t)
    next.webp = !!next.webp
    next.webpLarge = !!next.webp && !!next.webpLarge
    Object.assign(job, next)
    this.hashes.delete(id)
    await this.save()
    return job
  }

  /**
   * Mark a job's settings as fixed (its first chunk is being sent), and
   * record the key it's sent with: the job uses only that key from then on.
   */
  async lock(id: string, key?: BatchKey): Promise<void> {
    const job = this.get(id)
    if (job.locked && (job.key || !key)) return
    job.locked = true
    if (key && !job.key) job.key = { id: key.id, fp: key.fp, name: key.name }
    await this.save()
  }

  /** The SHA-256 of results.csv or check-report.csv as the app just wrote it. */
  async setWritten(id: string, name: OwnFile, sum: string): Promise<void> {
    const job = this.get(id)
    job.written = { ...job.written, [name]: sum }
    await this.save()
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
    // Never from a job's folder: the app writes its own results.csv there.
    const real = await realpath(path).catch(() => path)
    for (const j of this.file.value.jobs) {
      const folder = await realpath(j.folder).catch(() => j.folder)
      if (isInside(real, folder) || isInside(path, j.folder))
        throw new BatchError(
          'That CSV is in a batch job’s folder, where the app writes its own files. Copy it somewhere else and import the copy.'
        )
    }
    const head: { index: Record<BatchColumn, number> | null } = { index: null }
    const list: BatchRecipe[] = []
    const problems: ImportProblem[] = []
    let total = 0
    const seen = new Map<string, number>()
    const problem = (p: ImportProblem): void => {
      total++
      if (problems.length < MAX_LISTED_PROBLEMS) problems.push(p)
    }
    let empty: number
    try {
      ;({ empty } = await readCsv(path, (fields) => {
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
      }))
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
    for (let i = 0; i < list.length; i++) {
      if (i % BREATHE_EVERY === 0) await breathe()
      if (fillPrompt(job.template, list[i], job.style).length > MAX_PROMPT_CHARS)
        return {
          ok: false,
          problems: [
            { row: i + 1, id: list[i].id, problem: 'its prompt is longer than 32,000 characters' }
          ],
          total: 1
        }
    }
    // Recipes of the last import that aren't in this one stay, marked "not in
    // the latest CSV" (never sent again).
    const before = job.csv ? (await this.recipesOf(id)).list : []
    const all = list.concat(
      before.filter((r) => !seen.has(idKey(r.id))).map((r) => ({ ...r, missing: true as const }))
    )
    await this.writeRecipes(id, all)
    job.csv = {
      name: basename(path),
      importedAt: Date.now(),
      rows: list.length,
      columns: { ...columns }
    }
    await this.save()
    const page = await this.rows(id, 'all', 0)
    return {
      ok: true,
      rows: list.length,
      changed: page.counts.changed,
      missing: page.counts.missing,
      emptyLines: empty
    }
  }

  /**
   * recipes.ndjson (the last import, then the recipes kept from earlier ones),
   * written in pieces (never one whole-file string), atomic.
   */
  private async writeRecipes(id: string, all: BatchRecipe[]): Promise<void> {
    async function* pieces(): AsyncGenerator<string> {
      let part = ''
      for (let i = 0; i < all.length; i++) {
        const r = all[i]
        const row: (string | number)[] = [r.id, r.title, r.visual, r.ingredients]
        if (r.missing) row.push(1)
        part += JSON.stringify(row) + '\n'
        if (part.length > 256 * 1024 || (i + 1) % BREATHE_EVERY === 0) {
          yield part
          part = ''
          await breathe()
        }
      }
      if (part) yield part
    }
    await writeFileAtomic(join(this.jobDir(id), 'recipes.ndjson'), pieces(), [this.dataDir])
    this.hashes.delete(id)
    this.cache(id, all)
  }

  private cache(
    id: string,
    list: BatchRecipe[]
  ): { list: BatchRecipe[]; byKey: Map<string, BatchRecipe> } {
    const entry = { list, byKey: new Map(list.map((r) => [idKey(r.id), r])) }
    this.recipes.delete(id)
    // Two jobs at most stay in memory.
    if (this.recipes.size >= 2) this.recipes.delete(this.recipes.keys().next().value as string)
    this.recipes.set(id, entry)
    return entry
  }

  /** A job's recipes (from its last import, then those kept from earlier ones), cached. */
  async recipesOf(id: string): Promise<{ list: BatchRecipe[]; byKey: Map<string, BatchRecipe> }> {
    const hit = this.recipes.get(id)
    if (hit) return hit
    const { rows } = await readNdjson<(string | number)[]>(join(this.jobDir(id), 'recipes.ndjson'))
    const list: BatchRecipe[] = []
    for (const r of rows)
      if (Array.isArray(r) && typeof r[0] === 'string')
        list.push({
          id: r[0],
          title: String(r[1] ?? ''),
          visual: String(r[2] ?? ''),
          ingredients: String(r[3] ?? ''),
          ...(r[4] === 1 ? { missing: true as const } : {})
        })
    return this.cache(id, list)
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
    for (let i = 0; i < list.length; i++) {
      if (i % BREATHE_EVERY === 0) await breathe()
      byKey.set(idKey(list[i].id), promptHash(this.promptOf(job, list[i])))
    }
    this.hashes.set(id, { key, byKey })
    return byKey
  }

  /**
   * A job whose journal or sent list can't be read or is damaged (records are
   * read at start): while there's one, batch sending pauses for every job.
   */
  stoppedJob(): { name: string; why: string } | null {
    if (this.broken) return { name: 'jobs.json', why: this.broken }
    for (const job of this.file.value.jobs) {
      // A job you set aside, or one in (or taken out of) the Trash, never pauses the others.
      if (job.setAside || hidden(job)) continue
      const why = this.logs.get(job.id)?.stopped
      if (why) return { name: job.name, why }
    }
    return null
  }

  /**
   * Set a stopped job aside (recorded in jobs.json, never in its own records
   * or folder): read-only for good. Nothing of it is moved or deleted.
   */
  async setAside(id: string, at: number): Promise<BatchJob> {
    const job = this.get(id)
    if (!(await this.log(id)).stopped)
      throw new BatchError('Only a stopped job (its records missing or damaged) can be set aside.')
    if (!job.setAside) {
      job.setAside = at
      await this.save()
    }
    return job
  }

  async hasOpenChunk(id: string): Promise<boolean> {
    const l = await this.log(id)
    return !!l.stopped || l.openChunks().length > 0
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
      unknown: 0,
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
      if (status === 'unknown' && !row.error)
        row.error = log.stopped
          ? 'The job is stopped (see above).'
          : 'Sent before, with no result on record: it may be paid. It goes again only with Send these again (it may be paid twice) or Redo selected.'
      return row
    }
    const count = (row: BatchRow): void => {
      counts.all++
      counts[row.status]++
      if (row.changed) counts.changed++
      if (row.missing) counts.missing++
    }
    for (let i = 0; i < list.length; i++) {
      if (i % (BREATHE_EVERY * 5) === 0) await breathe()
      const row = rowOf(list[i].id, list[i].title, !!list[i].missing)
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
