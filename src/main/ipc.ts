// The IPC handlers behind window.studio (src/shared/api.ts). Every value from
// the renderer is checked here before it's used.

import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { clipboard, dialog, shell, type BrowserWindow } from 'electron'
import type { ModelsState } from '@shared/api'
import type { AppInfo, KeyKind, ThemePref } from '@shared/types'
import { log } from './core/logger'
import { externalAllowed } from './core/net-guard'
import { handle } from './ipc-guard'
import type { OpenAIClient } from './openai/client'
import type { Database } from './services/db'
import { storageUsage } from './services/library'
import type { ModelsService } from './services/models'
import type { SecretsService } from './services/secrets'
import type { SettingsService } from './services/settings'
import type { TrashService } from './services/trash'

export interface IpcDeps {
  info: () => AppInfo
  fixtures: boolean
  dataDir: string
  logsDir: string
  libraryDir: () => string
  settings: SettingsService
  secrets: SecretsService
  models: ModelsService
  client: () => OpenAIClient
  db: Database
  trash: TrashService
  window: () => BrowserWindow | undefined
  applyTheme: (pref: ThemePref, resolved: 'light' | 'dark') => void
}

const THEMES: ThemePref[] = ['light', 'dark', 'system']
const KINDS: KeyKind[] = ['api', 'admin']

function oneOf<T extends string>(v: unknown, list: readonly T[], name: string): T {
  if (typeof v !== 'string' || !list.includes(v as T)) throw new Error(`Invalid ${name}`)
  return v as T
}

function str(v: unknown, name: string, max = 10_000): string {
  if (typeof v !== 'string' || v.length > max) throw new Error(`Invalid ${name}`)
  return v
}

function ids(v: unknown): string[] {
  if (
    !Array.isArray(v) ||
    v.length > 10_000 ||
    !v.every((x) => typeof x === 'string' && x.length < 200)
  )
    throw new Error('Invalid ids')
  return v as string[]
}

async function isFolder(p: string): Promise<boolean> {
  return stat(p).then(
    (s) => s.isDirectory(),
    () => false
  )
}

export function registerIpc(d: IpcDeps): void {
  handle('app:info', () => d.info())
  handle('settings:get', () => d.settings.value)
  handle('settings:update', async (_e, patch: unknown) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch))
      throw new Error('Invalid settings')
    // A library folder (a place the app writes to) must be an existing folder:
    // normally it comes from the folder picker; Undo after a reset puts one back.
    if (
      'library' in patch &&
      patch.library &&
      typeof patch.library === 'object' &&
      'folder' in patch.library
    ) {
      const folder = (patch.library as { folder?: unknown }).folder
      if (folder !== null && folder !== d.settings.value.library.folder) {
        if (d.fixtures) throw new Error('Fixtures mode keeps its own library folder.')
        if (typeof folder !== 'string' || !isAbsolute(folder) || !(await isFolder(folder)))
          throw new Error('Choose the library folder with “Change folder…”.')
      }
    }
    return d.settings.update(patch)
  })
  handle('theme:set', (_e, pref: unknown, resolved: unknown) => {
    d.applyTheme(oneOf(pref, THEMES, 'theme'), oneOf(resolved, ['light', 'dark'] as const, 'theme'))
  })

  handle('keys:status', () => d.secrets.status())
  handle('keys:set', async (_e, kind: unknown, key: unknown) => {
    const k = oneOf(kind, KINDS, 'key kind')
    const status = await d.secrets.set(k, str(key, 'key', 600))
    if (k === 'api') d.models.clear()
    return status
  })
  handle('keys:remove', async (_e, kind: unknown) => {
    const k = oneOf(kind, KINDS, 'key kind')
    const status = await d.secrets.remove(k)
    if (k === 'api') d.models.clear()
    return status
  })
  handle('openai:test', () => d.models.testConnection())
  handle('openai:lastConnection', () => d.models.lastConnection())
  handle('models:get', (): ModelsState => d.models.state())
  handle('models:refresh', () => d.models.refresh())

  handle('db:projects', () => d.db.projects.list())
  handle('db:sessions', () => d.db.sessions.list())

  handle('trash:list', () => d.trash.list())
  handle('trash:restore', (_e, v: unknown) => d.trash.restore(ids(v)))
  handle('trash:prepareDelete', (_e, v: unknown) =>
    d.trash.prepareDelete(v === 'all' ? 'all' : ids(v))
  )
  handle('trash:deleteForever', (_e, token: unknown) =>
    d.trash.deleteForever(str(token, 'token', 100))
  )

  handle('library:choose', async () => {
    // Fixtures mode shows fake paths only: no real folder is picked there.
    if (d.fixtures) return null
    const win = d.window()
    const opts = {
      title: 'Choose the library folder',
      defaultPath: d.libraryDir(),
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const folder = r.canceled ? undefined : r.filePaths[0]
    if (!folder) return null
    d.settings.update({ library: { ...d.settings.value.library, folder } })
    log.info('Library folder changed')
    return folder
  })
  handle('folder:open', async (_e, which: unknown) => {
    const w = oneOf(which, ['library', 'data', 'logs'] as const, 'folder')
    const path = w === 'library' ? d.libraryDir() : w === 'data' ? d.dataDir : d.logsDir
    const err = await shell.openPath(path)
    if (err) throw new Error(err)
  })
  handle('storage:usage', () => storageUsage(d.dataDir, d.libraryDir()))

  handle('shell:openExternal', async (_e, url: unknown) => {
    const u = str(url, 'url', 2000)
    if (!externalAllowed(u)) throw new Error('Only OpenAI’s pages open from here.')
    await shell.openExternal(u)
  })
  handle('clipboard:write', (_e, text: unknown) => {
    clipboard.writeText(str(text, 'text', 100_000))
  })
}
