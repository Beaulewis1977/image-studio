// Batch from spreadsheet (Phase 15): what the Batch page, the main process
// and the tests share. Pure: no Node, no DOM. Docs facts and the design are
// in docs/batch-spreadsheet.md (checked 2026-12-04).

import type { BatchCheck } from './gate'

/** The image models OpenAI's Batch API takes (GPT Image 2.5 only; 2.6 isn't supported). */
export const BATCH_MODELS = [
  { id: 'gpt-image-2.5-sunburst-2026-09-08', label: 'GPT Image 2.5 Sunburst (2026-09-08)' },
  { id: 'gpt-image-2.5-flare-2026-09-08', label: 'GPT Image 2.5 Flare (2026-09-08)' }
] as const
export type BatchModel = (typeof BATCH_MODELS)[number]['id']
export const DEFAULT_BATCH_MODEL: BatchModel = 'gpt-image-2.5-sunburst-2026-09-08'

export const BATCH_QUALITIES = ['low', 'medium'] as const
export type BatchQuality = (typeof BATCH_QUALITIES)[number]

/** Every master: 1600 × 1200 (4:3) JPEG at output_compression 100. */
export const BATCH_WIDTH = 1600
export const BATCH_HEIGHT = 1200
export const BATCH_SIZE = `${BATCH_WIDTH}x${BATCH_HEIGHT}`
export const BATCH_COMPRESSION = 100

/** OpenAI's per-batch limits: requests per batch and the input file's size. */
export const MAX_CHUNK = 50_000
export const MAX_INPUT_BYTES = 200 * 1024 * 1024

/** The CSV's columns (each mapped to one of the file's headers). */
export const BATCH_COLUMNS = [
  'recipe_id',
  'title',
  'visual_description',
  'ingredient_names'
] as const
export type BatchColumn = (typeof BATCH_COLUMNS)[number]
export type ColumnMap = Record<BatchColumn, string>

/** The default prompt template (from the recipe batch brief, 2026-12-04). */
export const DEFAULT_TEMPLATE =
  'A sharp, realistic landscape photograph of the finished dish: {title}. ' +
  '{visual_description} It contains only: {ingredient_names}. ' +
  'No garnish or ingredient that isn’t listed. ' +
  'Centre the dish with generous space around it for cropping. ' +
  'No text, no logos, no labels. {style}'

export const TEMPLATE_FIELDS = ['title', 'visual_description', 'ingredient_names', 'style'] as const

/** OpenAI's longest image prompt (Images API). */
export const MAX_PROMPT_CHARS = 32_000

/** One recipe from the CSV. */
export interface BatchRecipe {
  id: string
  title: string
  visual: string
  ingredients: string
  /** Not in the latest CSV (kept from an earlier one; never sent again). */
  missing?: true
}

/** A job's settings (style, template, model and quality are fixed after its first chunk). */
export interface BatchJobSettings {
  /** The style preset it came from (its text is copied into `style`). */
  presetId: string | null
  presetName: string | null
  style: string
  template: string
  model: BatchModel
  quality: BatchQuality
  /** WebP copies (off by default): 1200 × 900 in web\, and 1600 × 1200 in web-large\. */
  webp: boolean
  webpLarge: boolean
}

export interface BatchJob extends BatchJobSettings {
  id: string
  name: string
  /** The job's folder: <main folder>\<name>. */
  folder: string
  /** Its real path, and its main folder's, recorded when it was made (the folder rule checks them). */
  folderReal?: string
  mainReal?: string
  createdAt: number
  /** Its first chunk was sent: style, template, model and quality can't change. */
  locked: boolean
  /** The last CSV imported. */
  csv: { name: string; importedAt: number; rows: number; columns: ColumnMap } | null
  /**
   * The OpenAI key it uses (recorded with its first chunk; never the key
   * itself): every request of the job goes with that key only.
   */
  key?: BatchKey
  /**
   * A stopped job you set aside (when): permanently read-only (it never
   * sends, imports or redoes again), and it no longer pauses the other jobs.
   * Its folder and files stay exactly as they are.
   */
  setAside?: number
  /**
   * In the app's Trash (1.8.1): when, and the Trash item's id. Hidden from the
   * Batch page; its folder, records, sent lists and spending stay exactly as
   * they are; its name stays taken. Restore brings it back as it was.
   */
  trashed?: { at: number; item: string }
  /**
   * Taken out of the Trash for good (Empty Trash, 1.8.1): hidden for good.
   * Every record of it stays (this entry, its log, its CSV copy, both sent
   * lists, its spending); its folder is never touched. Its name is free again.
   */
  removed?: { at: number }
  /** Chunks you resolved (Resolve…) → when: their holds are no longer kept. */
  resolved?: Record<string, number>
  /** SHA-256 of the results.csv and check-report.csv the app last wrote (anything else there is yours). */
  written?: Partial<Record<OwnFile, string>>
}

/** A saved key, matched by its fingerprint (the start of its SHA-256, never the key); its id and name as they were. */
export interface BatchKey {
  id: string
  fp: string
  name: string
}

/** The files the app writes in a job's folder (besides images). */
export type OwnFile = 'results.csv' | 'check-report.csv'

export const DEFAULT_JOB_SETTINGS: BatchJobSettings = {
  presetId: null,
  presetName: null,
  style: '',
  template: DEFAULT_TEMPLATE,
  model: DEFAULT_BATCH_MODEL,
  quality: 'low',
  webp: false,
  webpLarge: false
}

/** Settings that are fixed once a job's first chunk is sent. */
export const LOCKED_SETTINGS: readonly (keyof BatchJobSettings)[] = [
  'presetId',
  'presetName',
  'style',
  'template',
  'model',
  'quality'
]

// ─── Names ───────────────────────────────────────────────────────────────

/** Windows' reserved device names (with or without an extension). */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i

export const MAX_ID_LENGTH = 64

/**
 * Why a recipe ID can't be a file name, or null. Allowed: letters, digits,
 * `.`, `_` and `-`, starting with a letter or digit, at most 64 characters,
 * no trailing dot, not a Windows reserved name.
 */
export function idProblem(id: string): string | null {
  if (!id) return 'empty ID'
  if (id.length > MAX_ID_LENGTH) return `longer than ${MAX_ID_LENGTH} characters`
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id))
    return 'only letters, digits, “.”, “_” and “-” (starting with a letter or digit)'
  if (id.endsWith('.')) return 'ends with a dot'
  if (RESERVED.test(id.split('.')[0])) return 'a name Windows reserves'
  return null
}

/** Recipe IDs are the same file name whatever their case (Windows). */
export function idKey(id: string): string {
  return id.toLowerCase()
}

/** Why a job name can't be a folder name, or null. */
export function jobNameProblem(name: string): string | null {
  if (!name.trim()) return 'Give the job a name.'
  if (name !== name.trim()) return 'No spaces at the start or end.'
  if (name.length > 80) return 'At most 80 characters.'
  // eslint-disable-next-line no-control-regex
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) return 'Not < > : " / \\ | ? * in a folder name.'
  if (name.endsWith('.')) return 'No dot at the end.'
  if (RESERVED.test(name.split('.')[0])) return 'That name is reserved by Windows.'
  return null
}

// ─── Prompts ─────────────────────────────────────────────────────────────

/**
 * The prompt for one recipe: the template's {title}, {visual_description},
 * {ingredient_names} and {style} filled in (each once per place; unknown
 * braces stay as written). No {style} in the template: the style goes at the
 * end. Runs of spaces from empty fields are tidied.
 */
export function fillPrompt(template: string, r: BatchRecipe, style: string): string {
  const values: Record<string, string> = {
    title: r.title.trim(),
    visual_description: r.visual.trim(),
    ingredient_names: r.ingredients.trim(),
    style: style.trim()
  }
  let out = template.replace(
    /\{(title|visual_description|ingredient_names|style)\}/g,
    (_, k) => values[k]
  )
  if (!template.includes('{style}') && values.style) out = `${out.trimEnd()} ${values.style}`
  return out.replace(/[ \t]{2,}/g, ' ').trim()
}

/** Why a job's template can't be used, or null. */
export function templateProblem(template: string): string | null {
  if (!template.trim()) return 'The prompt template is empty.'
  if (!/\{title\}/.test(template)) return 'The template needs {title}.'
  if (template.length > 8_000) return 'The template is longer than 8,000 characters.'
  return null
}

// ─── Rows ────────────────────────────────────────────────────────────────

/**
 * A recipe's state in a job: never sent; in a chunk being sent or at OpenAI;
 * its image saved; failed (or expired or cancelled: only Retry failed sends it
 * again); unknown (it may be paid at OpenAI: its batch couldn't be found, or
 * its results are gone; sent again only with "Send these again" or Redo).
 */
export type RowStatus = 'unsent' | 'sending' | 'sent' | 'done' | 'failed' | 'unknown'

export type RowFilter = 'all' | RowStatus | 'changed' | 'missing'

/** Every row filter the Batch page can ask for (anything else is taken as all). */
export const ROW_FILTERS: readonly RowFilter[] = [
  'all',
  'unsent',
  'sending',
  'sent',
  'done',
  'failed',
  'unknown',
  'changed',
  'missing'
]

/** One row of the Batch page's recipe table. */
export interface BatchRow {
  id: string
  title: string
  status: RowStatus
  /** Done, but its prompt is different now (a newer CSV): Redo selected makes it again. */
  changed: boolean
  /** It has a record but isn't in the latest CSV. */
  missing: boolean
  master?: string
  cost?: number
  error?: string
  batchId?: string
}

/** A problem that refuses an import, by row (1 = the first row after the header). */
export interface ImportProblem {
  row: number
  id: string
  problem: string
}

export const ROW_PAGE = 100

// ─── What the Batch page and the main process exchange ─────────────────

/** What the PC asks for: the next N unsent rows, the failed ones, or chosen ones made again. */
export interface ChunkRequest {
  /** `again`: recipes whose result is unknown (they may be paid twice). */
  kind: 'next' | 'retry' | 'redo' | 'again'
  size?: number
  ids?: string[]
}

/**
 * The one warning for every resend (anything but Next chunk): its recipes
 * were sent before, so they may be paid twice.
 */
export const RESEND_WARNING = 'These recipes were sent before, so they may be paid twice.'

/** The resend warning for a kind of chunk: none only for Next chunk (it never picks a recipe sent before). */
export const resendWarning = (kind: ChunkRequest['kind']): string | null =>
  kind === 'next' ? null : RESEND_WARNING

/** What a chunk would be, for the estimate dialog. */
export interface ChunkPlan {
  jobId: string
  kind: ChunkRequest['kind']
  count: number
  /** The first few recipe IDs (the dialog lists them). */
  firstIds: string[]
  estimateUsd: number
  boundUsd: number
  inputBytes: number
  check: BatchCheck
  /** Why it can't be sent now (besides budgets). */
  problems: string[]
  /** The same plan when sent (the IDs and the bound). */
  token: string
}

export type ImportResult =
  | {
      ok: true
      rows: number
      changed: number
      missing: number
      /** Completely empty lines, ignored. */
      emptyLines: number
    }
  | { ok: false; problems: ImportProblem[]; total: number; message?: string }

export interface RowsPage {
  rows: BatchRow[]
  total: number
  counts: Record<RowFilter, number>
}

/** A chunk on the Batch page. */
export interface ChunkView {
  id: string
  seq: number
  kind: ChunkRequest['kind']
  count: number
  /** The app's step: preparing, uploaded, submitted, downloaded, done, not-sent. */
  state: string
  /** OpenAI's status word, and how far it is. */
  status?: string
  completed?: number
  failed?: number
  estimate: number
  bound: number
  cost?: number
  batchId?: string
  createdAt: number
  endedAt?: number
  resultsExpireAt?: number | null
  error?: string
  /** An unknown chunk you resolved (its bound is no longer held). */
  resolvedAt?: number
  /** The last problem following it (it's tried again every minute). */
  problem?: string
}

export interface CheckView {
  at: number
  checked: number
  problems: number
  byKind: Record<string, number>
  report: string
}

export interface JobSummary {
  job: BatchJob
  counts: Record<RowFilter, number>
  open: ChunkView | null
  csvProblem?: string
  check?: CheckView
  /** The job can't go on (its record can't be read): nothing is sent for it. */
  stopped?: string
  /** Why it can't be moved to the Trash now (1.8.1), or null when it can. */
  trashBlock: string | null
}

/** A batch job's record in the app's Trash (1.8.1): only what names it; the job itself stays in jobs.json. */
export interface BatchJobRecord {
  id: string
  name: string
  folder: string
  /** The Trash item it belongs to (Restore and Empty Trash act only on a job marked with it). */
  item: string
}

/** The Move job to Trash confirmation (1.8.1). */
export function trashJobText(name: string): string {
  return (
    `“${name}” leaves the Batch page; you can restore it from the Trash. ` +
    'Nothing in its folder is moved, renamed or deleted (masters, results.csv, replaced\\ and the rest stay where they are). ' +
    'Its spending stays counted in Billing and the batch budget, and its recipes stay on the sent lists. ' +
    'Emptying the Trash later only removes it from the Trash list; the app keeps its small records, and never touches its folder: that’s yours to delete by hand.'
  )
}

/** The exact request for one of the first recipes (shown before anything is sent). */
export interface PromptPreview {
  id: string
  title: string
  prompt: string
  request: Record<string, unknown>
}

export interface ThumbPage {
  items: { id: string; url: string; master: string }[]
  total: number
}

export interface CsvPick {
  path: string
  name: string
  headers: string[]
  suggested: Partial<ColumnMap>
}

export const THUMB_PAGE = 48
