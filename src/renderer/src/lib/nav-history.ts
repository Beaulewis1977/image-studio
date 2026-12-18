// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Back / Forward: a list of the screens visited (no React here;
// lib/navigation.ts binds it to the store and the DOM). Changes made together
// become one entry, and quick repeats of the same kind of move replace the
// newest entry instead of adding one. History lives in memory only.

export type NavView =
  | 'home'
  | 'session'
  | 'project'
  | 'gallery'
  | 'files'
  | 'batch'
  | 'billing'
  | 'archived'
  | 'trash'
  | 'settings'

export interface NavState {
  view: NavView
  sessionId: string | null
  projectId: string | null
  /** The Settings section last linked to (only while Settings is open). */
  settingsSection: string | null
}

/** Scroll offsets by pane name (`data-nav-scroll`). */
export type ScrollMap = Record<string, number>

export interface NavEntry {
  state: NavState
  scroll: ScrollMap
  /** When this entry was last pushed or replaced (for collapsing quick repeats). */
  at: number
  /** The one field the move that made this entry changed, if it changed only one. */
  field: keyof NavState | null
}

export const NAV_LIMIT = 100
/** Two moves of the same kind closer together than this are one move. */
export const COLLAPSE_MS = 500

/** Moves that collapse when repeated quickly (stepping through chats). */
const COLLAPSIBLE: ReadonlySet<keyof NavState> = new Set<keyof NavState>(['sessionId'])

const FIELDS: (keyof NavState)[] = ['view', 'sessionId', 'projectId', 'settingsSection']

/** The fields that differ between two states (ids only count on the screen that shows them). */
export function changedFields(a: NavState, b: NavState): (keyof NavState)[] {
  return FIELDS.filter((f) => {
    if (f === 'sessionId' && a.view !== 'session' && b.view !== 'session') return false
    if (f === 'projectId' && a.view !== 'project' && b.view !== 'project') return false
    if (f === 'settingsSection' && a.view !== 'settings' && b.view !== 'settings') return false
    return a[f] !== b[f]
  })
}

export function sameState(a: NavState, b: NavState): boolean {
  return changedFields(a, b).length === 0
}

export type Direction = -1 | 1

export class NavHistory {
  private entries: NavEntry[] = []
  private index = -1

  constructor(
    private readonly limit = NAV_LIMIT,
    private readonly collapseMs = COLLAPSE_MS
  ) {}

  get size(): number {
    return this.entries.length
  }

  get position(): number {
    return this.index
  }

  current(): NavEntry | undefined {
    return this.entries[this.index]
  }

  list(): NavState[] {
    return this.entries.map((e) => e.state)
  }

  record(state: NavState, now: number): 'none' | 'push' | 'replace' {
    const cur = this.entries[this.index]
    if (!cur) {
      this.entries = [{ state, scroll: {}, at: now, field: null }]
      this.index = 0
      return 'push'
    }
    const changed = changedFields(cur.state, state)
    if (changed.length === 0) return 'none'
    const field = changed.length === 1 ? changed[0] : null
    const atTop = this.index === this.entries.length - 1
    if (
      atTop &&
      this.index > 0 &&
      field !== null &&
      field === cur.field &&
      COLLAPSIBLE.has(field) &&
      now - cur.at < this.collapseMs
    ) {
      if (sameState(this.entries[this.index - 1].state, state)) {
        this.entries.pop()
        this.index--
        return 'replace'
      }
      this.entries[this.index] = { state, scroll: {}, at: now, field }
      return 'replace'
    }
    this.entries = this.entries.slice(0, this.index + 1)
    this.entries.push({ state, scroll: {}, at: now, field })
    if (this.entries.length > this.limit) this.entries.shift()
    this.index = this.entries.length - 1
    return 'push'
  }

  amend(state: NavState): void {
    const cur = this.entries[this.index]
    if (!cur) {
      this.entries = [{ state, scroll: {}, at: 0, field: null }]
      this.index = 0
      return
    }
    cur.state = state
  }

  setScroll(pane: string, top: number): void {
    const cur = this.entries[this.index]
    if (cur) cur.scroll[pane] = top
  }

  peekIndex(dir: Direction, valid: (s: NavState) => boolean, shown?: NavState): number | null {
    const now = shown ?? this.entries[this.index]?.state
    for (let i = this.index + dir; i >= 0 && i < this.entries.length; i += dir) {
      const s = this.entries[i].state
      if (!valid(s)) continue
      if (now && sameState(now, s)) continue
      return i
    }
    return null
  }

  peek(dir: Direction, valid: (s: NavState) => boolean, shown?: NavState): NavEntry | null {
    const i = this.peekIndex(dir, valid, shown)
    return i === null ? null : this.entries[i]
  }

  go(dir: Direction, valid: (s: NavState) => boolean, shown?: NavState): NavEntry | null {
    const i = this.peekIndex(dir, valid, shown)
    if (i === null) return null
    this.index = i
    this.entries[i].at = 0
    return this.entries[i]
  }
}
