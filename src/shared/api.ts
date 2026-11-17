// What the renderer can ask the main process for: the preload script exposes
// exactly this object as `window.studio`. Keys never cross this boundary:
// only their masked form does.

import type { Project, Session, TrashItem, DeletePreview } from './entities'
import type { ModelCatalog } from './openai/models'
import type {
  AppInfo,
  AppSettings,
  ConnectionResult,
  KeyKind,
  KeyStatus,
  StorageUsage,
  ThemePref
} from './types'

export interface ModelsState {
  catalog: ModelCatalog | null
  /** The last refresh failed (the catalog shown is the cached one, if any). */
  error?: { kind: string; title: string; message: string }
  refreshing: boolean
}

export interface StudioApi {
  getInfo(): Promise<AppInfo>
  getSettings(): Promise<AppSettings>
  /** Merge and save; resolves to what was saved. Rejects (nothing saved) when invalid. */
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  setTheme(pref: ThemePref, resolved: 'light' | 'dark'): Promise<void>

  keyStatus(): Promise<KeyStatus>
  /** Encrypt and save a key (replaces the one saved). Rejects when Windows can't encrypt it. */
  setKey(kind: KeyKind, key: string): Promise<KeyStatus>
  /** The renderer asks before calling this. */
  removeKey(kind: KeyKind): Promise<KeyStatus>
  /** GET /v1/models with the saved API key. */
  testConnection(): Promise<ConnectionResult>
  lastConnection(): Promise<ConnectionResult | null>

  models(): Promise<ModelsState>
  refreshModels(): Promise<ModelsState>

  listProjects(): Promise<Project[]>
  listSessions(): Promise<Session[]>

  listTrash(): Promise<TrashItem[]>
  /** `unavailable`: items whose file isn't reachable now (a disconnected drive); they stay in the Trash. */
  restoreFromTrash(
    ids: string[]
  ): Promise<{ restored: number; renamed: string[]; unavailable: string[] }>
  /** Step one of a permanent delete: what it would remove, and a one-time token. */
  prepareDelete(ids: string[] | 'all'): Promise<DeletePreview>
  /** Step two: only with the token from prepareDelete (expires after 2 minutes). */
  deleteForever(token: string): Promise<{ deleted: number; unavailable: string[] }>

  chooseLibraryFolder(): Promise<string | null>
  openFolder(which: 'library' | 'data' | 'logs'): Promise<void>
  storageUsage(): Promise<StorageUsage>

  openExternal(url: string): Promise<void>
  copyText(text: string): Promise<void>

  /**
   * The models state changed in the main process (a refresh started or ended,
   * including the background one at start, or the key changed).
   */
  onModelsChanged(
    cb: (s: { models: ModelsState; connection: ConnectionResult | null }) => void
  ): () => void

  /** Windows' Back / Forward (mouse side buttons, keyboard Back key). */
  onNavigate(cb: (dir: 'back' | 'forward') => void): () => void
}
