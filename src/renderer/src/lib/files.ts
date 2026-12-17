// File access in the window (Phase 12a): the approved folders as the window
// knows them, read when Settings or the Files page is shown, when the window
// comes back, and after each change (an older answer never replaces a newer
// one). Folders, names and previews come from the main process; the window
// never holds or sends a path.

import { useEffect } from 'react'
import { create } from 'zustand'
import { REFUSED, type AccessLogEntry, type FolderInfo } from '@shared/files'
import { api } from './api'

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
  refused: 'Refused'
}

const TRIED_WORDS: Record<NonNullable<AccessLogEntry['tried']>, string> = {
  approve: 'approving',
  list: 'listing',
  search: 'searching',
  thumbnail: 'a thumbnail',
  preview: 'a preview',
  attach: 'attaching',
  show: 'Show in folder'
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
  return `${what}${where ? ` ${where}` : ''}${chat}${why}`
}
