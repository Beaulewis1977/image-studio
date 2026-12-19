// File access in the window (Phase 12a): the approved folders as the window
// knows them, read when Settings or the Files page is shown, when the window
// comes back, and after each change (an older answer never replaces a newer
// one). Folders, names and previews come from the main process; the window
// never holds or sends a path.

import { useEffect } from 'react'
import { toast } from 'sonner'
import { create } from 'zustand'
import {
  fileTypeOf,
  REFUSED,
  type AccessLogEntry,
  type EntryKind,
  type FolderInfo
} from '@shared/files'
import { formatBytes } from '@shared/format'
import { api, errorMessage } from './api'
import { useApp } from './store'

export const useFileFolders = create<{ folders: FolderInfo[] | null }>(() => ({ folders: null }))

let asked = 0

/** Read the approved folders again (the newest answer wins). */
export async function refreshFolders(): Promise<void> {
  const mine = ++asked
  try {
    const folders = await api.fileFolders()
    if (mine === asked) useFileFolders.setState({ folders })
  } catch {
    // Kept as they were; the next refresh tries again.
  }
}

/** The approved folders, read now and whenever the window comes back. */
export function useFoldersOnShow(): FolderInfo[] | null {
  const folders = useFileFolders((s) => s.folders)
  useEffect(() => {
    void refreshFolders()
    const again = (): void => void refreshFolders()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [])
  return folders
}

/** "OK", "Not connected" or "Paused", for a folder's state. */
export function stateWords(f: Pick<FolderInfo, 'state'>): string {
  return f.state === 'ok' ? 'OK' : f.state === 'offline' ? 'Not connected' : 'Paused'
}

const ACTION_WORDS: Record<AccessLogEntry['action'], string> = {
  approve: 'Approved',
  remove: 'Removed',
  preview: 'Previewed',
  attach: 'Attached',
  show: 'Shown in folder',
  refused: 'Refused',
  'ai-on': 'The AI may read',
  'ai-off': 'The AI may no longer read',
  list: 'Listed',
  search: 'Searched',
  read: 'Read'
}

const TRIED_WORDS: Record<NonNullable<AccessLogEntry['tried']>, string> = {
  approve: 'approving',
  remove: 'removing',
  list: 'listing',
  search: 'searching',
  thumbnail: 'a thumbnail',
  preview: 'a preview',
  attach: 'attaching',
  show: 'Show in folder',
  switch: '“The AI may read”',
  read: 'the AI reading a file'
}

/** One log line in words. */
export function logWords(e: AccessLogEntry): string {
  const where = [e.folder, ...(e.names ?? [])].filter(Boolean).join(' › ') || e.path || ''
  const what =
    e.action === 'refused'
      ? `Refused${e.tried ? ` (${TRIED_WORDS[e.tried]})` : ''}`
      : ACTION_WORDS[e.action]
  const why = e.action === 'refused' && e.code ? `: ${REFUSED[e.code] ?? e.code}` : ''
  const chat = e.action === 'attach' && e.chat ? ` to ${e.chat}` : ''
  // The AI's list, search or read (Phase 12b): sent where, or not sent.
  const query = e.query ? ` for “${e.query}”` : ''
  const ai =
    e.action === 'list' || e.action === 'search' || e.action === 'read'
      ? e.sent
        ? ` · sent${e.to ? ` to ${e.to}` : ''}${e.chat ? ` in ${e.chat}` : ''}${sizeWords(e)}`
        : ` · not sent${e.chat ? ` (${e.chat})` : ''}`
      : ''
  return `${what}${where ? ` ${where}` : ''}${query}${chat}${ai}${why}`
}

/** What an AI line sent: an image's bytes, else characters (names and text). */
function sizeWords(e: AccessLogEntry): string {
  if (e.bytes !== undefined) return ` (${formatBytes(e.bytes)})`
  if (e.chars !== undefined) return ` (${e.chars.toLocaleString('en-US')} characters)`
  return ''
}

// ─── The Files page ──────────────────────────────────────────────────────

export type FilesSort = 'name' | 'modified' | 'size' | 'type'

/** The chat attached files go to when none was picked: a new chat (Home's composer). */
export const NEW_CHAT = '__new'

/** Where the Files page is (kept while the window is open, as you left it). */
export interface FilesViewState {
  folderId: string | null
  /** The names from the approved folder down to the open one. */
  names: string[]
  /** The selected entry's names from the approved folder (a search hit's too). */
  selected: string[] | null
  sort: FilesSort
  layout: 'list' | 'grid'
  query: string
  /** The chat attaches go to: a chat's id, NEW_CHAT, or null (the chat you had open last). */
  target: string | null
  /**
   * The chat whose From your folders opened this page (or null): always one
   * of the "Attach to" choices, whichever is picked meanwhile.
   */
  opener: string | null
}

export const useFilesView = create<FilesViewState>(() => ({
  folderId: null,
  names: [],
  selected: null,
  sort: 'name',
  layout: 'list',
  query: '',
  target: null,
  opener: null
}))

/** Open the Files page; `target`: the chat its attaches go to (NEW_CHAT: Home's composer). */
export function openFiles(target?: string): void {
  if (target !== undefined)
    useFilesView.setState({ target, opener: target === NEW_CHAT ? null : target })
  useApp.getState().set({ view: 'files' })
}

/** Approve a folder (the main process shows the folder picker), with the toasts. */
export async function approveFolderFlow(): Promise<FolderInfo | null> {
  try {
    const r = await api.approveFolder()
    if (!r) return null
    if (!r.ok) {
      toast.error('That folder wasn’t approved', { description: r.error })
      return null
    }
    toast.success(`${r.folder.name} is approved (read-only)`)
    return r.folder
  } catch (e) {
    toast.error('Couldn’t approve a folder', { description: errorMessage(e) })
    return null
  } finally {
    await refreshFolders()
  }
}

/** One entry on the page: in the open folder, or a search hit anywhere below it. */
export interface FileItem {
  /** Its names from the approved folder. */
  path: string[]
  name: string
  kind: EntryKind
  size: number
  modified: number
  onlineOnly?: boolean
  /** A search hit: the folders it's in, below the open one. */
  where?: string
}

export const samePath = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i])

const ext = (name: string): string => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''

/** Folders first, then by the chosen order (names in natural order: 2 before 10). */
export function sortItems<T extends Pick<FileItem, 'name' | 'kind' | 'size' | 'modified'>>(
  list: readonly T[],
  sort: FilesSort
): T[] {
  const byName = (a: T, b: T): number =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  return [...list].sort((a, b) => {
    const fa = a.kind === 'folder' ? 0 : 1
    const fb = b.kind === 'folder' ? 0 : 1
    if (fa !== fb) return fa - fb
    if (sort === 'modified') return b.modified - a.modified || byName(a, b)
    if (sort === 'size') return b.size - a.size || byName(a, b)
    if (sort === 'type') return ext(a.name).localeCompare(ext(b.name)) || byName(a, b)
    return byName(a, b)
  })
}

/** What an entry is, in words ("PNG image", "Folder", "Link (not followed)"). */
export function kindWords(i: Pick<FileItem, 'name' | 'kind' | 'onlineOnly'>): string {
  if (i.kind === 'folder') return 'Folder'
  if (i.kind === 'link') return 'Link (not followed)'
  if (i.kind === 'shortcut') return 'Shortcut (not followed)'
  const t = fileTypeOf(i.name)
  const e = ext(i.name).toUpperCase()
  const base =
    t === 'image' ? `${e} image` : t === 'text' ? `Text (${e})` : t === 'pdf' ? 'PDF' : e || 'File'
  return i.onlineOnly ? `${base}, online-only` : base
}

// Thumbnails as blob: URLs, the newest few hundred kept (the oldest let go).
const thumbUrls = new Map<string, string>()
const KEEP_THUMBS = 400

/** A file's thumbnail as a URL the page can show (null: none). */
export async function thumbUrl(
  folderId: string,
  path: readonly string[],
  size: 256 | 512,
  modified: number,
  force = false
): Promise<string | null> {
  const key = [folderId, ...path, size, modified].join('\u0000')
  const hit = thumbUrls.get(key)
  if (hit) {
    thumbUrls.delete(key)
    thumbUrls.set(key, hit)
    return hit
  }
  const bytes = await api.fileThumb(folderId, [...path], size, force).catch(() => null)
  if (!bytes) return null
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/webp' }))
  thumbUrls.set(key, url)
  for (const [k, u] of thumbUrls) {
    if (thumbUrls.size <= KEEP_THUMBS) break
    thumbUrls.delete(k)
    URL.revokeObjectURL(u)
  }
  return url
}

/** Let go of every thumbnail of a folder (it was removed). */
export function forgetThumbs(folderId: string): void {
  for (const [k, u] of thumbUrls)
    if (k.startsWith(`${folderId}\u0000`)) {
      thumbUrls.delete(k)
      URL.revokeObjectURL(u)
    }
}

/** Show a file or folder in Explorer (selected; never opened). */
export async function showInFolder(folderId: string, path: string[]): Promise<void> {
  try {
    const r = await api.showFileInFolder(folderId, path)
    if (!r.ok) toast.error('Couldn’t show it', { description: r.error })
  } catch (e) {
    toast.error('Couldn’t show it', { description: errorMessage(e) })
  }
}
