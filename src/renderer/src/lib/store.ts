// The renderer's state: what's on screen, and what it knows from the main
// process (settings, keys, models, projects and chats). Every navigation is a
// change here; lib/navigation.ts records them for Back / Forward.

import { toast } from 'sonner'
import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import type { ModelsState } from '@shared/api'
import type { Project, Session, StylePreset } from '@shared/entities'
import {
  DEFAULT_SETTINGS,
  type AppInfo,
  type AppSettings,
  type ConnectionResult,
  type KeyStatus
} from '@shared/types'
import { api } from './api'
import { keepUnchanged } from './keep-unchanged'

export type View =
  | 'home'
  | 'session'
  | 'project'
  | 'gallery'
  | 'batch'
  | 'billing'
  | 'archived'
  | 'trash'
  | 'settings'

export interface State {
  loaded: boolean
  info: AppInfo | null
  settings: AppSettings
  keys: KeyStatus | null
  connection: ConnectionResult | null
  models: ModelsState
  /** Bumped by every models:changed event: older snapshots never replace a newer one. */
  modelsVersion: number
  projects: Project[]
  sessions: Session[]
  presets: StylePreset[]
  trashCount: number
  /** Why Billing needs a look (a budget past its last warning level, a credit that won't last), or null. */
  billingAlert: string | null

  view: View
  sessionId: string | null
  projectId: string | null
  /** A Settings target to scroll to (cleared once there). */
  settingsSection: string | null
  /** A chat message to scroll to and highlight (cleared once there; the gallery's "Open the chat"). */
  focusMessageId: string | null
  /** An action the command palette asked a screen for (it may not be shown yet). */
  request: ScreenRequest | null

  sidebarOpen: boolean
  paletteOpen: boolean
  shortcutsOpen: boolean

  set: (patch: Partial<State>) => void
}

export const useApp = create<State>((set) => ({
  loaded: false,
  info: null,
  settings: DEFAULT_SETTINGS,
  keys: null,
  connection: null,
  models: { catalog: null, refreshing: false },
  modelsVersion: 0,
  projects: [],
  sessions: [],
  presets: [],
  trashCount: 0,
  billingAlert: null,
  view: 'home',
  sessionId: null,
  projectId: null,
  settingsSection: null,
  focusMessageId: null,
  request: null,
  sidebarOpen: true,
  paletteOpen: false,
  shortcutsOpen: false,
  // New settings keep the old objects wherever nothing changed: a screen that
  // reads one part of them (a Settings section) renders again only for its part.
  set: (patch) =>
    set((s) =>
      patch.settings ? { ...patch, settings: keepUnchanged(s.settings, patch.settings) } : patch
    )
}))

const LAST_VIEW_KEY = 'studio.lastView'

/** The screen to open with (Settings → Reopen where I left off). */
export function readLastView(): Pick<State, 'view' | 'sessionId' | 'projectId'> | null {
  try {
    const raw = localStorage.getItem(LAST_VIEW_KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as Partial<State>
    const views: View[] = [
      'home',
      'session',
      'project',
      'gallery',
      'batch',
      'billing',
      'archived',
      'trash',
      'settings'
    ]
    if (!views.includes(v.view as View)) return null
    return { view: v.view as View, sessionId: v.sessionId ?? null, projectId: v.projectId ?? null }
  } catch {
    return null
  }
}

export function saveLastView(s: Pick<State, 'view' | 'sessionId' | 'projectId'>): void {
  try {
    localStorage.setItem(
      LAST_VIEW_KEY,
      JSON.stringify({ view: s.view, sessionId: s.sessionId, projectId: s.projectId })
    )
  } catch {
    // per-viewer convenience only
  }
}

/** Load everything the window shows from the main process. */
export async function loadAll(): Promise<void> {
  const version = useApp.getState().modelsVersion
  const [info, settings, keys, connection, models, projects, sessions, trash] = await Promise.all([
    api.getInfo(),
    api.getSettings(),
    api.keyStatus(),
    api.lastConnection(),
    api.models(),
    api.listProjects(),
    api.listSessions(),
    api.listTrash()
  ])
  const presets = await api.listPresets().catch(() => [])
  const patch: Partial<State> = {
    presets,
    info,
    settings,
    keys,
    connection,
    models,
    projects,
    sessions,
    trashCount: trash.length,
    loaded: true
  }
  // A models:changed event arrived while loading: it's newer than these snapshots.
  if (useApp.getState().modelsVersion !== version) {
    delete patch.models
    delete patch.connection
  }
  if (settings.restoreLastView && settings.onboarded) {
    const last = readLastView()
    if (last) Object.assign(patch, last)
  }
  useApp.getState().set(patch)
  // This start finished importing a backup: said once.
  if (info.imported && !importSaid) {
    importSaid = true
    toast.success('Backup imported', {
      description: importResultText(info.imported),
      duration: 30_000
    })
  }
}
let importSaid = false

/** What an import did, in a sentence or two (shown when the app starts again). */
export function importResultText(r: { keptAs: string; phoneTurnedOff?: boolean }): string {
  return (
    `Your earlier data is kept as “${r.keptAs}” beside the data folder.` +
    (r.phoneTurnedOff
      ? ' Phone access was on in the backup and is off now: turn it on again in Settings → Phone & remote.'
      : ' Phone access is off.')
  )
}

/** Check what Billing should flag (after spending, and at start). */
export async function loadBillingAlert(): Promise<void> {
  const sum = await api.billingSummary?.().catch(() => null)
  if (!sum) return
  const top = Math.max(0, ...sum.warnAt)
  const over = sum.budgets.find(
    (b) => top && (b.spentUsd + b.reservedUsd) / b.limitUsd >= top / 100
  )
  const credit = sum.credits.find((c) => !c.state.lasts)
  const why = over
    ? `${over.scope === 'overall' ? 'Overall' : over.label} budget past ${top}%`
    : credit
      ? `Your ${credit.label} credit may run out before it renews`
      : null
  useApp.getState().set({ billingAlert: why })
}

export async function reloadLists(): Promise<void> {
  const [projects, sessions, trash, presets] = await Promise.all([
    api.listProjects(),
    api.listSessions(),
    api.listTrash(),
    api.listPresets().catch(() => useApp.getState().presets)
  ])
  useApp.getState().set({ projects, sessions, presets, trashCount: trash.length })
}

/** Apply a models:changed event from the main process (always the newest state). */
export function applyModelsEvent(s: {
  models: ModelsState
  connection: ConnectionResult | null
}): void {
  const st = useApp.getState()
  st.set({ models: s.models, connection: s.connection, modelsVersion: st.modelsVersion + 1 })
}

/** Poll the models list while a refresh runs in the main process. */
export async function refreshModels(): Promise<ModelsState> {
  const st = useApp.getState()
  st.set({ models: { ...st.models, refreshing: true } })
  const models = await api.refreshModels()
  const connection = await api.lastConnection()
  useApp.getState().set({ models, connection })
  return models
}

export function openSession(id: string, messageId?: string | null): void {
  useApp.getState().set({ view: 'session', sessionId: id, focusMessageId: messageId ?? null })
}

export function openProject(id: string): void {
  useApp.getState().set({ view: 'project', projectId: id })
}

// ─── Requests from the command palette to a screen (Phase 8) ────────────

export type ScreenRequest =
  | { kind: 'rename-chat'; id: string }
  | { kind: 'rename-project'; id: string }
  | { kind: 'empty-trash' }

/** Ask a screen to do something; it does it when it's shown (now or once it opens). */
export function requestScreen(r: ScreenRequest): void {
  useApp.getState().set({ request: r })
}

/** On a screen: do `fn` when a matching request comes (or is already waiting). */
export function useScreenRequest(match: (r: ScreenRequest) => boolean, fn: () => void): void {
  const ref = useRef({ match, fn })
  useEffect(() => {
    ref.current = { match, fn }
  })
  useEffect(() => {
    const check = (s: State): void => {
      const r = s.request
      if (!r || !ref.current.match(r)) return
      useApp.getState().set({ request: null })
      queueMicrotask(() => ref.current.fn())
    }
    check(useApp.getState())
    return useApp.subscribe(check)
  }, [])
}
