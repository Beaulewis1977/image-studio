// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Moving to and saving settings from anywhere: links into the Settings page,
// and saving or resetting settings (with what Undo needs).

import { resetPatch, undoPatch, type SettingDef } from '@shared/settings-registry'
import type { AppSettings } from '@shared/types'
import { api } from './api'
import { scopeOf } from './settings-ui'
import { useApp } from './store'

/** Height of a section's sticky header (sub-headings stick right under it). */
export const SECTION_HEADER_PX = 48
export const SUB_HEADER_PX = 30

/** Go to a setting, sub-heading or section (opens Settings; recorded in Back / Forward). */
export function openSettingsTarget(target: string): void {
  useApp.getState().set({ view: 'settings', settingsSection: target })
}

/** Save a settings patch: shown at once, then what the app saved (or put back on failure). */
export async function applySettingsPatch(patch: Partial<AppSettings>): Promise<AppSettings> {
  const st = useApp.getState()
  const before = st.settings
  const optimistic = { ...before } as Record<string, unknown>
  for (const [k, v] of Object.entries(patch)) {
    const cur = optimistic[k]
    optimistic[k] =
      cur && typeof cur === 'object' && !Array.isArray(cur) && v && typeof v === 'object'
        ? { ...cur, ...v }
        : v
  }
  st.set({ settings: optimistic as unknown as AppSettings })
  try {
    const saved = await api.updateSettings(patch)
    useApp.getState().set({ settings: saved })
    return saved
  } catch (err) {
    useApp.getState().set({ settings: await api.getSettings().catch(() => before) })
    throw err
  }
}

/**
 * Reset these settings to their defaults; resolves to their Undo. Undo puts
 * back only what the reset changed and is still as the reset left it, and
 * only for the custom endpoints still saved (see undoPatch).
 */
export async function resetAppSettings(defs: SettingDef[]): Promise<() => Promise<void>> {
  const st = useApp.getState()
  const before = st.settings as unknown as Record<string, unknown>
  // Your custom endpoints' own budgets go with Monthly budgets (the ones saved now).
  const scope = scopeOf(st.models.catalog)
  const reset = (await applySettingsPatch(
    resetPatch(defs, before, scope) as Partial<AppSettings>
  )) as unknown as Record<string, unknown>
  return async () => {
    const now = useApp.getState()
    const patch = undoPatch(
      defs,
      before,
      reset,
      now.settings as unknown as Record<string, unknown>,
      scope,
      scopeOf(now.models.catalog)
    )
    if (Object.keys(patch).length) await applySettingsPatch(patch as Partial<AppSettings>)
  }
}
