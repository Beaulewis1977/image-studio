// The one folder rule for batch jobs (Phase 15, like 1.7.2's delete rule).
// A job records its folder's real path and its main folder's real path when
// it's made. Every write, move, append and read in a job's folder checks first:
//  - the job's folder is a real folder (no link or junction), and its real
//    path and its main folder's real path are still the ones recorded (if the
//    main folder's real path changes, the job pauses);
//  - nothing between the job's folder and the target is a link or junction,
//    nor is the target itself, and its real parent is inside the job's folder.
// Anything else is refused. The app's own files there (results.csv,
// check-report.csv) are written only over the file the app wrote last (its
// SHA-256): any other file there is moved into replaced\<date>\ first. Temp
// files in the data folder are removed only through the delete rule; files
// left in a job's folder are reported, never deleted.

import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { uniqueName } from '@shared/naming'
import type { BatchJob, OwnFile } from '@shared/batch'
import { mayRemove, removeFile, sha256File } from '../core/delete-check'
import { moveNoOverwrite } from '../core/file-moves'
import { writeFileAtomic } from '../core/json-store'
import { assertRealInside, isInside, UnsafeWriteError } from '../core/safe-paths'

/** What the rule needs of a job: its folder and the real paths recorded when it was made. */
export type JobPaths = Pick<BatchJob, 'folder' | 'folderReal' | 'mainReal'>

const refuse = (target: string): never => {
  throw new UnsafeWriteError(`Refusing to touch a file outside the job’s folder: ${target}`)
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** The job's folder's real path, if the rule allows it (else it throws). */
async function realJobFolder(job: JobPaths): Promise<string> {
  const { folder, folderReal, mainReal } = job
  if (!folderReal || !mainReal) refuse(folder)
  const st = await lstat(folder).catch(() => null)
  if (!st || !st.isDirectory() || st.isSymbolicLink()) refuse(folder)
  const [real, main] = await Promise.all([
    realpath(folder).catch(() => null),
    realpath(dirname(folder)).catch(() => null)
  ])
  if (!real || !main || !same(real, folderReal as string) || !same(main, mainReal as string))
    refuse(folder)
  if (!isInside(real as string, main as string) || same(real as string, main as string))
    refuse(folder)
  return real as string
}

/** Why the job is paused because of its folder (moved, a link, or the main folder changed), or null. */
export async function folderProblem(job: JobPaths): Promise<string | null> {
  try {
    await realJobFolder(job)
    return null
  } catch {
    return `The job’s folder (${job.folder}) or its main folder isn’t where it was when the job was made (moved, renamed, or now a link), so the job is paused: nothing is sent, checked or saved for it until it’s back as it was.`
  }
}

/** May the app write, move, append or read `target` in the job's folder? Throws if not. */
export async function assertJobPath(job: JobPaths, target: string): Promise<void> {
  await realJobFolder(job)
  const rel = relative(job.folder, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) refuse(target)
  // No link or junction anywhere from the job's folder down to the target.
  let cur = job.folder
  for (const part of rel.split(sep)) {
    cur = join(cur, part)
    const st = await lstat(cur).catch(() => null)
    if (!st) break
    if (st.isSymbolicLink()) refuse(target)
  }
  await assertRealInside(target, [job.folder])
}

/** A folder's entries in the job's folder (the job's folder itself, or one in it), through the rule. */
export async function listJobDir(job: JobPaths, dir: string): Promise<Dirent[]> {
  if (same(dir, job.folder)) await realJobFolder(job)
  else await assertJobPath(job, dir)
  return readdir(dir, { withFileTypes: true }).catch(() => [])
}

/** Open a file in the job's folder for reading, through the rule (null: not there). */
export async function openJobFile(job: JobPaths, target: string): Promise<FileHandle | null> {
  await assertJobPath(job, target)
  return open(target, 'r').catch(() => null)
}

/** `assertJobPath`, then the folder `dir` (in the job's folder) made. */
export async function jobDir(job: JobPaths, dir: string): Promise<void> {
  await assertJobPath(job, join(dir, 'x'))
  await mkdir(dir, { recursive: true })
}

const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex')

/**
 * A master for the Batch page (studio-batch://): only through the folder
 * rule, a regular file, and only if its bytes are the ones recorded.
 */
export async function readJobFile(
  job: JobPaths,
  target: string,
  sum: string
): Promise<Buffer | null> {
  try {
    const real = await realJobFolder(job)
    await assertJobPath(job, target)
    const st = await lstat(target)
    if (!st.isFile()) return null
    const file = await realpath(target)
    if (!isInside(file, real) || same(file, real)) return null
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
export async function moveToReplaced(job: JobPaths, rel: string, now: number): Promise<void> {
  const from = join(job.folder, rel)
  await assertJobPath(job, from)
  if (!(await lookUp(from))) return
  const dir = join(job.folder, 'replaced', dayStamp(now), dirname(rel))
  await jobDir(job, dir)
  const taken = new Set((await readdir(dir)).map((n) => n.toLowerCase()))
  const name = basename(rel)
  const dot = name.lastIndexOf('.')
  const free = uniqueName(
    dot > 0 ? name.slice(0, dot) : name,
    dot > 0 ? name.slice(dot + 1) : '',
    (n) => taken.has(n.toLowerCase())
  )
  await assertJobPath(job, join(dir, free))
  await moveNoOverwrite(from, join(dir, free))
}

/** Errors that mean "busy": open in another program, or the folder doesn't allow changes. */
export const isBusy = (err: unknown): boolean =>
  ['EBUSY', 'EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException | null)?.code ?? '')

const busy = (path: string): Error =>
  Object.assign(new Error(`${basename(path)} is busy (open in another program, or not allowed).`), {
    code: 'EBUSY'
  })

/**
 * Is a file there? Only a real ENOENT means no file; any other failure
 * looking it up is "busy": nothing is written, renamed, archived or moved.
 */
async function lookUp(path: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw busy(path)
  }
}

/** One writer at a time per file. */
const writing = new Map<string, Promise<unknown>>()

/** Is results.csv or check-report.csv being written (or waiting to be) for this job right now? */
export function writingIn(job: BatchJob): boolean {
  const own: OwnFile[] = ['results.csv', 'check-report.csv']
  return own.some((n) => writing.has(join(job.folder, n).toLowerCase()))
}

/**
 * Write results.csv or check-report.csv in the job's folder, one writer at a
 * time per file: `text` (everything it reads included) runs inside the queue,
 * so an older snapshot never lands over a newer one. A file there that isn't
 * the one the app wrote last (by SHA-256) is moved into replaced\<date>\
 * first; then the new one is written (atomic: a temp file renamed over the
 * old one, never half a file) and its SHA-256 recorded with `recorded`.
 * Written only when its contents change. One that can't be looked up (any
 * error but ENOENT) or read is busy: left exactly as it is (an EBUSY error;
 * nothing written, renamed, archived or moved), tried again next time.
 * These files belong to the app (a known limit: keep your own edits in a
 * copy).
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
      await assertJobPath(job, target)
      const body = await text()
      const st = await lookUp(target)
      if (st && !st.isFile()) throw new Error(`${name} in the job’s folder isn’t a file.`)
      if (st) {
        const there = await sha256File(target)
        // There but unreadable: busy. Nothing is moved or written.
        if (!there) throw busy(target)
        // The app's own file with the same contents: nothing to write.
        if (there === job.written?.[name] && there === sha256(body)) return
        if (there !== job.written?.[name]) await moveToReplaced(job, name, now)
      }
      await assertJobPath(job, target)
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
