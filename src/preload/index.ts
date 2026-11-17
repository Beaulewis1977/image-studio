// The bridge between the window and the main process: exactly the StudioApi
// (src/shared/api.ts), as window.studio. The page gets no Node, no Electron,
// and no keys.

import { contextBridge, ipcRenderer } from 'electron'
import type { StudioApi } from '@shared/api'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

const api: StudioApi = {
  getInfo: () => invoke('app:info'),
  getSettings: () => invoke('settings:get'),
  updateSettings: (patch) => invoke('settings:update', patch),
  setTheme: (pref, resolved) => invoke('theme:set', pref, resolved),

  keyStatus: () => invoke('keys:status'),
  setKey: (kind, key) => invoke('keys:set', kind, key),
  removeKey: (kind) => invoke('keys:remove', kind),
  testConnection: () => invoke('openai:test'),
  lastConnection: () => invoke('openai:lastConnection'),

  models: () => invoke('models:get'),
  refreshModels: () => invoke('models:refresh'),

  listProjects: () => invoke('db:projects'),
  listSessions: () => invoke('db:sessions'),

  listTrash: () => invoke('trash:list'),
  restoreFromTrash: (ids) => invoke('trash:restore', ids),
  prepareDelete: (ids) => invoke('trash:prepareDelete', ids),
  deleteForever: (token) => invoke('trash:deleteForever', token),

  chooseLibraryFolder: () => invoke('library:choose'),
  openFolder: (which) => invoke('folder:open', which),
  storageUsage: () => invoke('storage:usage'),

  openExternal: (url) => invoke('shell:openExternal', url),
  copyText: (text) => invoke('clipboard:write', text),

  onModelsChanged: (cb) => {
    const listener = (_e: unknown, s: unknown): void => {
      if (s && typeof s === 'object') cb(s as Parameters<typeof cb>[0])
    }
    ipcRenderer.on('models:changed', listener)
    return () => ipcRenderer.removeListener('models:changed', listener)
  },
  onNavigate: (cb) => {
    const listener = (_e: unknown, dir: unknown): void => {
      if (dir === 'back' || dir === 'forward') cb(dir)
    }
    ipcRenderer.on('app:navigate', listener)
    return () => ipcRenderer.removeListener('app:navigate', listener)
  }
}

contextBridge.exposeInMainWorld('studio', api)
