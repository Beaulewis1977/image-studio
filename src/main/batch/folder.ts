// The one folder rule for batch jobs (Phase 15, like 1.7.2's delete rule).
// Every write, move and thumbnail read in a job's folder checks first:
//  - the job's folder is a real folder (no link or junction), and its real
//    path is inside the real path of the main folder it was made in;
//  - the target's real parent folder is inside the job's folder's real path,
//    and the target itself is no link.
// Anything else is refused. The app's own files there (results.csv,
// check-report.csv) are written only over the file the app wrote last (its
// SHA-256): any other file there is moved into replaced\<date>\ first. Temp
// files in the data folder are removed only through the delete rule.

import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { uniqueName } from '@shared/naming'
import type { BatchJob, OwnFile } from '@shared/batch'
import { mayRemove, removeFile, sha256File } from '../core/delete-check'
import { moveNoOverwrite } from '../core/file-moves'
import { writeFileAtomic } from '../core/json-store'
import { assertRealInside, isInside, UnsafeWriteError } from '../core/safe-paths'

const refuse = (target: string): never => {
  throw new UnsafeWriteError(`Refusing to touch a file outside the job’s folder: ${target}`)
}

/** The job's folder's real path, if the rule allows it (else it throws). */
async function realJobFolder(folder: string): Promise<string> {
  const st = await lstat(folder).catch(() => null)
  if (!st || !st.isDirectory() || st.isSymbolicLink()) refuse(folder)
  const [real, main] = await Promise.all([
    realpath(folder).catch(() => null),
    realpath(dirname(folder)).catch(() => null)
  ])
  if (!real || !main || !isInside(real, main) || real.toLowerCase() === main.toLowerCase())
    refuse(folder)
  return real as string
}

/** May the app write, move or read `target` in the job's folder? Throws if not. */
export async function assertJobPath(folder: string, target: string): Promise<void> {
  await realJobFolder(folder)
  await assertRealInside(target, [folder])
}

/** `assertJobPath`, then the folder `dir` (in the job's folder) made. */
export async function jobDir(folder: string, dir: string): Promise<void> {
  await assertJobPath(folder, join(dir, 'x'))
  await mkdir(dir, { recursive: true })
}

const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex')

/**
 * A master for the Batch page (studio-batch://): only through the folder
 * rule, a regular file, and only if its bytes are the ones recorded.
 */
export async function readJobFile(
  folder: string,
  target: string,
  sum: string
): Promise<Buffer | null> {
  try {
    const real = await realJobFolder(folder)
    await assertRealInside(target, [folder])
    const st = await lstat(target)
    if (!st.isFile()) return null
    const file = await realpath(target)
    if (!isInside(file, real) || file.toLowerCase() === real.toLowerCase()) return null
    const bytes = await readFile(file)
    return sha256(bytes) === sum ? bytes : null
  } catch {
    return null
  }
}

/** YYYY-MM-DD (local), for replaced\<date>\. */
export function dayStamp(t: number): string {
  const d = new Date(t)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Move a file of the job's folder (`rel`, e.g. masters\RS-1.jpg) into replaced\<date>\ (never deleted, never over a file). */
export async function moveToReplaced(folder: string, rel: string, now: number): Promise<void> {
  const from = join(folder, rel)
  await assertJobPath(folder, from)
  if (!(await lstat(from).catch(() => null))) return
  const dir = join(folder, 'replaced', dayStamp(now), dirname(rel))
  await jobDir(folder, dir)
  const taken = new Set((await readdir(dir)).map((n) => n.toLowerCase()))
  const name = basename(rel)
  const dot = name.lastIndexOf('.')
  const free = uniqueName(
    dot > 0 ? name.slice(0, dot) : name,
    dot > 0 ? name.slice(dot + 1) : '',
    (n) => taken.has(n.toLowerCase())
  )
  await assertJobPath(folder, join(dir, free))
  await moveNoOverwrite(from, join(dir, free))
}

/** One writer at a time per file. */
const writing = new Map<string, Promise<unknown>>()

/**
 * Write results.csv or check-report.csv in the job's folder. A file there
 * that isn't the one the app wrote last (by SHA-256) is moved into
 * replaced\<date>\ first; then the new one is written (atomic) and its
 * SHA-256 recorded with `recorded`.
 */
export function writeOwnFile(
  job: BatchJob,
  name: OwnFile,
  text: () => Promise<string>,
  recorded: (sum: string) => Promise<void>,
  now: number
): Promise<void> {
  const target = join(job.folder, name)
  const key = target.toLowerCase()
  const run = (writing.get(key) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      await assertJobPath(job.folder, target)
      const body = await text()
      const st = await lstat(target).catch(() => null)
      if (st && !st.isFile()) throw new Error(`${name} in the job’s folder isn’t a file.`)
      if (st) {
        const there = await sha256File(target)
        if (!there || there !== job.written?.[name]) await moveToReplaced(job.folder, name, now)
      }
      await writeFileAtomic(target, body, [job.folder])
      await recorded(sha256(body))
    })
  writing.set(key, run)
  const done = (): void => {
    if (writing.get(key) === run) writing.delete(key)
  }
  run.then(done, done)
  return run
}

/** Remove one of the app's temp files in the data folder (only through the delete rule). */
export async function removeTemp(dataDir: string, file: string): Promise<void> {
  if ((await mayRemove(file, dirname(file), [dataDir])) === 'yes') await removeFile(file)
}
