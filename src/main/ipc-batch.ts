// The Batch page and Settings → Batch (Phase 15). For the PC's window only:
// none of these channels are on the phone's allow-list (phone/rpc.ts), and
// each refuses a call from the phone anyway. A CSV is read only from a path
// the PC's own file dialog gave.

import { dialog, shell, type BrowserWindow } from 'electron'
import {
  BATCH_COMPRESSION,
  BATCH_SIZE,
  BATCH_COLUMNS,
  MAX_REFS,
  ROW_PAGE,
  THUMB_PAGE,
  type BatchJob,
  type BatchJobSettings,
  type ChunkRequest,
  type ChunkView,
  type ColumnMap,
  type CsvPick,
  type JobSummary,
  type PromptPreview,
  type RowFilter,
  type ThumbPage
} from '@shared/batch'
import type { StylePreset } from '@shared/entities'
import { handle, originOf } from './ipc-guard'
import { runCheck, type CheckSummary } from './batch/check'
import { LOG_UNREADABLE, type ChunkRecord } from './batch/log'
import type { BatchResults } from './batch/results'
import type { BatchService } from './batch/service'
import { BatchError, type BatchStore } from './batch/store'
import type { ImageBatchOps } from './providers/types'

export interface BatchIpcDeps {
  store: BatchStore
  service: BatchService
  results: BatchResults
  /** For the request preview (no key needed to build a line). */
  lines: ImageBatchOps
  presets: () => StylePreset[]
  /** A preset's reference image (option B): its bytes, type and name. */
  presetImage: (
    assetId: string
  ) => Promise<{ bytes: Uint8Array; mime: string; name: string } | null>
  window(): BrowserWindow | undefined
  fixtures: boolean
  /** Settings → Batch → main folder chosen. */
  setFolder(folder: string): void
  /** The last final check of each job (this run). */
  checks: Map<string, CheckSummary>
}

const ROW_FILTERS: RowFilter[] = [
  'all',
  'unsent',
  'sending',
  'sent',
  'done',
  'failed',
  'changed',
  'missing'
]

function str(v: unknown, what: string, max = 1000): string {
  if (typeof v !== 'string' || v.length > max) throw new BatchError(`Not a valid ${what}.`)
  return v
}

function page(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1_000_000 ? v : 0
}

function request(v: unknown): ChunkRequest {
  const r = (v ?? {}) as Record<string, unknown>
  const kind = r.kind === 'retry' || r.kind === 'redo' || r.kind === 'again' ? r.kind : 'next'
  const size =
    typeof r.size === 'number' && Number.isFinite(r.size) ? Math.floor(r.size) : undefined
  const ids = Array.isArray(r.ids)
    ? r.ids.filter((x): x is string => typeof x === 'string' && x.length <= 64).slice(0, 50_000)
    : undefined
  return { kind, ...(size !== undefined ? { size } : {}), ...(ids ? { ids } : {}) }
}

export function chunkView(c: ChunkRecord, problem?: string): ChunkView {
  return {
    id: c.id,
    seq: c.seq,
    kind: c.kind,
    count: c.ids.length,
    state: c.state,
    ...(c.remote
      ? {
          status: c.remote.status,
          completed: c.remote.completed,
          failed: c.remote.failed,
          resultsExpireAt: c.remote.resultsExpireAt ?? null
        }
      : {}),
    estimate: c.estimate,
    bound: c.bound,
    ...(c.cost !== undefined ? { cost: c.cost } : {}),
    ...(c.batchId ? { batchId: c.batchId } : {}),
    createdAt: c.createdAt,
    ...(c.endedAt ? { endedAt: c.endedAt } : {}),
    ...(c.error ? { error: c.error } : {}),
    ...(problem ? { problem } : {})
  }
}

export function registerBatchIpc(d: BatchIpcDeps): void {
  /** Every handler: the PC only. */
  const pc =
    <A extends unknown[], R>(fn: (...a: A) => R) =>
    (e: Parameters<Parameters<typeof handle>[1]>[0], ...a: A): R => {
      if (originOf(e) !== 'pc') throw new BatchError('Batch jobs are only on the PC.')
      return fn(...a)
    }
  // Paths the file dialog gave this run (a CSV is read from nowhere else).
  const picked = new Set<string>()

  const summary = async (job: BatchJob): Promise<JobSummary> => {
    const l = await d.store.log(job.id)
    const open = l.openChunks()[0]
    const counts = (await d.store.rows(job.id, 'all', 0, 1)).counts
    const check = d.checks.get(job.id)
    const csvProblem = d.results.csvProblems.get(job.id)
    return {
      job,
      counts,
      open: open ? chunkView(open, d.service.problems.get(open.id)) : null,
      ...(csvProblem ? { csvProblem } : {}),
      ...(check ? { check } : {}),
      ...(l.unreadable ? { stopped: LOG_UNREADABLE } : {})
    }
  }

  handle(
    'batch:jobs',
    pc(async () => Promise.all(d.store.list().map(summary)))
  )
  handle(
    'batch:create',
    pc(async (name: unknown) => d.store.create(str(name, 'name', 200)))
  )
  handle(
    'batch:update',
    pc(async (id: unknown, patch: unknown) => {
      const p = (patch ?? {}) as Record<string, unknown>
      const out: Partial<BatchJobSettings> = {}
      for (const k of ['template', 'model', 'quality'] as const)
        if (typeof p[k] === 'string') (out as Record<string, unknown>)[k] = p[k]
      for (const k of ['webp', 'webpLarge'] as const) if (typeof p[k] === 'boolean') out[k] = p[k]
      return d.store.update(str(id, 'job'), out)
    })
  )
  // The style: a preset's text, copied into the job (later changes to the preset don't reach it).
  handle(
    'batch:usePreset',
    pc(async (id: unknown, presetId: unknown) => {
      // Another preset: option A again (its images are chosen with batch:useRefs).
      if (presetId === null)
        return d.store.update(str(id, 'job'), {
          presetId: null,
          presetName: null,
          style: '',
          refs: []
        })
      const p = d.presets().find((x) => x.id === presetId)
      if (!p) throw new BatchError('That style preset isn’t there any more.')
      return d.store.update(str(id, 'job'), {
        presetId: p.id,
        presetName: p.name,
        style: p.text ?? '',
        refs: []
      })
    })
  )
  // Option B: the preset's first 1–2 reference images, copied into the job (off: option A).
  handle(
    'batch:useRefs',
    pc(async (id: unknown, on: unknown) => {
      const job = d.store.get(str(id, 'job'))
      if (on !== true) return d.store.update(job.id, { refs: [] })
      const p = d.presets().find((x) => x.id === job.presetId)
      const ids = (p?.references ?? []).map((r) => r.assetId).slice(0, MAX_REFS)
      if (!ids.length) throw new BatchError('This job’s style preset has no reference images.')
      const refs = []
      for (const assetId of ids) {
        const img = await d.presetImage(assetId)
        if (!img) throw new BatchError('A reference image of the preset isn’t there any more.')
        refs.push(await d.store.saveRef(job.id, img.bytes, img.mime, img.name))
      }
      return d.store.update(job.id, { refs })
    })
  )
  handle(
    'batch:pickCsv',
    pc(async (): Promise<CsvPick | null> => {
      if (d.fixtures) return null
      const w = d.window()
      const opts: Electron.OpenDialogOptions = {
        title: 'Import a CSV',
        properties: ['openFile'],
        filters: [{ name: 'CSV (UTF-8)', extensions: ['csv'] }]
      }
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
      const path = r.canceled ? undefined : r.filePaths[0]
      if (!path) return null
      const h = await d.store.readHeader(path)
      picked.add(path)
      return { path, name: path.split(/[\\/]/).pop() ?? path, ...h }
    })
  )
  handle(
    'batch:import',
    pc(async (id: unknown, path: unknown, columns: unknown) => {
      const p = str(path, 'file')
      if (!picked.has(p)) throw new BatchError('Pick the CSV with Import CSV… first.')
      const c = (columns ?? {}) as Record<string, unknown>
      const map = {} as ColumnMap
      for (const col of BATCH_COLUMNS) map[col] = str(c[col], 'column', 500)
      const r = await d.service.import(str(id, 'job'), p, map)
      if (r.ok) await d.results.writeCsv(d.store.get(str(id, 'job'))).catch(() => undefined)
      return r
    })
  )
  handle(
    'batch:rows',
    pc(async (id: unknown, filter: unknown, n: unknown) =>
      d.store.rows(
        str(id, 'job'),
        ROW_FILTERS.includes(filter as RowFilter) ? (filter as RowFilter) : 'all',
        page(n),
        ROW_PAGE
      )
    )
  )
  handle(
    'batch:preview',
    pc(async (id: unknown): Promise<PromptPreview[]> => {
      const job = d.store.get(str(id, 'job'))
      const { list } = await d.store.recipesOf(job.id)
      return list.slice(0, 3).map((r) => {
        const prompt = d.store.promptOf(job, r)
        const line = JSON.parse(
          d.lines.line({
            customId: r.id,
            model: job.model,
            prompt,
            size: BATCH_SIZE,
            quality: job.quality,
            format: 'jpeg',
            compression: BATCH_COMPRESSION,
            // Option B: shown with a stand-in id (each image is uploaded when a chunk is sent).
            ...(job.refs.length
              ? {
                  images: job.refs.map(
                    (r, i) => r.fileId ?? `(Image ${i + 1}: ${r.name}, uploaded when sent)`
                  )
                }
              : {})
          })
        ) as Record<string, unknown>
        return { id: r.id, title: r.title, prompt, request: line }
      })
    })
  )
  handle(
    'batch:plan',
    pc(async (id: unknown, req: unknown) => d.service.plan(str(id, 'job'), request(req)))
  )
  handle(
    'batch:send',
    pc(async (id: unknown, req: unknown, token: unknown) =>
      chunkView(await d.service.send(str(id, 'job'), request(req), str(token, 'estimate', 100)))
    )
  )
  handle(
    'batch:cancel',
    pc(async (id: unknown, chunk: unknown) =>
      chunkView(await d.service.cancel(str(id, 'job'), str(chunk, 'chunk', 100)))
    )
  )
  handle(
    'batch:chunks',
    pc(async (id: unknown) =>
      (await d.store.log(str(id, 'job')))
        .allChunks()
        .reverse()
        .map((c) => chunkView(c, d.service.problems.get(c.id)))
    )
  )
  handle(
    'batch:thumbs',
    pc(async (id: unknown, n: unknown): Promise<ThumbPage> => {
      const job = d.store.get(str(id, 'job'))
      const l = await d.store.log(job.id)
      const r = await d.store.rows(job.id, 'done', page(n), THUMB_PAGE)
      return {
        total: r.total,
        items: r.rows.map((row) => {
          const o = l.outcomeOf(row.id)
          const v = o?.t === 'img' ? o.sha256.slice(0, 12) : '0'
          return {
            id: row.id,
            master: row.master ?? '',
            url: `studio-batch://${job.id}/${encodeURIComponent(row.id)}?v=${v}`
          }
        })
      }
    })
  )
  handle(
    'batch:openFolder',
    pc(async (id: unknown) => {
      if (d.fixtures) return
      const err = await shell.openPath(d.store.get(str(id, 'job')).folder)
      if (err) throw new BatchError(err)
    })
  )
  handle(
    'batch:check',
    pc(async (id: unknown) => {
      const job = d.store.get(str(id, 'job'))
      const sum = await runCheck(d.store, job)
      d.checks.set(job.id, sum)
      return sum
    })
  )
  handle(
    'batch:writeCsv',
    pc(async (id: unknown) => {
      const job = d.store.get(str(id, 'job'))
      await d.results.writeCsv(job)
      return d.results.csvProblems.get(job.id) ?? null
    })
  )
  handle(
    'batch:chooseFolder',
    pc(async () => {
      if (d.fixtures) return null
      const w = d.window()
      const opts: Electron.OpenDialogOptions = {
        title: 'Choose the main folder for batch jobs',
        properties: ['openDirectory', 'createDirectory']
      }
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
      const folder = r.canceled ? undefined : r.filePaths[0]
      if (!folder) return null
      d.setFolder(folder)
      return folder
    })
  )
}
