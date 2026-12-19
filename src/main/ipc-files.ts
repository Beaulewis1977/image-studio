// File access (Phase 12a): the Files page and Settings → File access. For
// the PC's window only: none of these channels are on the phone's allow-list
// (phone/rpc.ts). The window sends an approved folder's id and the names
// below it, never a path; a folder is approved only through the Windows
// folder picker shown here. Every call is checked by the guard in the
// explorer (files/explorer.ts, files/guard.ts). A request that fails the
// checks here is refused as before, and is a line in the access log (what
// was tried and why, never what it sent).

import { dialog, type BrowserWindow } from 'electron'
import { checkNames, type LogTried } from '@shared/files'
import { handle } from './ipc-guard'
import type { FileExplorer } from './files/explorer'
import type { FilePreviews } from './files/ai-previews'

export interface FilesIpcDeps {
  explorer: FileExplorer
  /** What file cards show (Phase 12b), by card id. */
  previews: FilePreviews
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
  /** Run a channel's checks and its call; a check that fails is logged, then refused. */
  const checked = <T>(tried: LogTried, run: () => T): T => {
    try {
      return run()
    } catch (err) {
      d.explorer.badRequest(tried)
      throw err
    }
  }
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
  // The window asks first; there's no Undo (adding it again uses the picker).
  handle('files:remove', (_e, id: unknown) =>
    checked('remove', () => d.explorer.remove(folderId(id)))
  )
  // "The AI may read" (Phase 12b): on or off for one approved folder.
  handle('files:setAi', (_e, id: unknown, on: unknown) =>
    checked('switch', () => {
      if (typeof on !== 'boolean') throw new Error('Not on or off.')
      return d.explorer.setAi(folderId(id), on)
    })
  )
  handle('files:list', (_e, id: unknown, names: unknown) =>
    checked('list', () => d.explorer.list(folderId(id), namesArg(names)))
  )
  handle('files:search', (_e, id: unknown, names: unknown, query: unknown) =>
    checked('search', () => {
      if (typeof query !== 'string' || query.length > 200) throw new Error('Not a search.')
      return d.explorer.search(folderId(id), namesArg(names), query)
    })
  )
  handle('files:thumb', (_e, id: unknown, names: unknown, size: unknown, force: unknown) =>
    checked('thumbnail', () =>
      d.explorer.thumb(folderId(id), namesArg(names), size === 512 ? 512 : 256, force === true)
    )
  )
  handle('files:preview', (_e, id: unknown, names: unknown, force: unknown) =>
    checked('preview', () => d.explorer.preview(folderId(id), namesArg(names), force === true))
  )
  handle('files:attach', (_e, id: unknown, names: unknown, sha: unknown, sid: unknown) =>
    checked('attach', () =>
      d.explorer.attach(folderId(id), namesArg(names), sha256Arg(sha), sessionArg(sid))
    )
  )
  handle('files:show', (_e, id: unknown, names: unknown) =>
    checked('show', () => d.explorer.show(folderId(id), namesArg(names)))
  )
  handle('files:log', (_e, filter: unknown) => {
    const f = (filter ?? {}) as {
      folderId?: unknown
      refusedOnly?: unknown
      aiOnly?: unknown
      limit?: unknown
    }
    return d.explorer.accessLog({
      ...(f.folderId !== undefined ? { folderId: folderId(f.folderId) } : {}),
      refusedOnly: f.refusedOnly === true,
      aiOnly: f.aiOnly === true,
      ...(typeof f.limit === 'number' && Number.isInteger(f.limit) ? { limit: f.limit } : {})
    })
  })
  // The window asks first ("Clear the file-access log?").
  handle('files:clearLog', () => d.explorer.clearLog())
  // A file card's content (Phase 12b): exactly what the AI's file tool would
  // send, while the card waits for you (null once you chose, or when there's
  // none). The PC's window only: never on the phone's allow-list.
  handle('files:aiPreview', (_e, card: unknown) => {
    if (typeof card !== 'string' || !/^[0-9a-f-]{36}$/.test(card)) throw new Error('Not a card.')
    return d.previews.get(card)
  })
}
