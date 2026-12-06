// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Newline-delimited JSON files in the app's data folder: one JSON value per
// line, read defensively (a torn last line is skipped), appended (optionally
// synced to disk), or rewritten atomically.

import { mkdir, open, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeFileAtomic } from './json-store'
import { assertRealInside } from './safe-paths'
import { guardWrite } from './write-guard'

export async function readNdjson<T>(
  path: string
): Promise<{ rows: T[]; bytes: number; unreadable?: boolean }> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    // A file that isn't there is empty; one that's there but can't be read says so.
    const missing = (err as NodeJS.ErrnoException)?.code === 'ENOENT'
    return { rows: [], bytes: 0, ...(missing ? {} : { unreadable: true }) }
  }
  const rows: T[] = []
  for (const line of text.split('\n')) {
    const l = line.trim()
    if (!l) continue
    try {
      rows.push(JSON.parse(l) as T)
    } catch {
      // A torn last line (e.g. power loss during an append) is skipped.
    }
  }
  return { rows, bytes: Buffer.byteLength(text) }
}

export async function writeNdjson(
  path: string,
  rows: unknown[],
  roots: readonly string[]
): Promise<void> {
  const body = rows.map((r) => JSON.stringify(r)).join('\n')
  await writeFileAtomic(path, body ? body + '\n' : '', roots)
}

/**
 * Append rows. A torn last line (power loss mid-append) would swallow the
 * first new row, so it's ended first: only the torn line is lost. `sync`:
 * the rows are on disk (fsync) before this resolves. `existing`: never make
 * the file (a record that went missing stays missing: this throws).
 */
export function appendNdjson(
  path: string,
  rows: unknown[],
  roots: readonly string[],
  sync = false,
  existing = false
): Promise<number> {
  if (!rows.length) return Promise.resolve(0)
  // Never cut short by a forced quit (a torn row is skipped when read, but the
  // row would be lost): finished, or not started.
  return guardWrite(() => appendNow(path, rows, roots, sync, existing))
}

async function appendNow(
  path: string,
  rows: unknown[],
  roots: readonly string[],
  sync: boolean,
  existing: boolean
): Promise<number> {
  await assertRealInside(path, roots)
  if (!existing) await mkdir(dirname(path), { recursive: true })
  const fh = await open(path, existing ? 'r+' : 'a+')
  try {
    const { size } = await fh.stat()
    let lead = ''
    if (size > 0) {
      const buf = Buffer.alloc(1)
      await fh.read(buf, 0, 1, size - 1)
      if (buf[0] !== 0x0a) lead = '\n'
    }
    const text = lead + rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
    const data = Buffer.from(text, 'utf8')
    let done = 0
    while (done < data.length) {
      // 'r+' writes where it's told (the end); 'a+' always appends.
      const at = existing ? size + done : null
      const { bytesWritten } = await fh.write(data, done, data.length - done, at)
      if (!(bytesWritten > 0)) throw new Error('The disk took no more data (is it full?)')
      done += bytesWritten
    }
    if (sync) await fh.sync()
    return data.length
  } finally {
    await fh.close()
  }
}

/**
 * `fn` runs at once when it hasn't run for `wait` ms, otherwise once at the
 * end of that interval (however many calls came in between); the last call
 * is never lost. Adapted from the dashboard's coalesce().
 */
export function coalesce(
  fn: () => void,
  wait: number
): (() => void) & { flush(): void; cancel(): void } {
  let last = -Infinity
  let timer: NodeJS.Timeout | undefined
  const run = (): void => {
    timer = undefined
    last = Date.now()
    fn()
  }
  const call = (): void => {
    if (timer) return
    const due = last + wait - Date.now()
    if (due <= 0) run()
    else timer = setTimeout(run, due)
  }
  call.flush = (): void => {
    if (!timer) return
    clearTimeout(timer)
    run()
  }
  call.cancel = (): void => {
    if (timer) clearTimeout(timer)
    timer = undefined
  }
  return call
}
