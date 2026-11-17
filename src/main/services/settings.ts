// The app's settings (settings.json). Every change is validated (merged over
// the current settings, then the whole checked) before it's saved.

import { applySettingsPatch, loadSettings } from '@shared/settings-schema'
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types'
import { JsonStore } from '../core/json-store'

export class SettingsService {
  private readonly store: JsonStore<AppSettings>
  private listeners = new Set<(s: AppSettings, prev: AppSettings) => void>()

  constructor(path: string, roots: readonly string[]) {
    this.store = new JsonStore<AppSettings>(path, roots, () => structuredClone(DEFAULT_SETTINGS), {
      parse: loadSettings
    })
  }

  async load(): Promise<AppSettings> {
    return this.store.load()
  }

  get value(): AppSettings {
    return this.store.value
  }

  /** Validate and save a change; returns the saved settings. Throws SettingsError when invalid. */
  update(patch: unknown): AppSettings {
    const prev = this.store.value
    const next = applySettingsPatch(prev, patch)
    this.store.set(next)
    for (const l of this.listeners) l(next, prev)
    return next
  }

  onChange(fn: (s: AppSettings, prev: AppSettings) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}
