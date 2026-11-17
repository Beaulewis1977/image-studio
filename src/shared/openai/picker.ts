// The model pickers' options, grouped (pure; the renderer's ModelSelect shows them).

import { CHAT_FAMILIES, familyOf, IMAGE_FAMILIES, SHUT_DOWN_MODELS } from './capabilities'
import { chatCapsFor, formatDay, imageCapsFor, isShutDown, type ModelCatalog } from './models'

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

/** When a model shuts down (or did), per the capability map, if it says. */
function mapShutdown(kind: 'image' | 'chat', id: string): string | undefined {
  return (
    SHUT_DOWN_MODELS[id] ??
    SHUT_DOWN_MODELS[familyOf(id)] ??
    (kind === 'image' ? imageCapsFor(id) : chatCapsFor(id)).shutdownDate
  )
}

/**
 * The picker's options. Shut-down models are never offered: the catalog
 * leaves them out, and without one (no key yet, or offline) the known models
 * are filtered by the same shutdown dates.
 */
export function pickerOptions(
  kind: 'image' | 'chat',
  catalog: ModelCatalog | null,
  value: string,
  now: Date = new Date()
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
    for (const f of families) {
      if (isShutDown(mapShutdown(kind, f.family), now)) continue
      out.push({
        id: f.family,
        label: f.label,
        hint: `${f.blurb} · ${f.family}`,
        group: f.shutdownDate ? 'retiring' : 'unchecked',
        shutdownDate: f.shutdownDate,
        recommended: f.recommended
      })
    }
  }
  if (value && !out.some((o) => o.id === value)) {
    const caps = kind === 'image' ? imageCapsFor(value) : chatCapsFor(value)
    const shutdown = mapShutdown(kind, value)
    const gone = isShutDown(shutdown, now)
    out.push({
      id: value,
      label: caps.label,
      hint: gone
        ? `Shut down on ${formatDay(shutdown!)}: pick another`
        : catalog
          ? 'Your key can’t use this model: pick another'
          : value,
      group: catalog || gone ? 'missing' : 'unchecked'
    })
  }
  return out
}
