// The browser tests' Batch page (Phase 15): jobs, rows and chunks in memory,
// no network, no files. Estimates and sends can be held (race-free tests):
// while `planHold` / `sendHold` is set, the call waits there until the test
// lets it through.

import type { StudioApi } from '../../src/shared/api'
import {
  DEFAULT_JOB_SETTINGS,
  ROW_PAGE,
  THUMB_PAGE,
  type BatchJob,
  type BatchRow,
  type ChunkView,
  type ImportProblem,
  type RowFilter
} from '../../src/shared/batch'
import type { BatchBlock } from '../../src/shared/gate'
import type { AppSettings } from '../../src/shared/types'
import type { StylePreset, TrashItem } from '../../src/shared/entities'

export interface BatchStubState {
  jobs: BatchJob[]
  rows: Record<string, BatchRow[]>
  chunks: Record<string, ChunkView[]>
  /** While set, batchPlan waits here (after it's logged). */
  planHold: (() => void)[] | null
  /** While set, batchSend waits here (after it's logged). */
  sendHold: (() => void)[] | null
  /** While set, batchCheck (the final check's report write) waits here (after it's logged). */
  checkHold: (() => void)[] | null
  /** The next import is refused with these problems. */
  importProblems: ImportProblem[] | null
  /** Budgets the next estimates say block a chunk. */
  blocks: BatchBlock[]
  /** Jobs that can't go on (their record can't be read), by job id. */
  stopped: Record<string, string>
}

const FOLDER = 'C:\\Users\\alex\\Documents\\Recipe batches'
const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function recipes(n: number, done: number): BatchRow[] {
  return Array.from({ length: n }, (_, i) => {
    const id = `RS-${String(i + 1).padStart(6, '0')}`
    return i < done
      ? {
          id,
          title: `Dish ${i + 1}`,
          status: 'done',
          changed: false,
          missing: false,
          master: `masters\\${id}.jpg`,
          cost: 0.0036,
          batchId: 'batch_1'
        }
      : { id, title: `Dish ${i + 1}`, status: 'unsent', changed: false, missing: false }
  })
}

function job(name: string, extra: Partial<BatchJob> = {}): BatchJob {
  return {
    ...DEFAULT_JOB_SETTINGS,
    id: `job-${name.toLowerCase().replace(/\W+/g, '-')}`,
    name,
    folder: `${FOLDER}\\${name}`,
    createdAt: Date.parse('2026-12-04T15:00:00Z'),
    locked: false,
    csv: null,
    ...extra
  }
}

export function newBatchStub(seed: boolean): BatchStubState {
  const s: BatchStubState = {
    jobs: [],
    rows: {},
    chunks: {},
    planHold: null,
    sendHold: null,
    checkHold: null,
    importProblems: null,
    blocks: [],
    stopped: {}
  }
  if (seed) {
    const j = job('Recipe test A', {
      locked: true,
      presetName: 'Recipe photo A',
      style: 'Soft window light, white plate.',
      csv: {
        name: 'recipes.csv',
        importedAt: Date.parse('2026-12-04T15:05:00Z'),
        rows: 120,
        columns: {
          recipe_id: 'recipe_id',
          title: 'title',
          visual_description: 'visual_description',
          ingredient_names: 'ingredient_names'
        }
      }
    })
    s.jobs.push(j)
    s.rows[j.id] = recipes(120, 6)
    s.chunks[j.id] = [
      {
        id: 'c1',
        seq: 1,
        kind: 'next',
        count: 6,
        state: 'done',
        status: 'completed',
        completed: 6,
        failed: 0,
        estimate: 0.027,
        bound: 0.031,
        cost: 0.0216,
        batchId: 'batch_1',
        createdAt: Date.parse('2026-12-04T15:10:00Z')
      }
    ]
  }
  return s
}

/** The status each request picks (Redo picks by id). */
const want = (kind: string): string =>
  kind === 'retry' ? 'failed' : kind === 'again' ? 'unknown' : 'unsent'

const counts = (rows: BatchRow[]): Record<RowFilter, number> => {
  const c: Record<RowFilter, number> = {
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
  for (const r of rows) {
    c.all++
    c[r.status]++
    if (r.changed) c.changed++
    if (r.missing) c.missing++
  }
  return c
}

const match = (r: BatchRow, f: RowFilter): boolean =>
  f === 'all' || (f === 'changed' ? r.changed : f === 'missing' ? r.missing : r.status === f)

type BatchApi = Pick<
  StudioApi,
  | 'batchJobs'
  | 'batchCreate'
  | 'batchUpdate'
  | 'batchUsePreset'
  | 'batchPickCsv'
  | 'batchImport'
  | 'batchRows'
  | 'batchPreview'
  | 'batchPlan'
  | 'batchSend'
  | 'batchCancel'
  | 'batchResolve'
  | 'batchSetAside'
  | 'batchTrash'
  | 'batchChunks'
  | 'batchThumbs'
  | 'batchOpenFolder'
  | 'batchCheck'
  | 'batchWriteCsv'
  | 'batchChooseFolder'
  | 'onBatchChanged'
>

export function batchApi(
  s: BatchStubState,
  log: (name: string, ...args: unknown[]) => void,
  settings: () => AppSettings,
  setSettings: (v: AppSettings) => void,
  presets: () => StylePreset[],
  /** The app's Trash (the main stub's list): Move job to Trash adds an item there (1.8.1). */
  trash: { list: () => TrashItem[]; set: (items: TrashItem[]) => void }
): BatchApi {
  const listeners = new Set<(e: { jobId: string }) => void>()
  const emit = (jobId: string): void => {
    for (const l of listeners) l({ jobId })
  }
  const get = (id: string): BatchJob => {
    const j = s.jobs.find((x) => x.id === id)
    if (!j) throw new Error('That job isn’t there any more.')
    return j
  }
  // As the main process: a job in the Trash isn't shown (the ask is logged, 1.8.1).
  const shown = (id: string, name: string): void => {
    if (!get(id).trashed) return
    log('batchAskedInTrash', name, id)
    throw new Error('That job is in the Trash.')
  }
  // Why a job can't go to the Trash (the main process's rules, by what the stub knows).
  const trashBlock = (j: BatchJob): string | null => {
    if (s.stopped[j.id] || j.setAside) return 'A stopped or set-aside job stays on the Batch page.'
    if (openOf(j)) return 'A chunk is still at OpenAI or being saved: wait until it’s done.'
    return null
  }
  const openOf = (j: BatchJob): ChunkView | null =>
    (s.chunks[j.id] ?? []).find((c) => c.state !== 'done' && c.state !== 'not-sent') ?? null
  const hold = async (h: (() => void)[] | null): Promise<void> => {
    if (h) await new Promise<void>((r) => h.push(r))
  }
  return {
    batchJobs: async () =>
      s.jobs
        .filter((j) => !j.trashed && !j.removed)
        .map((j) => {
          const stopped = s.stopped[j.id]
          return {
            job: j,
            counts: counts(s.rows[j.id] ?? []),
            open: openOf(j),
            ...(stopped ? { stopped } : {}),
            trashBlock: trashBlock(j)
          }
        }),
    batchCreate: async (name) => {
      log('batchCreate', name)
      if (name === 'Taken')
        throw new Error('A folder named “Taken” is already in the main folder. Pick another name.')
      const j = job(name)
      s.jobs.push(j)
      s.rows[j.id] = []
      s.chunks[j.id] = []
      return j
    },
    batchUpdate: async (id, patch) => {
      log('batchUpdate', id, patch)
      const j = get(id)
      if (j.locked && ('quality' in patch || 'model' in patch || 'template' in patch))
        throw new Error(
          'This job’s style, template, model and quality are fixed after its first chunk.'
        )
      Object.assign(j, patch)
      return j
    },
    batchUsePreset: async (id, presetId) => {
      log('batchUsePreset', id, presetId)
      const p = presets().find((x) => x.id === presetId)
      return Object.assign(get(id), {
        presetId: p?.id ?? null,
        presetName: p?.name ?? null,
        style: p?.text ?? ''
      })
    },
    batchPickCsv: async () => {
      log('batchPickCsv')
      return {
        path: 'C:\\Users\\alex\\Documents\\recipes.csv',
        name: 'recipes.csv',
        headers: ['Recipe ID', 'title', 'visual_description', 'ingredient_names', 'notes'],
        suggested: {
          title: 'title',
          visual_description: 'visual_description',
          ingredient_names: 'ingredient_names'
        }
      }
    },
    batchImport: async (id, path, columns) => {
      log('batchImport', id, path, columns)
      if (s.importProblems) {
        const problems = s.importProblems
        s.importProblems = null
        return { ok: false, problems, total: problems.length }
      }
      s.rows[id] = recipes(120, 0)
      get(id).csv = { name: 'recipes.csv', importedAt: Date.now(), rows: 120, columns }
      emit(id)
      return { ok: true, rows: 120, changed: 0, missing: 0, emptyLines: 0 }
    },
    batchRows: async (id, filter, page) => {
      shown(id, 'batchRows')
      const all = s.rows[id] ?? []
      const list = all.filter((r) => match(r, filter))
      return {
        rows: list.slice(page * ROW_PAGE, (page + 1) * ROW_PAGE),
        total: list.length,
        counts: counts(all)
      }
    },
    batchPreview: async (id) =>
      (s.rows[id] ?? []).slice(0, 3).map((r) => ({
        id: r.id,
        title: r.title,
        prompt: `A sharp, realistic landscape photograph of the finished dish: ${r.title}. ${get(id).style}`,
        request: {
          custom_id: r.id,
          method: 'POST',
          url: '/v1/images/generations',
          body: { model: get(id).model, size: '1600x1200' }
        }
      })),
    batchPlan: async (id, req) => {
      log('batchPlan', id, req)
      await hold(s.planHold)
      const rows = s.rows[id] ?? []
      const pick =
        req.kind === 'redo'
          ? rows.filter((r) => req.ids?.includes(r.id))
          : rows.filter((r) => r.status === want(req.kind)).slice(0, req.size ?? 50_000)
      return {
        jobId: id,
        kind: req.kind,
        count: pick.length,
        firstIds: pick.slice(0, 5).map((r) => r.id),
        estimateUsd: pick.length * 0.0036,
        boundUsd: pick.length * 0.0046,
        inputBytes: pick.length * 900,
        // As the app does: batch spend is always treated as billed to card (the whole bound).
        check: {
          blocks: s.blocks,
          warnings: [],
          levels: [],
          card: {
            cardUsd: pick.length * 0.0046,
            notes: [
              'Batch spend is treated as billed to your card: the app doesn’t count on your credit for it.'
            ]
          }
        },
        problems: [],
        token: `tok-${req.kind}-${pick.length}`
      }
    },
    batchSend: async (id, req, token) => {
      log('batchSend', id, req, token)
      await hold(s.sendHold)
      const rows = s.rows[id] ?? []
      const pick =
        req.kind === 'redo'
          ? rows.filter((r) => req.ids?.includes(r.id))
          : rows.filter((r) => r.status === want(req.kind)).slice(0, req.size ?? 50_000)
      for (const r of pick) r.status = 'sent'
      const list = (s.chunks[id] ??= [])
      const c: ChunkView = {
        id: `c${list.length + 1}`,
        seq: list.length + 1,
        kind: req.kind,
        count: pick.length,
        state: 'submitted',
        status: 'validating',
        completed: 0,
        failed: 0,
        estimate: pick.length * 0.0036,
        bound: pick.length * 0.0046,
        batchId: `batch_${list.length + 1}`,
        createdAt: Date.now()
      }
      list.unshift(c)
      get(id).locked = true
      return c
    },
    batchCancel: async (id, chunkId) => {
      log('batchCancel', id, chunkId)
      const c = (s.chunks[id] ?? []).find((x) => x.id === chunkId)!
      c.status = 'cancelling'
      emit(id)
      return c
    },
    batchTrash: async (id) => {
      log('batchTrash', id)
      const j = get(id)
      const why = trashBlock(j)
      if (why) throw new Error(why)
      const item: TrashItem = {
        id: `trash-batch-${j.id}`,
        entries: [
          { kind: 'batchJob', record: { id: j.id, name: j.name, folder: j.folder, item: '' } }
        ],
        files: [],
        label: `Batch job “${j.name}”`,
        trashedAt: Date.now()
      }
      ;(item.entries[0].record as { item: string }).item = item.id
      j.trashed = { at: item.trashedAt, item: item.id }
      trash.set([...trash.list(), item])
      emit(id)
      return item
    },
    batchSetAside: async (id) => {
      log('batchSetAside', id)
      const j = get(id)
      j.setAside = Date.now()
      emit(id)
      return j
    },
    batchResolve: async (id, chunkId) => {
      log('batchResolve', id, chunkId)
      const c = (s.chunks[id] ?? []).find((x) => x.id === chunkId)!
      c.resolvedAt = Date.now()
      emit(id)
      return c
    },
    batchChunks: async (id) => {
      shown(id, 'batchChunks')
      return [...(s.chunks[id] ?? [])]
    },
    batchThumbs: async (id, page) => {
      shown(id, 'batchThumbs')
      const done = (s.rows[id] ?? []).filter((r) => r.status === 'done')
      return {
        total: done.length,
        items: done
          .slice(page * THUMB_PAGE, (page + 1) * THUMB_PAGE)
          .map((r) => ({ id: r.id, url: PIXEL, master: r.master ?? '' }))
      }
    },
    batchOpenFolder: async (id) => log('batchOpenFolder', id),
    batchCheck: async (id) => {
      log('batchCheck', id)
      await hold(s.checkHold)
      return {
        at: Date.now(),
        checked: (s.rows[id] ?? []).filter((r) => r.status === 'done').length,
        problems: 0,
        byKind: {},
        report: 'check-report.csv'
      }
    },
    batchWriteCsv: async () => null,
    batchChooseFolder: async () => {
      log('batchChooseFolder')
      setSettings({ ...settings(), batch: { folder: FOLDER } })
      return FOLDER
    },
    onBatchChanged: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }
  }
}
