// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Back / Forward on the desktop: lib/nav-history.ts bound to the store and the
// window. One store subscription records every move, wherever it came from
// (the sidebar, the palette, a link), so nothing that navigates has to know
// about history. Going back puts the screen and its scroll position back; a
// chat or project that no longer exists is skipped.

import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { targetLabel } from '@shared/settings-registry'
import { api } from './api'
import { useHotkeys } from './hotkeys'
import { NavHistory, type Direction, type NavState } from './nav-history'
import { saveLastView, useApp, type State as AppState } from './store'
import { settingsUi } from './settings-ui'

const history = new NavHistory()
/** The Settings section last linked to (the store's settingsSection clears itself once scrolled to). */
let lastSection: string | null = null
let flushQueued = false
const restoring = new Set<string>()
let restoreToken = 0

/** Bumped whenever history changes, so the title bar's buttons follow. */
export const useNavVersion = create<{ version: number }>(() => ({ version: 0 }))
const bump = (): void => useNavVersion.setState((s) => ({ version: s.version + 1 }))

export function snapshot(st: AppState = useApp.getState()): NavState {
  return {
    view: st.view,
    sessionId: st.view === 'session' ? st.sessionId : null,
    projectId: st.view === 'project' ? st.projectId : null,
    settingsSection: st.view === 'settings' ? lastSection : null
  }
}

function flush(): void {
  flushQueued = false
  const st = useApp.getState()
  if (!st.loaded) return
  const s = snapshot(st)
  saveLastView(st)
  if (history.record(s, performance.now()) !== 'none') {
    cancelRestore()
    bump()
    captureScroll()
  }
}

function captureScroll(): void {
  if (typeof requestAnimationFrame === 'undefined') return
  const entry = history.current()
  let frames = 0
  const tick = (): void => {
    if (++frames < 2) {
      requestAnimationFrame(tick)
      return
    }
    if (history.current() !== entry) return
    for (const el of document.querySelectorAll<HTMLElement>('[data-nav-scroll]')) {
      const pane = el.dataset.navScroll
      if (pane && !restoring.has(pane)) history.setScroll(pane, el.scrollTop)
    }
  }
  requestAnimationFrame(tick)
}

function queueFlush(): void {
  if (flushQueued) return
  flushQueued = true
  // Changes made together are one move.
  queueMicrotask(flush)
}

function onStore(st: AppState, prev: AppState): void {
  if (st.view !== 'settings') lastSection = null
  else if (st.settingsSection && st.settingsSection !== prev.settingsSection)
    lastSection = st.settingsSection
  if (
    st.loaded === prev.loaded &&
    st.view === prev.view &&
    st.sessionId === prev.sessionId &&
    st.projectId === prev.projectId &&
    st.settingsSection === prev.settingsSection
  )
    return
  queueFlush()
}

/** An entry can be shown unless the chat or project it was on is gone. */
export function validEntry(s: NavState): boolean {
  const st = useApp.getState()
  if (s.view === 'session') return !!s.sessionId && st.sessions.some((x) => x.id === s.sessionId)
  if (s.view === 'project') return !!s.projectId && st.projects.some((x) => x.id === s.projectId)
  return true
}

/** A dialog, the palette or a menu is open: Back / Forward wait. */
export function navBlocked(): boolean {
  const st = useApp.getState()
  if (st.paletteOpen || st.shortcutsOpen) return true
  return (
    typeof document !== 'undefined' &&
    !!document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]'
    )
  )
}

/** Go Back (-1) or Forward (1). Returns false when there's nowhere to go. */
export function navigate(dir: Direction): boolean {
  if (navBlocked()) return false
  flush()
  const entry = history.go(dir, validEntry, snapshot())
  if (!entry) return false
  settingsUi.cancelLink()
  const s = entry.state
  const patch: Partial<AppState> = { view: s.view }
  if (s.view === 'session') patch.sessionId = s.sessionId
  if (s.view === 'project') patch.projectId = s.projectId
  lastSection = s.view === 'settings' ? s.settingsSection : null
  // Never scrolled there: jump to the section like the link did.
  if (s.view === 'settings' && s.settingsSection && entry.scroll.main === undefined)
    patch.settingsSection = s.settingsSection
  useApp.getState().set(patch)
  history.amend(snapshot())
  bump()
  restoreScroll(entry.scroll)
  captureScroll()
  return true
}

function cancelRestore(): void {
  restoreToken++
  restoring.clear()
}

/** Keys that scroll a page: you moving it yourself. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

/** Settings still putting its sections on the page: the saved place may not be there yet. */
function settingsArriving(el: HTMLElement): boolean {
  return (
    el.closest('main[aria-label="Settings"]') !== null &&
    el.closest('main[data-all-sections]') === null
  )
}

/**
 * Put the panes back where they were (waits up to 1.5 s for a pane to be tall
 * enough). Settings waits until every section is on the page, however long
 * that takes. You scrolling yourself in the meantime (wheel, a click or touch,
 * a scroll key), or the screen changing, stops it: it never moves you from
 * where you went.
 */
function restoreScroll(saved: Record<string, number>): void {
  cancelRestore()
  const token = restoreToken
  const view = useApp.getState().view
  const targets = new Map<string, number>([['main', saved.main ?? 0]])
  for (const [pane, top] of Object.entries(saved)) if (pane !== 'main') targets.set(pane, top)
  for (const pane of targets.keys()) restoring.add(pane)
  const yours = (e: Event): void => {
    if (e instanceof KeyboardEvent && !SCROLL_KEYS.has(e.key)) return
    cancelRestore()
  }
  const events = ['wheel', 'pointerdown', 'touchstart', 'keydown']
  for (const t of events) window.addEventListener(t, yours, { capture: true, passive: true })
  const stop = (): void => {
    for (const t of events) window.removeEventListener(t, yours, { capture: true })
  }
  const start = performance.now()
  let frames = 0
  const tick = (): void => {
    if (token === restoreToken && useApp.getState().view !== view) cancelRestore()
    if (token !== restoreToken) return stop()
    if (++frames > 2) {
      const late = performance.now() - start > 1500
      for (const [pane, top] of targets) {
        const el = document.querySelector<HTMLElement>(`[data-nav-scroll="${pane}"]`)
        if (!el) {
          if (late) targets.delete(pane)
          continue
        }
        if (settingsArriving(el)) continue
        if (el.scrollHeight - el.clientHeight >= top - 1 || late) {
          // The saved place wins over Settings' own jump to its last section.
          if (el.closest('main[aria-label="Settings"]')) settingsUi.cancelLink()
          el.scrollTop = top
          history.setScroll(pane, el.scrollTop)
          targets.delete(pane)
          restoring.delete(pane)
        }
      }
    }
    if (targets.size) requestAnimationFrame(tick)
    else {
      restoring.clear()
      stop()
    }
  }
  requestAnimationFrame(tick)
}

const DEDUPE_MS = 400
let lastMouseNav = -Infinity
let lastCommandNav = -Infinity

/** A mouse's side button (3 = Back, 4 = Forward). */
export function onMouseButton(e: MouseEvent): void {
  if (e.button !== 3 && e.button !== 4) return
  e.preventDefault()
  if (e.type !== 'mouseup') return
  const now = performance.now()
  // Windows may also send the same click as an app command.
  if (now - lastCommandNav < DEDUPE_MS) return
  lastMouseNav = now
  navigate(e.button === 3 ? -1 : 1)
}

/** Windows' Back / Forward app command (from the main process). */
export function onAppCommand(dir: 'back' | 'forward'): void {
  const now = performance.now()
  if (now - lastMouseNav < DEDUPE_MS) return
  lastCommandNav = now
  navigate(dir === 'back' ? -1 : 1)
}

function onScroll(e: Event): void {
  const el = e.target
  if (!(el instanceof HTMLElement)) return
  const pane = el.dataset.navScroll
  if (pane && !restoring.has(pane)) history.setScroll(pane, el.scrollTop)
}

function stopRestore(): void {
  if (restoring.size) cancelRestore()
}

const canNavigate = (): boolean => !navBlocked()

/**
 * Record moves and handle Back / Forward from the keyboard (Alt+← / Alt+→,
 * never while typing) and the mouse's side buttons. Mounted once, in App.
 */
export function useNavigation(): void {
  useHotkeys([
    { combo: 'alt+arrowleft', handler: () => navigate(-1), when: canNavigate },
    { combo: 'alt+arrowright', handler: () => navigate(1), when: canNavigate }
  ])
  useEffect(() => {
    const unsub = useApp.subscribe(onStore)
    queueFlush()
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('mousedown', onMouseButton, true)
    window.addEventListener('mouseup', onMouseButton, true)
    window.addEventListener('wheel', stopRestore, { capture: true, passive: true })
    window.addEventListener('pointerdown', stopRestore, true)
    const offCommand = api.onNavigate?.(onAppCommand)
    return () => {
      unsub()
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('mousedown', onMouseButton, true)
      window.removeEventListener('mouseup', onMouseButton, true)
      window.removeEventListener('wheel', stopRestore, true)
      window.removeEventListener('pointerdown', stopRestore, true)
      offCommand?.()
    }
  }, [])
}

const VIEW_LABEL: Record<NavState['view'], string> = {
  home: 'Home',
  session: 'Chat',
  project: 'Project',
  gallery: 'Gallery',
  batch: 'Batch',
  billing: 'Billing',
  archived: 'Archived',
  trash: 'Trash',
  settings: 'Settings'
}

function cut(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s
}

/** Where an entry leads, for the Back / Forward tooltips. */
export function describeEntry(s: NavState, st: Pick<AppState, 'sessions' | 'projects'>): string {
  if (s.view === 'settings')
    return s.settingsSection ? `Settings › ${targetLabel(s.settingsSection)}` : 'Settings'
  if (s.view === 'session') {
    const x = st.sessions.find((q) => q.id === s.sessionId)
    return x ? cut(x.title, 48) : 'Chat'
  }
  if (s.view === 'project') {
    const x = st.projects.find((q) => q.id === s.projectId)
    return x ? `Project › ${cut(x.name, 40)}` : 'Project'
  }
  return VIEW_LABEL[s.view]
}

/** The title bar's Back / Forward: where each leads (null: nowhere). */
export function useNavTargets(): { back: string | null; forward: string | null } {
  const version = useNavVersion((s) => s.version)
  const sessions = useApp((s) => s.sessions)
  const projects = useApp((s) => s.projects)
  return useMemo(() => {
    void version
    const shown = snapshot()
    const label = (dir: Direction): string | null => {
      const e = history.peek(dir, validEntry, shown)
      return e ? describeEntry(e.state, { sessions, projects }) : null
    }
    return { back: label(-1), forward: label(1) }
  }, [version, sessions, projects])
}

/** For tests: the recorded states, and where the current one is. */
export function navDebug(): { states: NavState[]; position: number } {
  return { states: history.list(), position: history.position }
}
