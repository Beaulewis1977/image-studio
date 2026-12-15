// The model pickers' contents (Chat, and Create with its Image and Video
// tabs), for every provider with a key: grouped by provider, with search,
// favorites and recent models at the top, a short "what it's good at" line,
// the price, and third-party / retiring labels. Pure functions over the
// common Catalog.

import { daysUntil, isShutDown } from './dates'
import {
  refKey,
  sameRef,
  type Catalog,
  type ModelInfo,
  type ModelKind,
  type ModelRef
} from './providers/types'

export interface PickerItem {
  ref: ModelRef
  key: string
  label: string
  /** "What it's good at". */
  blurb: string
  providerLabel: string
  priceHint?: string
  thirdParty?: string
  /** Being retired (the date), shown with a warning. */
  shutdownDate?: string
  retiringSoon?: boolean
  /** A newer model the provider's map doesn't know yet: only common options apply. */
  newer?: boolean
  snapshot?: boolean
  recommended?: boolean
  favorite: boolean
  /** Not usable with the key (e.g. the chosen model isn't listed any more). */
  unavailable?: string
}

export interface PickerGroup {
  id: string
  title: string
  items: PickerItem[]
}

export interface PickerResult {
  groups: PickerGroup[]
  /** Providers without a key (hidden; the picker links to Settings to add one). */
  hiddenProviders: number
  /** The item for the current value, if any. */
  current?: PickerItem
}

/** Retiring within this many days is "soon". */
export const RETIRING_SOON_DAYS = 60

function capsOf(m: ModelInfo, kind: ModelKind): boolean {
  return kind === 'chat' ? !!m.chat : kind === 'image' ? !!m.image : !!m.video
}

function matches(item: PickerItem, q: string): boolean {
  if (!q) return true
  const hay = `${item.label} ${item.ref.model} ${item.blurb} ${item.providerLabel}`.toLowerCase()
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w))
}

function order(m: PickerItem): number {
  if (m.unavailable) return 5
  if (m.shutdownDate) return 4
  if (m.newer) return 3
  if (m.snapshot) return 2
  return m.recommended ? 0 : 1
}

export function pickerGroups(
  catalog: Catalog | null,
  kind: ModelKind,
  value: ModelRef | null,
  prefs: { favorites: string[]; recent: string[] },
  query = '',
  now: Date = new Date()
): PickerResult {
  const providers = catalog?.providers ?? []
  const label = (id: string): string => providers.find((p) => p.id === id)?.label ?? id
  const keyed = new Set(providers.filter((p) => p.hasKey).map((p) => p.id))
  const items: PickerItem[] = []
  for (const m of catalog?.models ?? []) {
    if (!capsOf(m, kind) || !keyed.has(m.ref.provider)) continue
    // Shut down, or hidden by you (1.9.0): never offered.
    if (isShutDown(m.shutdownDate, now) || m.hidden) continue
    const key = refKey(m.ref)
    items.push({
      ref: m.ref,
      key,
      label: m.label,
      blurb: m.blurb,
      providerLabel: label(m.ref.provider),
      ...(m.priceHint ? { priceHint: m.priceHint } : {}),
      ...(m.thirdParty ? { thirdParty: m.thirdParty.vendor } : {}),
      ...(m.shutdownDate
        ? {
            shutdownDate: m.shutdownDate,
            retiringSoon: daysUntil(m.shutdownDate, now) <= RETIRING_SOON_DAYS
          }
        : {}),
      ...(!m.known ? { newer: true } : {}),
      ...(m.snapshot ? { snapshot: true } : {}),
      ...(m.recommended ? { recommended: true } : {}),
      favorite: prefs.favorites.includes(key)
    })
  }
  let current = value ? items.find((i) => sameRef(i.ref, value)) : undefined
  if (value && !current) {
    const known = catalog?.models.find((m) => sameRef(m.ref, value))
    const gone = isShutDown(known?.shutdownDate, now)
    current = {
      ref: value,
      key: refKey(value),
      label: known?.label ?? value.model,
      blurb: known?.blurb ?? '',
      providerLabel: label(value.provider),
      favorite: prefs.favorites.includes(refKey(value)),
      unavailable: gone
        ? 'This model has shut down: pick another'
        : known?.hidden
          ? 'Hidden in Settings: unhide it there, or pick another'
          : !keyed.has(value.provider)
            ? `Add a ${label(value.provider)} key to use it`
            : 'Your key can’t use this model: pick another'
    }
  }
  const q = query.trim()
  const visible = items.filter((i) => matches(i, q))
  const groups: PickerGroup[] = []
  if (!q) {
    const favs = visible.filter((i) => i.favorite)
    if (favs.length) groups.push({ id: 'favorites', title: 'Favorites', items: favs })
    const recent = prefs.recent
      .map((k) => visible.find((i) => i.key === k))
      .filter((i): i is PickerItem => !!i && !i.favorite)
      .slice(0, 5)
    if (recent.length) groups.push({ id: 'recent', title: 'Recent', items: recent })
  }
  for (const p of providers) {
    if (!keyed.has(p.id)) continue
    const list = visible.filter((i) => i.ref.provider === p.id).sort((a, b) => order(a) - order(b))
    if (list.length)
      groups.push({
        id: `provider:${p.id}`,
        title: p.thirdParty ? `${p.label} (third-party)` : p.label,
        items: list
      })
  }
  if (current?.unavailable && matches(current, q))
    groups.push({ id: 'unavailable', title: 'Not available', items: [current] })
  return {
    groups,
    hiddenProviders: providers.filter((p) => !p.hasKey && !p.testOnly).length,
    ...(current ? { current } : {})
  }
}

/** The recent list after picking `ref` (newest first, at most 8). */
export function pushRecent(recent: string[], ref: ModelRef): string[] {
  const k = refKey(ref)
  return [k, ...recent.filter((r) => r !== k)].slice(0, 8)
}
