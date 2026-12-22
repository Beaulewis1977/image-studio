// A copy the app makes in its data folder (an image, file or audio you attach,
// a copy without location, a mask) and its record are saved together, or not
// at all (1.12.1). When the record can't be saved, it's taken back and the
// copy just written is removed, through the app's one delete rule
// (core/delete-check.ts): only that file, with exactly the bytes written.
// Your own file is only ever read. A copy that can't be removed keeps its
// record (the store saves it as soon as it can), so no file is left that the
// app doesn't know. Generated images aren't saved here: they were paid for,
// and are never removed (image-store.ts).

import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Asset } from '@shared/entities'
import { mayDelete, removeFile, Uses } from '../core/delete-check'
import { writeFileAtomic } from '../core/json-store'
import { log } from '../core/logger'
import type { Database } from '../services/db'

export const COPY_NOT_SAVED =
  'The app couldn’t save its record of this file, so nothing was attached (your own file isn’t changed). Try again.'

const queues = new WeakMap<Database, Promise<unknown>>()

/**
 * Run `fn` after the ones before it: looking for a copy the app already has,
 * and saving a new one, never overlap (a copy being taken back is never
 * handed out, and the same file attached twice at once is one copy).
 */
export function oneCopyAtATime<T>(db: Database, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(db) ?? Promise.resolve()).then(fn)
  queues.set(
    db,
    run.catch(() => undefined)
  )
  return run
}

/**
 * May a copy the app made before be used again? Only while its file is there
 * (false: the caller makes it again; nothing is ever written over a file),
 * and only once its record is saved: it may still be waiting to be.
 */
export async function reusable(
  db: Database,
  copy: Asset,
  fail: (message: string) => Error
): Promise<boolean> {
  if (!(await stat(copy.path).catch(() => null))?.isFile()) return false
  await db.assets.flush().catch((err: Error) => {
    log.warn(`A copy’s record couldn’t be saved: ${err.message}`)
    throw fail(COPY_NOT_SAVED)
  })
  return true
}

/**
 * The first of the app's copies of one thing that may be used again, or
 * undefined (make a new one): an older record whose file is gone never hides
 * a newer copy that's there.
 */
export async function firstReusable(
  db: Database,
  copies: readonly Asset[],
  fail: (message: string) => Error
): Promise<Asset | undefined> {
  for (const c of copies) if (await reusable(db, c, fail)) return c
  return undefined
}

/** Write a new copy (`asset.path`) and save its record; see above. `fail`: the error thrown when it can't be. */
export async function saveCopy(
  db: Database,
  dataDir: string,
  asset: Asset,
  bytes: Uint8Array,
  fail: (message: string) => Error
): Promise<void> {
  await writeFileAtomic(asset.path, bytes, [dataDir])
  db.assets.put(asset)
  try {
    await db.assets.flush()
  } catch (err) {
    log.warn(`A copy’s record couldn’t be saved: ${(err as Error).message}`)
    db.assets.remove(asset.id)
    const sha = createHash('sha256').update(bytes).digest('hex')
    const used = new Uses(db.assets.list().map((a) => a.path))
    const may = await mayDelete(asset.path, dirname(asset.path), [dataDir], sha, used)
    if (may !== 'gone' && !(may === 'yes' && (await removeFile(asset.path)))) db.assets.put(asset)
    throw fail(COPY_NOT_SAVED)
  }
}
