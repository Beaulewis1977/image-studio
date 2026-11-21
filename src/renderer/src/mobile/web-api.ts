// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis):
// the transport (requests, the WebSocket with reconnect and a polling
// fallback, pairing and push). The API object is Image Studio's own.
//
// The phone's window.studio: the same StudioApi the PC's window gets over
// IPC, here over HTTPS to the PC (only what its allow-list answers) and a
// WebSocket for live updates. The token goes in the Authorization header
// only, never in an address; images load from /api/image/… and the service
// worker adds the header (sw.js). What only the PC can do says so.

import type { AttachResult, StudioApi } from '@shared/api'
import type { ChatChange, PartialPreview } from '@shared/chat'
import type { PhoneEvent, PhoneMe } from '@shared/phone'
import type { AppInfo } from '@shared/types'
import { clearSwToken, saveSwToken } from './token'

const TOKEN_KEY = 'studio.phone.token'

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

let token = readToken()

function saveToken(t: string | null): void {
  token = t
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Private mode: paired until the tab closes.
  }
  void (t ? saveSwToken(t) : clearSwToken()).catch(() => undefined)
}

/** The PC said no; `code` 'pc-only': only the PC can OK it. */
export class PhoneHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string
  ) {
    super(message)
    this.name = status === 409 && code === 'pc-only' ? 'PcOnlyError' : 'PhoneHttpError'
  }
}

type Channel = Extract<PhoneEvent, { type: 'event' }>['channel']
export type Conn = 'connecting' | 'live' | 'offline'

const listeners = new Map<Channel, Set<() => void>>()
const chatListeners = new Set<(c: ChatChange) => void>()
const partialListeners = new Set<(p: PartialPreview) => void>()
const toastListeners = new Set<(t: { title: string; body?: string }) => void>()
const authListeners = new Set<(paired: boolean) => void>()
const connListeners = new Set<(c: Conn) => void>()
let conn: Conn = 'offline'
/** The chat on screen: its live changes come over the WebSocket. */
let watching: string | null = null

function setConn(c: Conn): void {
  conn = c
  connListeners.forEach((cb) => cb(c))
}

function unpaired(): void {
  saveToken(null)
  ws?.close()
  authListeners.forEach((cb) => cb(false))
}

async function failure(res: Response): Promise<never> {
  const j = await res
    .json()
    .then((x: { error?: string; code?: string }) => x)
    .catch(() => ({}) as { error?: string; code?: string })
  if (res.status === 401) unpaired()
  throw new PhoneHttpError(res.status, j.error ?? `The PC answered ${res.status}`, j.code)
}

function auth(): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...auth()
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'omit'
  })
  if (!res.ok) return failure(res)
  return (await res.json()) as T
}

/** Bytes to the PC (an upload, a painted layer, a copy). */
async function sendBytes<T>(path: string, bytes: Uint8Array, type: string): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': type, ...auth() },
    body: new Blob([bytes as Uint8Array<ArrayBuffer>], { type }),
    cache: 'no-store',
    credentials: 'omit'
  })
  if (!res.ok) return failure(res)
  return (await res.json()) as T
}

/** An image from the PC (the full file), with the token in the header. */
async function imageBlob(id: string, kind: 'full' | 'download' = 'full'): Promise<Blob> {
  const res = await fetch(`/api/image/${encodeURIComponent(id)}/${kind}`, {
    headers: auth(),
    credentials: 'omit'
  })
  if (!res.ok) return failure(res)
  return res.blob()
}

function rpc<T>(method: string, ...args: unknown[]): Promise<T> {
  return request<T>('/api/rpc', { method, args })
}

const onPc = (what: string) => (): Promise<never> =>
  Promise.reject(new Error(`${what} is only on your PC (Image Studio there).`))

function subscribe(channel: Channel, cb: () => void): () => void {
  const set = listeners.get(channel) ?? new Set()
  set.add(cb)
  listeners.set(channel, set)
  return () => set.delete(cb)
}

function fire(channel?: Channel): void {
  for (const [ch, set] of listeners) if (!channel || ch === channel) set.forEach((cb) => cb())
}

// ------------------------------------------------------------ WebSocket

let ws: WebSocket | undefined
let retry = 0
let retryTimer: number | undefined
let pollTimer: number | undefined

function sendWatch(): void {
  if (ws?.readyState === WebSocket.OPEN)
    ws.send(JSON.stringify({ type: 'watch', sessionId: watching }))
}

function connect(): void {
  if (!token || ws) return
  window.clearTimeout(retryTimer)
  setConn('connecting')
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`
  let socket: WebSocket
  try {
    socket = new WebSocket(url)
  } catch {
    scheduleReconnect()
    return
  }
  ws = socket
  socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', token }))
  socket.onmessage = (m) => {
    let ev: PhoneEvent
    try {
      ev = JSON.parse(String(m.data)) as PhoneEvent
    } catch {
      return
    }
    if (ev.type === 'ready') {
      retry = 0
      window.clearInterval(pollTimer)
      pollTimer = undefined
      setConn('live')
      sendWatch()
      // Catch up on anything missed while disconnected.
      fire()
      if (watching) void reloadWatched()
    } else if (ev.type === 'event') fire(ev.channel)
    else if (ev.type === 'chat') chatListeners.forEach((cb) => cb(ev.change as ChatChange))
    else if (ev.type === 'partial')
      partialListeners.forEach((cb) => cb(ev.partial as PartialPreview))
    else if (ev.type === 'toast') toastListeners.forEach((cb) => cb(ev))
    else if (ev.type === 'revoked') unpaired()
  }
  socket.onclose = (e) => {
    ws = undefined
    if (e.code === 4401 || e.code === 4403) {
      // The token isn't valid: check with a normal request (401 unpairs).
      void request('/api/me').catch(() => undefined)
      setConn('offline')
      return
    }
    scheduleReconnect()
  }
}

function scheduleReconnect(): void {
  setConn('offline')
  if (!token) return
  retry++
  // WebSockets can be blocked: poll instead until they're back.
  if (retry >= 3 && !pollTimer)
    pollTimer = window.setInterval(() => {
      fire()
      if (watching) void reloadWatched()
    }, 20_000)
  retryTimer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(retry, 5)))
}

/** After a reconnect: the open chat as it is now (changes may have been missed). */
async function reloadWatched(): Promise<void> {
  const sid = watching
  if (!sid) return
  const v = await rpc<{ messages: ChatChange['messages']; queuePaused: boolean; busy: boolean }>(
    'openChat',
    sid
  ).catch(() => null)
  if (v && watching === sid)
    chatListeners.forEach((cb) =>
      cb({ sessionId: sid, messages: v.messages, queuePaused: v.queuePaused, busy: v.busy })
    )
}

if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && token && !ws) {
      retry = 0
      connect()
    }
  })

// ------------------------------------------------------------ files

/** iPhone's picker converts HEIC to JPEG when only these are asked for (HEIC is still refused if it comes). */
export const PHONE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'

function pickFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = PHONE_ACCEPT
    input.multiple = true
    input.style.display = 'none'
    input.addEventListener('change', () => {
      resolve([...(input.files ?? [])])
      input.remove()
    })
    input.addEventListener('cancel', () => {
      resolve([])
      input.remove()
    })
    document.body.appendChild(input)
    input.click()
  })
}

async function upload(bytes: Uint8Array, name: string): Promise<AttachResult> {
  try {
    return await sendBytes<AttachResult>(
      `/api/upload?name=${encodeURIComponent(name.slice(0, 200))}`,
      bytes,
      'application/octet-stream'
    )
  } catch (err) {
    return { ok: false, name, error: (err as Error).message }
  }
}

/** Save or share an image on the phone (the share sheet where there is one). */
async function saveToPhone(id: string, name?: string): Promise<null> {
  const blob = await imageBlob(id, 'download')
  const ext = blob.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'
  const fileName = `${(name ?? 'image').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)}.${ext}`
  const file = new File([blob], fileName, { type: blob.type })
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean }
  if (nav.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return null
    } catch (err) {
      if ((err as Error).name === 'AbortError') return null
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return null
}

// ------------------------------------------------------------ the API

let appVersion = ''

const info = (): AppInfo => ({
  version: appVersion,
  fixtures: false,
  platform: 'phone',
  dataDir: '',
  libraryDir: '',
  logsDir: '',
  encryptionAvailable: true,
  apiBase: '',
  fakeProviders: false
})

export const phoneApi: StudioApi = {
  getInfo: async () => info(),
  getSettings: () => rpc('getSettings'),
  updateSettings: onPc('Changing settings'),
  // The phone keeps its own theme (Settings on the phone).
  setTheme: async () => undefined,
  releaseImageMemory: () => undefined,

  keyStatus: onPc('Keys'),
  setKey: onPc('Keys'),
  removeKey: onPc('Keys'),
  testConnection: onPc('The connection test'),
  lastConnection: async () => null,

  models: () => rpc('models'),
  refreshModels: () => rpc('models'),
  providerNotes: async () => [],
  providerDates: async () => [],
  pickedModel: (kind, ref) => rpc('pickedModel', kind, ref),
  setFavorite: (ref, on) => rpc('setFavorite', ref, on),

  listProjects: () => rpc('listProjects'),
  renameProject: onPc('Changing a project'),
  pinProject: onPc('Changing a project'),
  archiveProject: onPc('Changing a project'),
  createProject: onPc('Making a project'),
  updateProject: onPc('Changing a project'),
  reorderProjects: onPc('Reordering projects'),
  trashProject: onPc('The Trash'),
  billingSummary: onPc('Billing'),
  costsStatus: onPc('Billing'),
  refreshCosts: onPc('Billing'),
  matchBalance: onPc('Billing'),
  listPresets: () => rpc('listPresets'),
  savePreset: onPc('Changing a style preset'),
  trashPreset: onPc('The Trash'),
  listSessions: () => rpc('listSessions'),
  sessionActivity: () => rpc('sessionActivity'),

  createSession: (projectId) => rpc('createSession', projectId ?? null),
  renameSession: (id, title) => rpc('renameSession', id, title),
  pinSession: (id, on) => rpc('pinSession', id, on),
  archiveSession: (id, on) => rpc('archiveSession', id, on),
  moveSession: (id, projectId) => rpc('moveSession', id, projectId),
  branchSession: (id, messageId) => rpc('branchSession', id, messageId),
  setSessionOptions: (id, patch) => rpc('setSessionOptions', id, patch),
  trashSession: onPc('The Trash'),
  searchSessions: (q) => rpc('searchSessions', q),

  openChat: async (sid) => {
    watching = sid
    sendWatch()
    return rpc('openChat', sid)
  },
  sendDefaults: (sid) => rpc('sendDefaults', sid),
  estimate: (sid, draft) => rpc('estimate', sid, draft),
  send: (sid, draft) => rpc('send', sid, draft),
  stop: (sid) => rpc('stop', sid),
  stopAndSendNow: (sid, mid) => rpc('stopAndSendNow', sid, mid),
  editQueued: (sid, mid, text) => rpc('editQueued', sid, mid, text),
  removeQueued: (sid, mid) => rpc('removeQueued', sid, mid),
  resumeQueue: (sid) => rpc('resumeQueue', sid),
  confirm: (sid, mid, key, ok) => rpc('confirm', sid, mid, key, ok),
  retry: (sid, mid) => rpc('retry', sid, mid),
  confirmRetry: (sid, mid, ok) => rpc('confirmRetry', sid, mid, ok),
  markSeen: (sid) => rpc('markSeen', sid),

  getAsset: (id) => rpc('getAsset', id),
  attachFiles: async () => {
    const out: AttachResult[] = []
    for (const f of (await pickFiles()).slice(0, 16))
      out.push(await upload(new Uint8Array(await f.arrayBuffer()), f.name))
    return out
  },
  attachBytes: (bytes, name) => upload(bytes, name ?? 'Pasted image'),
  noLocationCopy: (id) => rpc('noLocationCopy', id),
  addImageCopy: (id, bytes, changes) =>
    sendBytes(
      `/api/copy?id=${encodeURIComponent(id)}&changes=${encodeURIComponent(changes.join(','))}`,
      bytes,
      'image/png'
    ),
  saveLayer: (kind, id, bytes) =>
    sendBytes(`/api/layer?kind=${kind}&id=${encodeURIComponent(id)}`, bytes, 'image/png'),
  imageBytes: async (id) => new Uint8Array(await (await imageBlob(id)).arrayBuffer()),
  estimateImageAction: (sid, base, action, o) => rpc('estimateImageAction', sid, base, action, o),
  runImageAction: (sid, base, action, o) => rpc('runImageAction', sid, base, action, o),
  lineage: (id) => rpc('lineage', id),
  copyImage: async (id) => {
    const blob = await imageBlob(id)
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
  },
  showImageInFolder: onPc('Show in folder'),
  saveImageCopy: async (id) => {
    const a = await rpc<{ name?: string } | null>('getAsset', id).catch(() => null)
    return saveToPhone(id, a?.name)
  },

  queryGallery: (q) => rpc('queryGallery', q),
  searchImages: (q) => rpc('searchImages', q),
  imageDetail: (id) => rpc('imageDetail', id),
  updateImages: (ids, patch) => rpc('updateImages', ids, patch),
  listTags: () => rpc('listTags'),
  renameTag: onPc('Renaming a tag'),
  removeTag: onPc('Removing a tag'),
  checkFiles: async () => 0,
  checkFile: async () => 'ok',
  clearThumbnails: onPc('The thumbnail cache'),
  trashImages: onPc('The Trash'),
  trashCollection: onPc('The Trash'),
  restoreImage: onPc('The Trash'),
  renameEffect: (id) => rpc('renameEffect', id),
  renameImage: (id, name) => rpc('renameImage', id, name),
  locatePick: onPc('Locate'),
  locate: onPc('Locate'),
  locateOthers: onPc('Locate'),
  scanLibrary: onPc('Import'),
  importFiles: onPc('Import'),
  exportPreview: onPc('Export'),
  exportImages: onPc('Export'),
  listCollections: () => rpc('listCollections'),
  createCollection: onPc('Making a collection'),
  renameCollection: onPc('Renaming a collection'),
  reorderCollections: onPc('Reordering collections'),

  listTrash: async () => [],
  restoreFromTrash: onPc('The Trash'),
  prepareDelete: onPc('The Trash'),
  deleteForever: onPc('The Trash'),

  chooseLibraryFolder: onPc('The library folder'),
  openFolder: onPc('Folders'),
  storageUsage: onPc('Storage'),

  openExternal: async (url) => {
    if (/^https:\/\//.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
  },
  copyText: (text) => navigator.clipboard.writeText(text),

  phoneStatus: onPc('Phone & remote'),
  phoneUpdate: onPc('Phone & remote'),
  phoneStart: onPc('Phone & remote'),
  phoneStop: onPc('Phone & remote'),
  phoneRetryServe: onPc('Phone & remote'),
  phonePair: onPc('Phone & remote'),
  phoneCancelPair: onPc('Phone & remote'),
  phoneRevoke: onPc('Phone & remote'),
  phoneRename: onPc('Phone & remote'),
  phoneActivity: onPc('Phone & remote'),
  phoneSendTest: onPc('Phone & remote'),
  phonePushOff: onPc('Phone & remote'),
  phonePushTest: onPc('Phone & remote'),
  phoneDiagnostics: onPc('Phone & remote'),
  tailscaleInstall: onPc('Installing Tailscale'),
  tailscaleLogin: onPc('Signing in to Tailscale'),
  phoneOpenLink: onPc('Phone & remote'),
  onPhoneChanged: () => () => undefined,

  onModelsChanged: (cb) =>
    subscribe('models', () => {
      void rpc<Awaited<ReturnType<StudioApi['models']>>>('models').then((models) =>
        cb({ models, connection: null })
      )
    }),
  onChatChanged: (cb) => {
    chatListeners.add(cb)
    return () => chatListeners.delete(cb)
  },
  onPartial: (cb) => {
    partialListeners.add(cb)
    return () => partialListeners.delete(cb)
  },
  onSessionsChanged: (cb) => subscribe('sessions', cb),
  onGalleryChanged: (cb) => subscribe('gallery', cb),
  onNavigate: () => () => undefined
}

/** What only the phone app needs: pairing, its own device, push. */
export const phone = {
  paired: (): boolean => !!token,
  connection: (): Conn => conn,
  async pair(code: string, name: string): Promise<void> {
    const r = await request<{ token: string }>('/api/pair', { code, name })
    saveToken(r.token)
    authListeners.forEach((cb) => cb(true))
    retry = 0
    connect()
  },
  async me(): Promise<PhoneMe> {
    const me = await request<PhoneMe>('/api/me')
    appVersion = me.appVersion
    return me
  },
  async unpair(): Promise<void> {
    await request('/api/unpair', {}).catch(() => undefined)
    unpaired()
  },
  renameDevice: (name: string): Promise<void> => request('/api/rename-device', { name }),
  /** The token again for the service worker (after it was restarted or updated). */
  syncToken: (): Promise<void> => (token ? saveSwToken(token) : Promise.resolve()),
  connect,
  /** The chat that's no longer on screen. */
  unwatch(): void {
    watching = null
    sendWatch()
  },
  on: (channel: Channel, cb: () => void): (() => void) => subscribe(channel, cb),
  onToast(cb: (t: { title: string; body?: string }) => void): () => void {
    toastListeners.add(cb)
    return () => toastListeners.delete(cb)
  },
  onAuth(cb: (paired: boolean) => void): () => void {
    authListeners.add(cb)
    return () => authListeners.delete(cb)
  },
  onConnection(cb: (c: Conn) => void): () => void {
    connListeners.add(cb)
    return () => connListeners.delete(cb)
  }
}
