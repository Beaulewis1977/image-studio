// The app's settings (settings.json). Every change is validated (merged over
// the current settings, then the whole checked) before it's saved.
//
// Upgrades (e.g. version 1 → 2 in Phase 2): a copy of the old file is saved
// first, next to it (settings.v1-backup.json, or …-backup (2).json if that
// name is taken), and never deleted automatically. Until that copy exists the
// old file is never overwritten: the upgraded settings are used, but a change
// isn't saved (and says why) while the copy can't be written.

import { constants } from 'node:fs'
import { copyFile, readFile } from 'node:fs/promises'
import { guardWrite } from '../core/write-guard'
import { dirname, join } from 'node:path'
import {
  applySettingsPatch,
  loadSettings,
  migrateSettings,
  SettingsError
} from '@shared/settings-schema'
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types'
import { JsonStore } from '../core/json-store'
import { log } from '../core/logger'
import { assertRealInside } from '../core/safe-paths'

export class SettingsService {
  private readonly store: JsonStore<AppSettings>
  private listeners = new Set<(s: AppSettings, prev: AppSettings) => void>()
  /** The version the file on disk was upgraded from, while its backup isn't written yet. */
  private pendingBackup: number | null = null
  /** Where the old file's copy was saved (shown in Settings → Advanced). */
  backupPath: string | null = null
  /** Changes are saved one at a time, each from the settings the one before it left (1.9.2). */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    readonly path: string,
    private readonly roots: readonly string[]
  ) {
    this.store = new JsonStore<AppSettings>(path, roots, () => structuredClone(DEFAULT_SETTINGS), {
      parse: (raw) => loadSettings(migrateSettings(raw).value)
    })
  }

  async load(): Promise<AppSettings> {
    let from: number | null = null
    try {
      from = migrateSettings(JSON.parse(await readFile(this.path, 'utf8')) as unknown).from
    } catch {
      // No file yet, or unreadable (JsonStore keeps an unreadable file aside).
    }
    const value = await this.store.load()
    if (from !== null) {
      this.pendingBackup = from
      if (await this.backup()) await this.store.flush().catch(() => undefined)
    }
    return value
  }

  /** Copy the old file before its first overwrite. Never overwrites an earlier copy. */
  private async backup(): Promise<boolean> {
    const from = this.pendingBackup
    if (from === null) return true
    const dir = dirname(this.path)
    for (let i = 1; i < 1000; i++) {
      const target = join(dir, `settings.v${from}-backup${i === 1 ? '' : ` (${i})`}.json`)
      try {
        await assertRealInside(target, this.roots)
        await guardWrite(() => copyFile(this.path, target, constants.COPYFILE_EXCL))
        this.pendingBackup = null
        this.backupPath = target
        log.info(`Settings upgraded from version ${from}; the old file was copied to ${target}`)
        return true
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue
        log.warn(`Couldn’t back up the old settings: ${(err as Error).message}`)
        return false
      }
    }
    return false
  }

  get value(): AppSettings {
    return this.store.value
  }

  /**
   * Validate and save a change: it applies as soon as the changes before it
   * are saved, and resolves with the saved settings once they're on disk
   * (1.9.2: before, it said "saved" first and wrote the file 150 ms later, so
   * a write that failed, the disk full say, was only logged, and the old
   * settings, limits and budgets included, came back at the next start). If
   * it can't be written, the change is undone (everything that follows the
   * settings is told) and it rejects with a SettingsError, as for an invalid
   * change.
   */
  update(patch: unknown): Promise<AppSettings> {
    const run = this.queue.then(() => this.updateNow(patch))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async updateNow(patch: unknown): Promise<AppSettings> {
    if (this.pendingBackup !== null)
      throw new SettingsError(
        'Your settings from the previous version couldn’t be backed up yet, so changes aren’t saved. Check that the data folder can be written, then restart the app.'
      )
    const prev = this.store.value
    const next = applySettingsPatch(prev, patch)
    this.store.set(next)
    for (const l of this.listeners) l(next, prev)
    try {
      await this.store.flush()
    } catch (err) {
      // Not saved: nothing changes.
      this.store.set(prev)
      for (const l of this.listeners) l(prev, next)
      throw new SettingsError(
        `The setting couldn’t be saved (${(err as Error).message}), so nothing changed. Check that the data folder can be written (is the disk full?), then try again.`
      )
    }
    return next
  }

  onChange(fn: (s: AppSettings, prev: AppSettings) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  async flush(): Promise<void> {
    // The old file is never overwritten before its backup exists.
    if (this.pendingBackup !== null && !(await this.backup())) return
    await this.store.idle()
  }
}
