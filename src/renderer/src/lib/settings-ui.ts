// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// The Settings page's own state, shared by the page and the sidebar's Settings
// menu: the search, which sections are folded, the section in view
// (scroll-spy), the setting a link points at, and how many sections are on
// the page yet.
//
// What the menu, the section headers and the reset dialog say (which settings
// match a search, which differ from their defaults, which can be reset) comes
// from the settings registry and the settings store, never from which
// sections are on the page: sections arrive one at a time (revealed).
//
// Folded sections and the last section are per-viewer conveniences kept in
// localStorage (like the list width); everything else lives in memory.

import { useMemo } from 'react'
import { create } from 'zustand'
import {
  canReset,
  isChanged,
  matchSetting,
  resolveTarget,
  SECTIONS,
  SETTINGS,
  settingDef,
  type SectionId,
  type SettingDef,
  type SettingsScope
} from '@shared/settings-registry'
import type { Catalog } from '@shared/providers/types'

export const COLLAPSED_KEY = 'studio.settings.collapsed'
export const LAST_SECTION_KEY = 'studio.settings.lastSection'

export interface SettingsUiState {
  query: string
  collapsed: Partial<Record<SectionId, boolean>>
  /** Scroll-spy: the section and sub-heading in view. */
  active: { section: SectionId; sub: string | null }
  /** The setting (or heading) a link just went to, briefly highlighted. */
  highlight: { id: string; token: number } | null
  /** Bumped to move focus to the search field (Ctrl+F, Ctrl+, while open). */
  focusSearch: number
  /**
   * How many sections (in page order) are on the page. Opening Settings puts
   * the first few on at once and the rest one per task, so the page never
   * blocks for long; searching puts them all on (see setQuery).
   */
  revealed: number
}

/** Sections on the page the moment Settings opens (what's in view). */
export const FIRST_SECTIONS = 2

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // per-viewer convenience only
  }
}

export function readLastSection(): string | null {
  const v = readJson<unknown>(LAST_SECTION_KEY, null)
  return typeof v === 'string' && resolveTarget(v) ? v : null
}

export function saveLastSection(target: string): void {
  writeJson(LAST_SECTION_KEY, target)
}

function readCollapsed(): Partial<Record<SectionId, boolean>> {
  const v = readJson<unknown>(COLLAPSED_KEY, {})
  if (!v || typeof v !== 'object') return {}
  const out: Partial<Record<SectionId, boolean>> = {}
  for (const s of SECTIONS) if ((v as Record<string, unknown>)[s.id] === true) out[s.id] = true
  return out
}

export const useSettingsUi = create<SettingsUiState>(() => ({
  query: '',
  collapsed: readCollapsed(),
  active: { section: SECTIONS[0].id, sub: null },
  highlight: null,
  focusSearch: 0,
  revealed: FIRST_SECTIONS
}))

let highlightToken = 0
/** The newest link into Settings; one still waiting for its setting stops when it changes. */
let linkEpoch = 0

export const settingsUi = {
  setQuery(query: string): void {
    // A search looks through every setting: they're all on the page by now.
    useSettingsUi.setState(query.trim() ? { query, revealed: SECTIONS.length } : { query })
  },
  toggleCollapsed(id: SectionId, collapsed?: boolean): void {
    const cur = useSettingsUi.getState().collapsed
    const next = { ...cur }
    if (collapsed ?? !cur[id]) next[id] = true
    else delete next[id]
    useSettingsUi.setState({ collapsed: next })
    writeJson(COLLAPSED_KEY, next)
  },
  setActive(section: SectionId, sub: string | null): void {
    const a = useSettingsUi.getState().active
    if (a.section === section && a.sub === sub) return
    useSettingsUi.setState({ active: { section, sub } })
  },
  /** Every section on the page at once (End needs the real end, as a search needs them all). */
  revealAll(): void {
    useSettingsUi.setState({ revealed: SECTIONS.length })
  },
  /** One more section on the page; false once they all are. */
  revealNext(): boolean {
    const n = useSettingsUi.getState().revealed
    if (n >= SECTIONS.length) return false
    useSettingsUi.setState({ revealed: n + 1 })
    return n + 1 < SECTIONS.length
  },
  /**
   * Settings was left: the next visit starts light again (unless a search is
   * still in the box: it looks through every section).
   */
  hideSections(): void {
    const searching = useSettingsUi.getState().query.trim() !== ''
    useSettingsUi.setState({ revealed: searching ? SECTIONS.length : FIRST_SECTIONS })
  },
  highlight(id: string): void {
    useSettingsUi.setState({ highlight: { id, token: ++highlightToken } })
  },
  clearHighlight(token: number): void {
    if (useSettingsUi.getState().highlight?.token === token)
      useSettingsUi.setState({ highlight: null })
  },
  focusSearch(): void {
    useSettingsUi.setState((s) => ({ focusSearch: s.focusSearch + 1 }))
  },
  /** A new link starts: returns its number (see linkCurrent). */
  startLink(): number {
    return ++linkEpoch
  },
  /** Still the newest link (nothing since cancelled it)? */
  linkCurrent(n: number): boolean {
    return n === linkEpoch
  },
  /**
   * Stop a link that's still waiting for its setting: another link, Back /
   * Forward putting an earlier place back, you scrolling, or leaving Settings.
   */
  cancelLink(): void {
    linkEpoch++
  },
  /** For tests. */
  reset(): void {
    useSettingsUi.setState({
      query: '',
      collapsed: {},
      active: { section: SECTIONS[0].id, sub: null },
      highlight: null,
      focusSearch: 0,
      revealed: FIRST_SECTIONS
    })
  }
}

/** The settings that match the search (all of them without one). */
export function visibleSettingIds(query: string): string[] {
  if (!query.trim()) return SETTINGS.map((d) => d.id)
  return SETTINGS.filter((d) => matchSetting(d, query).match).map((d) => d.id)
}

export function settingsIn(
  ids: string[],
  where: { section?: SectionId; sub?: string }
): SettingDef[] {
  const out: SettingDef[] = []
  for (const id of ids) {
    const d = settingDef(id)
    if (!d) continue
    if (where.section && d.section !== where.section) continue
    if (where.sub && d.sub !== where.sub) continue
    out.push(d)
  }
  return out
}

/** How many settings match the search, per section and sub-heading (no search: all). */
export function useMatchCounts(): {
  total: number
  bySection: Partial<Record<SectionId, number>>
  bySub: Record<string, number>
} {
  const query = useSettingsUi((s) => s.query)
  return useMemo(() => {
    const ids = visibleSettingIds(query)
    const bySection: Partial<Record<SectionId, number>> = {}
    const bySub: Record<string, number> = {}
    for (const id of ids) {
      const d = settingDef(id)!
      bySection[d.section] = (bySection[d.section] ?? 0) + 1
      if (d.sub) bySub[d.sub] = (bySub[d.sub] ?? 0) + 1
    }
    return { total: ids.length, bySection, bySub }
  }, [query])
}

/** The custom endpoints you saved (not removed), from the models list: their own budgets count too. */
export function scopeOf(catalog: Catalog | null): SettingsScope {
  return {
    endpoints: (catalog?.providers ?? [])
      .filter((p) => p.kind === 'custom' && !p.removed)
      .map((p) => p.id)
  }
}

/** The settings in a section that differ from their defaults (on the page yet or not). */
export function changedIn(
  values: unknown,
  section: SectionId,
  scope?: SettingsScope
): SettingDef[] {
  return SETTINGS.filter((d) => d.section === section && isChanged(d, values, scope))
}

/** Of those, the ones a reset puts back (the rest have their own controls). */
export function resettable(defs: SettingDef[]): { reset: SettingDef[]; kept: SettingDef[] } {
  return { reset: defs.filter(canReset), kept: defs.filter((d) => !canReset(d)) }
}
