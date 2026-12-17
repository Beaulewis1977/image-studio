// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis):
// the allow-list pattern; every entry is Image Studio's own.
//
// What a paired phone may call: a short allow-list of the window's own IPC
// handlers (each checks its arguments, as for the window), called in-process
// as the phone (ipc-guard.ts callAsPhone), so the chat service gates the
// request with origin 'phone'. Everything else is the PC's: keys, settings,
// budgets, the Admin key and Costs, the Trash and deleting, export, locate,
// import, folders, links, the clipboard, add-ons. "write" methods are refused
// in read-only mode and rate-limited.

import type { AppSettings } from '@shared/types'

export interface RpcMethod {
  channel: string
  kind: 'read' | 'write'
  /** How many arguments the handler takes (extra ones are dropped). */
  args: number
  /** Narrow the answer before it's scrubbed (e.g. only some settings). */
  result?: (out: unknown) => unknown
  /** A small change not worth a line in the activity log. */
  quiet?: boolean
}

/** The settings a phone sees: what its screens need, never folders, keys, budgets or the data folder. */
export function phoneSettings(s: AppSettings): Partial<AppSettings> {
  return {
    theme: s.theme,
    generation: s.generation,
    chat: s.chat,
    pickers: s.pickers,
    gallery: s.gallery,
    edits: s.edits,
    // Only what the phone shows: the daily cap (it can't change it).
    spending: { dailyCap: s.spending.dailyCap } as AppSettings['spending']
  }
}

const read = (channel: string, args = 0, result?: RpcMethod['result']): RpcMethod => ({
  channel,
  kind: 'read',
  args,
  ...(result ? { result } : {})
})
const write = (channel: string, args = 0, result?: RpcMethod['result']): RpcMethod => ({
  channel,
  kind: 'write',
  args,
  ...(result ? { result } : {})
})

/** Keyed by the StudioApi method the phone's app calls (src/shared/api.ts). */
export const RPC: Readonly<Record<string, RpcMethod>> = Object.freeze({
  // Reading
  getSettings: read('settings:get', 0, (s) => phoneSettings(s as AppSettings)),
  models: read('models:get'),
  listProjects: read('db:projects'),
  listSessions: read('db:sessions'),
  sessionActivity: read('sessions:activity'),
  searchSessions: read('sessions:search', 1),
  openChat: read('chat:open', 1),
  sendDefaults: read('chat:defaults', 1),
  estimate: read('chat:estimate', 2),
  estimateImageAction: read('chat:estimateAction', 4),
  listPresets: read('presets:list'),
  // "What was sent" (Phase 14a): read-only on the phone.
  sentText: read('sent:text', 1),
  getAsset: read('assets:get', 1),
  lineage: read('assets:lineage', 1),
  queryGallery: read('gallery:query', 1),
  searchImages: read('gallery:search', 1),
  imageDetail: read('gallery:detail', 1),
  listTags: read('gallery:tags'),
  listCollections: read('collections:list'),
  renameEffect: read('gallery:renameEffect', 1),

  // Changing (refused in read-only mode)
  // Clears the PC's "finished" dot: a change, so not in read-only mode (quietly logged as none).
  markSeen: { ...write('chat:seen', 1), quiet: true },
  createSession: write('sessions:create', 1),
  renameSession: write('sessions:rename', 2),
  pinSession: write('sessions:pin', 2),
  archiveSession: write('sessions:archive', 2),
  moveSession: write('sessions:move', 2),
  branchSession: write('sessions:branch', 3),
  setSessionOptions: write('sessions:options', 2),
  send: write('chat:send', 2),
  stop: write('chat:stop', 1),
  // Stopping waiting for a clip never costs anything (Phase 9b).
  stopClip: write('chat:stopClip', 3),
  stopAndSendNow: write('chat:stopAndSend', 2),
  editQueued: write('chat:editQueued', 3),
  removeQueued: write('chat:removeQueued', 2),
  resumeQueue: write('chat:resumeQueue', 1),
  // 1.10.2: the card the OK was given on is the last argument.
  confirm: write('chat:confirm', 5),
  retry: write('chat:retry', 2),
  confirmRetry: write('chat:confirmRetry', 4),
  runImageAction: write('chat:runAction', 4),
  noLocationCopy: write('attach:noLocation', 1),
  updateImages: write('gallery:update', 2),
  renameImage: write('gallery:rename', 2),
  pickedModel: write('pickers:picked', 2),
  setFavorite: write('pickers:favorite', 2, (s) => phoneSettings(s as AppSettings))
})

/** The method, if a phone may call it. */
export function rpcMethod(name: unknown): RpcMethod | undefined {
  return typeof name === 'string' && Object.hasOwn(RPC, name) ? RPC[name] : undefined
}
