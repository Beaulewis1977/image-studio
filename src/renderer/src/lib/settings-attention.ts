// The amber dots' inputs, gathered from the store (rules: shared/settings-attention.ts).

import { useEffect, useMemo } from 'react'
import type { SectionId } from '@shared/settings-registry'
import { settingsAttention, type Attention } from '@shared/settings-attention'
import { useApp } from './store'
import { refreshFolders, useFileFolders } from './files'

export type { Attention }

export function useSettingsAttention(): Partial<Record<SectionId, Attention[]>> {
  const settings = useApp((s) => s.settings)
  const keys = useApp((s) => s.keys)
  const connection = useApp((s) => s.connection)
  const catalog = useApp((s) => s.models.catalog)
  // Approved folders (Phase 12a): a paused one gets a dot.
  const folders = useFileFolders((s) => s.folders)
  useEffect(() => {
    void refreshFolders()
  }, [])
  return useMemo(
    () =>
      settingsAttention({
        settings,
        keys,
        connection,
        catalog,
        libraryOk: null,
        folders,
        now: new Date()
      }),
    [settings, keys, connection, catalog, folders]
  )
}
