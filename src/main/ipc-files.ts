// File access (Phase 12a): the Files page and Settings → File access. For
// the PC's window only: none of these channels are on the phone's allow-list
// (phone/rpc.ts). The window sends an approved folder's id and the names
// below it, never a path; a folder is approved only through the Windows
// folder picker shown here. Every call is checked by the guard in the
// explorer (files/explorer.ts, files/guard.ts).

import { dialog, type BrowserWindow } from 'electron'
import { checkNames } from '@shared/files'
import { handle } from './ipc-guard'
import type { FileExplorer } from './files/explorer'

export interface FilesIpcDeps {
  explorer: FileExplorer
  window(): BrowserWindow | undefined
  /** Fixtures mode: no folder of yours is ever picked (the sample folders only). */
  fixtures: boolean
}

const folderId = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[0-9a-f]{16}$/.test(v)) throw new Error('Not an approved folder.')
  return v
}

const namesArg = (v: unknown): string[] => {
  const n = checkNames(v)
  if (!n) throw new Error('Not a name in the folder.')
  return n
}

const sha256Arg = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v))
    throw new Error('Not a preview’s SHA-256.')
  return v
}

/** A chat's id ('' for none). */
const sessionArg = (v: unknown): string => {
  if (v === '' || v === undefined || v === null) return ''
  if (typeof v !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(v)) throw new Error('Not a chat.')
  return v
}

export function registerFilesIpc(d: FilesIpcDeps): void {
  handle('files:folders', () => d.explorer.folders())
  handle('files:add', async () => {
    if (d.fixtures)
      return {
        ok: false,
        code: 'failed',
        error: 'Fixtures mode uses its sample folders: no folder of yours is picked.'
      }
    const opts: Electron.OpenDialogOptions = {
      title: 'Approve a folder (read-only)',
      properties: ['openDirectory', 'dontAddToRecent']
    }
    const w = d.window()
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
    const picked = r.canceled ? undefined : r.filePaths[0]
    return picked ? d.explorer.add(picked) : null
  })
  handle('files:remove', (_e, id: unknown) => d.explorer.remove(folderId(id)))
  handle('files:undoRemove', (_e, id: unknown) => d.explorer.undoRemove(folderId(id)))
  handle('files:list', (_e, id: unknown, names: unknown) =>
    d.explorer.list(folderId(id), namesArg(names))
  )
  handle('files:search', (_e, id: unknown, names: unknown, query: unknown) => {
    if (typeof query !== 'string' || query.length > 200) throw new Error('Not a search.')
    return d.explorer.search(folderId(id), namesArg(names), query)
  })
  handle('files:thumb', (_e, id: unknown, names: unknown, size: unknown, force: unknown) =>
    d.explorer.thumb(folderId(id), namesArg(names), size === 512 ? 512 : 256, force === true)
  )
  handle('files:preview', (_e, id: unknown, names: unknown, force: unknown) =>
    d.explorer.preview(folderId(id), namesArg(names), force === true)
  )
  handle('files:attach', (_e, id: unknown, names: unknown, sha: unknown, sid: unknown) =>
    d.explorer.attach(folderId(id), namesArg(names), sha256Arg(sha), sessionArg(sid))
  )
  handle('files:show', (_e, id: unknown, names: unknown) =>
    d.explorer.show(folderId(id), namesArg(names))
  )
  handle('files:log', (_e, filter: unknown) => {
    const f = (filter ?? {}) as { folderId?: unknown; refusedOnly?: unknown; limit?: unknown }
    return d.explorer.accessLog({
      ...(f.folderId !== undefined ? { folderId: folderId(f.folderId) } : {}),
      refusedOnly: f.refusedOnly === true,
      ...(typeof f.limit === 'number' && Number.isInteger(f.limit) ? { limit: f.limit } : {})
    })
  })
  // The window asks first ("Clear the file-access log?").
  handle('files:clearLog', () => d.explorer.clearLog())
}
