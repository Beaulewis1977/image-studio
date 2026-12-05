// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// A small JSON file store with atomic writes (write a temp file, then rename),
// debounced saves that retry, and a corrupt file kept aside (never deleted).

import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { assertRealInside } from './safe-paths'
import { guardWrite } from './write-guard'
import { log } from './logger'

/** Write `data` to `path` atomically. `roots`: the folders writes may go to. */
/** Flush a folder's entries (the rename) to disk where the platform allows it (not on Windows). */
async function syncDir(dir: string): Promise<void> {
  if (process.platform === 'win32') return // NTFS journals the rename itself; folders can't be fsynced here
  const fh = await open(dir, 'r').catch(() => null)
  if (!fh) return
  await fh.sync().catch(() => undefined)
  await fh.close().catch(() => undefined)
}

/** What writeFileAtomic writes: the whole content, or its pieces in order (never joined in memory). */
export type AtomicData = string | Uint8Array | AsyncIterable<string>

export function writeFileAtomic(
  path: string,
  data: AtomicData,
  roots: readonly string[]
): Promise<void> {
  // Never cut short by a forced quit: finished, or not started (the old file stays).
  return guardWrite(() => writeAtomicNow(path, data, roots))
}

async function writeAtomicNow(
  path: string,
  data: AtomicData,
  roots: readonly string[]
): Promise<void> {
  await assertRealInside(path, roots)
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  // Durable: the new content is on disk (fsync) before it replaces the old
  // file, so a power cut leaves the old file or the new one, never a lost write.
  const fh = await open(tmp, 'wx')
  try {
    if (typeof data === 'string' || data instanceof Uint8Array)
      await fh.writeFile(data, typeof data === 'string' ? 'utf8' : undefined)
    else for await (const piece of data) await fh.writeFile(piece, 'utf8')
    await fh.sync()
  } finally {
    await fh.close()
  }
  let lastErr: unknown
  // Windows can briefly lock files (antivirus, indexer); retry the rename.
  for (let i = 0; i < 5; i++) {
    try {
      await rename(tmp, path)
      await syncDir(dirname(path))
      return
    } catch (err) {
      lastErr = err
      await new Promise((r) => setTimeout(r, 50 * (i + 1)))
    }
  }
  await unlink(tmp).catch(() => undefined)
  throw lastErr
}

export interface JsonStoreOptions<T> {
  /** Turn what was read from disk into valid data (defaults filled in, bad values dropped). */
  parse?: (raw: unknown) => T
  /** Delay before a change is saved, in ms. */
  debounceMs?: number
}

export class JsonStore<T extends object> {
  private data: T
  private saveTimer: NodeJS.Timeout | undefined
  private saving: Promise<void> = Promise.resolve()
  /** Failed saves in a row (for the retry delay). */
  private failures = 0
  private readonly parse: (raw: unknown) => T

  constructor(
    readonly path: string,
    private readonly roots: readonly string[],
    private readonly defaults: () => T,
    private readonly opts: JsonStoreOptions<T> = {}
  ) {
    this.data = defaults()
    this.parse =
      opts.parse ??
      ((raw) =>
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? { ...this.defaults(), ...(raw as T) }
          : this.defaults())
  }

  get value(): T {
    return this.data
  }

  async load(): Promise<T> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
        log.warn(`Couldn't read ${this.path}: ${(err as Error).message}`)
      this.data = this.defaults()
      return this.data
    }
    try {
      this.data = this.parse(JSON.parse(text) as unknown)
    } catch {
      // Keep the unreadable file for inspection instead of discarding it.
      const backup = `${this.path}.corrupt-${Date.now()}`
      await rename(this.path, backup).catch(() => undefined)
      log.warn(`${this.path} couldn't be read; kept as ${backup}`)
      this.data = this.defaults()
    }
    return this.data
  }

  /** Replace the data (saved after the debounce). */
  set(data: T): void {
    this.data = data
    this.scheduleSave()
  }

  update(mutator: (data: T) => void): void {
    mutator(this.data)
    this.scheduleSave()
  }

  private scheduleSave(delay = this.opts.debounceMs ?? 150): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.flush().catch((err: unknown) => {
        // The changes stay in memory: try again a little later (the file may be
        // locked by a virus scanner, or the disk full), unless a newer save is
        // already scheduled.
        log.warn(`Couldn't save ${this.path}: ${(err as Error).message}`)
        if (!this.saveTimer) this.scheduleSave(Math.min(60_000, 2_000 * 2 ** this.failures))
      })
    }, delay)
  }

  /**
   * Write the current data. Writes run one after another; a failed write is
   * reported to its caller but never blocks the ones after it.
   */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    const snapshot = JSON.stringify(this.data, null, 2)
    const write = this.saving.then(() => writeFileAtomic(this.path, snapshot, this.roots))
    this.saving = write.then(
      () => {
        this.failures = 0
      },
      () => {
        this.failures++
      }
    )
    return write
  }

  /** Wait for saves under way (and a scheduled one). */
  async idle(): Promise<void> {
    if (this.saveTimer) await this.flush().catch(() => undefined)
    await this.saving
  }
}
