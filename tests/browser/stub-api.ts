// An in-memory window.studio for the browser tests: the real settings
// validation and model catalog, sample projects and chats, a Trash, and a
// call log the tests read. No Electron, no disk, no network.

import type { ModelsState, StudioApi } from '../../src/shared/api'
import type { Project, Session, TrashItem } from '../../src/shared/entities'
import { buildCatalog } from '../../src/shared/openai/models'
import { applySettingsPatch } from '../../src/shared/settings-schema'
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type ConnectionResult,
  type KeyStatus
} from '../../src/shared/types'
import { FAKE_MODELS } from '../../tools/fake-openai/models'
import type { StubOptions } from './types'

export type { StubOptions }

export interface StubState {
  calls: { name: string; args: unknown[] }[]
  settings: AppSettings
  keys: KeyStatus
  trash: TrashItem[]
  failSettings: boolean
}

const NOW = Date.now()
const H = 3_600_000

const projects: Project[] = [
  {
    id: 'p-brand',
    name: 'Brand kit',
    color: 'violet',
    order: 0,
    createdAt: NOW - 90 * H,
    updatedAt: NOW - H,
    pinned: true
  },
  {
    id: 'p-book',
    name: 'Picture book',
    color: 'amber',
    order: 1,
    createdAt: NOW - 90 * H,
    updatedAt: NOW - 2 * H
  }
]

const sessions: Session[] = [
  {
    id: 's-1',
    title: 'Mascot: friendly fox',
    projectId: 'p-brand',
    createdAt: NOW - 50 * H,
    updatedAt: NOW - 2 * H,
    messageCount: 6,
    costUsd: 0.21
  },
  {
    id: 's-2',
    title: 'Chapter 1: the lantern',
    projectId: 'p-book',
    createdAt: NOW - 50 * H,
    updatedAt: NOW - 3 * H,
    messageCount: 4
  },
  {
    id: 's-3',
    title: 'Cozy reading nook',
    projectId: null,
    createdAt: NOW - 20 * H,
    updatedAt: NOW - H / 2,
    messageCount: 8
  },
  {
    id: 's-4',
    title: 'Isometric city block',
    projectId: null,
    createdAt: NOW - 20 * H,
    updatedAt: NOW - 5 * H,
    messageCount: 3,
    pinned: true
  },
  {
    id: 's-5',
    title: 'Pixel art swords',
    projectId: null,
    createdAt: NOW - 400 * H,
    updatedAt: NOW - 300 * H,
    messageCount: 2,
    archived: true
  }
]

export function installStubApi(opts: StubOptions = {}): StubState {
  const state: StubState = {
    calls: [],
    settings: { ...structuredClone(DEFAULT_SETTINGS), onboarded: opts.onboarded ?? !opts.noKey },
    keys: {
      encryptionAvailable: true,
      api: opts.noKey ? null : { kind: 'api', masked: 'sk-fake-…test', addedAt: NOW - H },
      admin: null,
      unreadable: []
    },
    trash: [
      {
        id: 't-1',
        entries: [
          {
            kind: 'image',
            record: {
              id: 'a-9',
              path: 'C:\\lib\\.trash\\t-1\\harbor.png',
              name: 'Moonlit harbor',
              format: 'png',
              createdAt: NOW - 9 * H
            }
          }
        ],
        files: [
          { from: 'C:\\lib\\harbor.png', to: 'C:\\lib\\.trash\\t-1\\harbor.png', bytes: 4096 }
        ],
        label: 'Image “Moonlit harbor”',
        trashedAt: NOW - 3 * H
      },
      {
        id: 't-2',
        entries: [
          {
            kind: 'session',
            record: {
              id: 's-9',
              title: 'Old logo ideas',
              projectId: null,
              createdAt: 0,
              updatedAt: 0,
              messageCount: 1
            }
          }
        ],
        files: [],
        label: 'Chat “Old logo ideas”',
        trashedAt: NOW - 30 * H
      }
    ],
    failSettings: false
  }
  let connection: ConnectionResult | null = opts.noKey
    ? null
    : { ok: true, at: NOW - 60_000, modelCount: FAKE_MODELS.length }
  let catalog = opts.noKey ? null : buildCatalog(FAKE_MODELS, new Date())
  let pending: { token: string; ids: string[] } | null = null
  let refreshing = !!opts.startRefreshing || !!opts.raceRefresh
  const models = (): ModelsState => ({ catalog, refreshing })
  const modelListeners = new Set<
    (s: { models: ModelsState; connection: ConnectionResult | null }) => void
  >()
  if (refreshing)
    setTimeout(
      () => {
        refreshing = false
        for (const l of modelListeners) l({ models: models(), connection })
      },
      opts.raceRefresh ? 100 : 2000
    )
  let firstModelsCall = true
  const log = (name: string, ...args: unknown[]): void => {
    state.calls.push({ name, args })
  }

  const api: StudioApi = {
    getInfo: async () => ({
      version: '0.1.0',
      fixtures: true,
      platform: 'win32',
      dataDir: 'C:\\Users\\alex\\AppData\\Roaming\\ImageStudio',
      libraryDir: 'C:\\Users\\alex\\Pictures\\Image Studio',
      logsDir: 'C:\\Users\\alex\\AppData\\Roaming\\ImageStudio\\logs',
      encryptionAvailable: true,
      apiBase: 'http://127.0.0.1:1/v1'
    }),
    getSettings: async () => state.settings,
    updateSettings: async (patch) => {
      log('updateSettings', patch)
      if (state.failSettings) throw new Error('Couldn’t write settings.json')
      state.settings = applySettingsPatch(state.settings, patch)
      return state.settings
    },
    setTheme: async () => undefined,
    keyStatus: async () => state.keys,
    setKey: async (kind, key) => {
      log('setKey', kind)
      if (!key.startsWith('sk-')) throw new Error('OpenAI keys start with “sk-”.')
      state.keys = {
        ...state.keys,
        [kind]: { kind, masked: `sk-…${key.slice(-4)}`, addedAt: Date.now() }
      }
      return state.keys
    },
    removeKey: async (kind) => {
      log('removeKey', kind)
      state.keys = { ...state.keys, [kind]: null }
      if (kind === 'api') {
        catalog = null
        connection = null
      }
      return state.keys
    },
    testConnection: async () => {
      log('testConnection')
      catalog = buildCatalog(FAKE_MODELS, new Date())
      connection = { ok: true, at: Date.now(), modelCount: FAKE_MODELS.length }
      return connection
    },
    lastConnection: async () => connection,
    models: async () => {
      const snapshot = models()
      // The race: the first answer was taken before the refresh ended, and arrives after its event.
      if (opts.raceRefresh && firstModelsCall) {
        firstModelsCall = false
        await new Promise((r) => setTimeout(r, 400))
      }
      return snapshot
    },
    refreshModels: async () => models(),
    listProjects: async () => projects,
    listSessions: async () => sessions,
    listTrash: async () => state.trash,
    restoreFromTrash: async (ids) => {
      log('restoreFromTrash', ids)
      state.trash = state.trash.filter((t) => !ids.includes(t.id))
      return { restored: ids.length, renamed: [], unavailable: [] }
    },
    prepareDelete: async (ids) => {
      log('prepareDelete', ids)
      const chosen = ids === 'all' ? state.trash : state.trash.filter((t) => ids.includes(t.id))
      pending = { token: `tok-${state.calls.length}`, ids: chosen.map((t) => t.id) }
      return {
        token: pending.token,
        items: chosen.length,
        files: chosen.reduce((n, t) => n + t.files.length, 0),
        bytes: chosen.reduce((n, t) => n + t.files.reduce((m, f) => m + f.bytes, 0), 0),
        expiresAt: Date.now() + 120_000
      }
    },
    deleteForever: async (token) => {
      log('deleteForever', token)
      if (!pending || pending.token !== token)
        throw new Error('Deleting for good needs a fresh confirmation.')
      const ids = pending.ids
      pending = null
      if (opts.deleteFails) {
        const labels = state.trash.filter((t) => ids.includes(t.id)).map((t) => t.label)
        return { deleted: 0, unavailable: [], failed: labels }
      }
      state.trash = state.trash.filter((t) => !ids.includes(t.id))
      return { deleted: ids.length, unavailable: [], failed: [] }
    },
    chooseLibraryFolder: async () => null,
    openFolder: async (which) => log('openFolder', which),
    storageUsage: async () => ({
      dataBytes: 120_000,
      libraryBytes: 52_000_000,
      trashBytes: 4096,
      thumbsBytes: 0
    }),
    openExternal: async (url) => log('openExternal', url),
    copyText: async () => undefined,
    onModelsChanged: (cb) => {
      modelListeners.add(cb)
      return () => modelListeners.delete(cb)
    },
    onNavigate: () => () => undefined
  }
  window.studio = api
  ;(window as unknown as { stub: StubState }).stub = state
  return state
}
