// A job's final check (Phase 15): every finished recipe has its master (and
// WebP copies if they're on), each name is exactly its ID, each size is what
// was asked for (1600 × 1200; 1200 × 900 and 1600 × 1200 for the WebPs), no
// ID twice, no file in masters\ or web\ that no recipe owns, no master
// missing, and files left by an interrupted save (reported, never deleted).
// Written as check-report.csv in the job's folder (a check-report.csv there
// the app didn't write last is moved into replaced\<date>\ first); only
// headers are read (a few KB of each file). Every read and listing goes
// through the job's folder rule (recorded real paths, no links). The whole check, the scan
// included, runs inside the report's writer queue, so an older check never
// lands over a newer one.

import { basename, join } from 'node:path'
import { BATCH_HEIGHT, BATCH_WIDTH, idKey, type BatchJob } from '@shared/batch'
import { imageSize } from '../chat/image-store'
import { isBusy, listJobDir, openJobFile, writeOwnFile, type JobPaths } from './folder'
import { csvLine, WEBP } from './results'
import { BatchError, type BatchStore } from './store'

/** A file a save or a write left when it was cut short (the app's own temporary names). */
const LEFT_OVER = /\.(part|tmp)$/i

/** check-report.csv busy (open in another program, or the folder doesn't allow changes): nothing else fails. */
export const REPORT_BUSY =
  'check-report.csv couldn’t be updated: it may be open in another program, or the folder may not allow changes. Run Final check again once that’s fixed.'

export interface CheckSummary {
  at: number
  /** Finished recipes checked. */
  checked: number
  problems: number
  /** Problems by kind ("missing", "size"…). */
  byKind: Record<string, number>
  /** The report's path in the job's folder. */
  report: string
}

/** An image's size from its first bytes, read through the folder rule ('gone': not there). */
async function header(
  job: JobPaths,
  path: string
): Promise<{ width: number; height: number } | null | 'gone'> {
  const fh = await openJobFile(job, path)
  if (!fh) return 'gone'
  try {
    const buf = Buffer.alloc(256 * 1024)
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    return imageSize(buf.subarray(0, bytesRead)) ?? null
  } finally {
    await fh.close()
  }
}

/** The files in a folder of the job's, listed through the folder rule. */
async function names(job: JobPaths, dir: string): Promise<string[]> {
  return (await listJobDir(job, dir)).filter((e) => e.isFile()).map((e) => e.name)
}

export async function runCheck(
  store: BatchStore,
  job: BatchJob,
  now = Date.now()
): Promise<CheckSummary> {
  // A stopped or set-aside job's folder is never written to (no report).
  if (store.inactive(job))
    throw new BatchError(
      'This job is stopped or set aside: nothing is written to its folder (no check report).'
    )
  let summary: CheckSummary | null = null
  try {
    await writeOwnFile(
      job,
      'check-report.csv',
      async () => {
        const r = await scan(store, job)
        summary = {
          at: now,
          checked: r.checked,
          problems: r.rows.length - 1,
          byKind: r.byKind,
          report: 'check-report.csv'
        }
        return r.rows.join('')
      },
      (sum) => store.setWritten(job.id, 'check-report.csv', sum),
      now
    )
  } catch (err) {
    if (isBusy(err)) throw new BatchError(REPORT_BUSY)
    throw err
  }
  return summary as unknown as CheckSummary
}

async function scan(
  store: BatchStore,
  job: BatchJob
): Promise<{ rows: string[]; checked: number; byKind: Record<string, number> }> {
  const l = await store.log(job.id)
  const { list } = await store.recipesOf(job.id)
  const rows: string[] = [csvLine(['problem', 'recipe_id', 'file', 'details'])]
  const byKind: Record<string, number> = {}
  const add = (kind: string, id: string, file: string, details: string): void => {
    byKind[kind] = (byKind[kind] ?? 0) + 1
    rows.push(csvLine([kind, id, file, details]))
  }
  // IDs twice (ignoring case): the import refuses them, so this is a last guard.
  const seen = new Set<string>()
  for (const r of list) {
    if (seen.has(idKey(r.id))) add('duplicate', r.id, '', 'The same ID is in the CSV twice.')
    seen.add(idKey(r.id))
  }
  const owned = new Set<string>()
  let checked = 0
  for (const o of l.outcomes()) {
    if (o.t !== 'img' || l.statusOf(o.id) !== 'done') continue
    checked++
    owned.add(o.master.toLowerCase())
    if (o.clash)
      add(
        'clash',
        o.id,
        o.master,
        `masters\\${o.id}.jpg was already a file the app didn’t make; this image was saved here instead.`
      )
    const want = `${o.id}.jpg`
    if (!o.clash && basename(o.master) !== want)
      add('name', o.id, o.master, `The file should be named ${want}.`)
    const size = await header(job, join(job.folder, o.master))
    if (size === 'gone') add('missing', o.id, o.master, 'The master isn’t in the folder.')
    else if (!size) add('unreadable', o.id, o.master, 'Not a readable image.')
    else if (size.width !== BATCH_WIDTH || size.height !== BATCH_HEIGHT)
      add(
        'size',
        o.id,
        o.master,
        `${size.width} × ${size.height} (asked for ${BATCH_WIDTH} × ${BATCH_HEIGHT}).`
      )
    const copies: [boolean, string | undefined, string, number, number][] = [
      [job.webp, o.webp, `web\\${o.id}.webp`, WEBP.width, WEBP.height],
      [job.webp && job.webpLarge, o.webpLarge, `web-large\\${o.id}.webp`, BATCH_WIDTH, BATCH_HEIGHT]
    ]
    for (const [on, file, expected, w, h] of copies) {
      if (file) owned.add(file.toLowerCase())
      if (!on || o.clash) continue
      if (!file) {
        add('missing', o.id, expected, o.webpError ?? 'No WebP copy was made.')
        continue
      }
      const s = await header(job, join(job.folder, file))
      if (s === 'gone') add('missing', o.id, file, 'The WebP copy isn’t in the folder.')
      else if (!s || s.width !== w || s.height !== h)
        add(
          'size',
          o.id,
          file,
          s ? `${s.width} × ${s.height} (should be ${w} × ${h}).` : 'Not a readable image.'
        )
    }
  }
  // Files no finished recipe owns, and files a cut-short save left (never deleted).
  for (const folder of ['masters', 'web', 'web-large', 'clashes'])
    for (const name of await names(job, join(job.folder, folder))) {
      const file = `${folder}\\${name}`
      if (owned.has(file.toLowerCase())) continue
      if (LEFT_OVER.test(name))
        add('leftover', '', file, 'A file left by an interrupted save (the app never deletes it).')
      else add('orphan', name.replace(/\.[^.]*$/, ''), file, 'No finished recipe has this file.')
    }
  for (const name of await names(job, job.folder))
    if (LEFT_OVER.test(name))
      add('leftover', '', name, 'A file left by an interrupted write (the app never deletes it).')
  return { rows, checked, byKind }
}
