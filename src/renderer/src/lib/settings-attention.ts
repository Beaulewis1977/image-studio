// The amber dots' inputs, gathered from the store (rules: shared/settings-attention.ts).

import { useMemo } from 'react'
import type { SectionId } from '@shared/settings-registry'
import { settingsAttention, type Attention } from '@shared/settings-attention'
import { useApp } from './store'

export type { Attention }

export function useSettingsAttention(): Partial<Record<SectionId, Attention[]>> {
  const settings = useApp((s) => s.settings)
  const keys = useApp((s) => s.keys)
  const connection = useApp((s) => s.connection)
  const catalog = useApp((s) => s.models.catalog)
  return useMemo(
    () =>
      settingsAttention({ settings, keys, connection, catalog, libraryOk: null, now: new Date() }),
    [settings, keys, connection, catalog]
  )
}
