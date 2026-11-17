// The model pickers' options, grouped (pure; the renderer's ModelSelect shows them).

import { CHAT_FAMILIES, IMAGE_FAMILIES } from './capabilities'
import { chatCapsFor, imageCapsFor, type ModelCatalog } from './models'

export interface PickerOption {
  id: string
  label: string
  hint: string
  group: 'current' | 'snapshot' | 'retiring' | 'newer' | 'unchecked' | 'missing'
  shutdownDate?: string
  recommended?: boolean
}

export const GROUP_TITLE: Record<PickerOption['group'], string> = {
  current: 'Models',
  snapshot: 'Dated snapshots',
  retiring: 'Being retired',
  newer: 'Newer (common options only)',
  unchecked: 'Known models (not checked against your key yet)',
  missing: 'Not available for your key'
}

export const GROUP_ORDER: PickerOption['group'][] = [
  'current',
  'unchecked',
  'snapshot',
  'newer',
  'retiring',
  'missing'
]

/** The picker's options. */
export function pickerOptions(
  kind: 'image' | 'chat',
  catalog: ModelCatalog | null,
  value: string
): PickerOption[] {
  const out: PickerOption[] = []
  if (catalog) {
    for (const m of kind === 'image' ? catalog.image : catalog.chat) {
      const group: PickerOption['group'] = m.shutdownDate
        ? 'retiring'
        : !m.known
          ? 'newer'
          : m.snapshot
            ? 'snapshot'
            : 'current'
      out.push({
        id: m.id,
        label: m.label,
        hint: m.known ? `${m.blurb} · ${m.id}` : `${m.id} · options may not all apply`,
        group,
        shutdownDate: m.shutdownDate,
        recommended: m.recommended
      })
    }
  } else {
    const families = kind === 'image' ? IMAGE_FAMILIES : CHAT_FAMILIES
    for (const f of families)
      out.push({
        id: f.family,
        label: f.label,
        hint: `${f.blurb} · ${f.family}`,
        group: f.shutdownDate ? 'retiring' : 'unchecked',
        shutdownDate: f.shutdownDate,
        recommended: f.recommended
      })
  }
  if (value && !out.some((o) => o.id === value)) {
    const caps = kind === 'image' ? imageCapsFor(value) : chatCapsFor(value)
    out.push({
      id: value,
      label: caps.label,
      hint: catalog ? 'Your key can’t use this model: pick another' : value,
      group: catalog ? 'missing' : 'unchecked'
    })
  }
  return out
}
