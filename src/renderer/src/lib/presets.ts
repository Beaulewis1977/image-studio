// Style presets in the window (Phase 5): the editor dialog's state, and
// saving or trashing one. The presets themselves are in the app store.

import { toast } from 'sonner'
import { create } from 'zustand'
import type { PresetInput } from '@shared/api'
import type { StylePreset } from '@shared/entities'
import { api, errorMessage } from './api'
import { reloadLists } from './store'

export interface PresetDraft extends PresetInput {
  /** Options you can choose to save with it ("Save current as preset…"). */
  current?: StylePreset['options']
}

export const usePresetEditor = create<{ draft: PresetDraft | null }>(() => ({ draft: null }))

/** Open the editor: a new preset (no id) or an existing one. */
export function editPreset(draft: PresetDraft): void {
  usePresetEditor.setState({ draft })
}

export async function savePreset(p: PresetInput): Promise<StylePreset | null> {
  try {
    const saved = await api.savePreset(p)
    await reloadLists()
    return saved
  } catch (e) {
    toast.error('Preset not saved', { description: errorMessage(e) })
    return null
  }
}

export function trashPreset(p: StylePreset): void {
  api.trashPreset(p.id).then(
    () => {
      toast.success('Moved to the Trash', {
        description: `Preset “${p.name}”. You can restore it.`
      })
      void reloadLists()
    },
    (e: unknown) => toast.error('Couldn’t move it', { description: errorMessage(e) })
  )
}
