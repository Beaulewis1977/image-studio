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
import { copyRefusal } from '@shared/edits'
import { unpackGalleryResult, type PackedGalleryResult } from '@shared/gallery'
import type { PhoneEvent, PhoneMe } from '@shared/phone'
import type { AppInfo } from '@shared/types'
import {
  DOC_EXTENSIONS,
  MAX_FILES_PER_MESSAGE,
  tooLargeText,
  tooManyFiles,
  uploadLimit
} from '@shared/documents'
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
/** `pixels`: to decode here (an SVG comes as the PNG the PC checked and drew, 1.14.0). */
async function imageBlob(id: string, kind: 'pixels' | 'download' = 'pixels'): Promise<Blob> {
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

/** Signed in on the current socket (nothing but the sign-in goes before that). */
let authed = false

/** Watches sent and not answered yet, by their number (each answer names the one it's for). */
const watchWaiters = new Map<number, (inPlace: boolean) => void>()
let watchCount = 0

function watchAcked(n: number | undefined): void {
  if (n === undefined) return
  watchWaiters.get(n)?.(true)
}

/** Every unanswered watch fails (the socket closed, or one went unanswered). */
function failWatches(): void {
  for (const done of [...watchWaiters.values()]) done(false)
}

/**
 * Tell the PC which chat the phone has on screen (none while the page is
 * hidden). Resolves to true once the PC has this very watch in place, so a
 * snapshot loaded after that misses no change. False when not connected,
 * or when the PC doesn't answer in 5 s: then the connection starts again
 * (signing in again reloads the open chat).
 */
function sendWatch(): Promise<boolean> {
  const visible = typeof document === 'undefined' || document.visibilityState === 'visible'
  const sid = visible ? watching : null
  const socket = ws
  if (!authed || socket?.readyState !== WebSocket.OPEN) return Promise.resolve(false)
  const n = ++watchCount
  socket.send(JSON.stringify({ type: 'watch', sessionId: sid, n }))
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      done(false)
      // No answer: this socket can't be trusted with the watch. Start again.
      if (ws === socket) socket.close(4000, 'watch not answered')
    }, 5000)
    const done = (inPlace: boolean): void => {
      if (!watchWaiters.delete(n)) return
      window.clearTimeout(timer)
      resolve(inPlace)
    }
    watchWaiters.set(n, done)
  })
}

/** Getting a ticket for a new socket (connect() isn't entered twice meanwhile). */
let connecting = false

function connect(): void {
  if (!token || ws || connecting) return
  window.clearTimeout(retryTimer)
  setConn('connecting')
  // Browsers can't add headers to a WebSocket: sign in with a one-time ticket
  // (30 s) fetched with the token in the Authorization header first, so the
  // socket's 5-second sign-in deadline never waits on this request. The token
  // itself never goes in a WebSocket message.
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`
  const pending = request<{ ticket: string }>('/api/ws-ticket', {})
  connecting = true
  void pending.then(
    ({ ticket }) => {
      connecting = false
      if (token) open(url, ticket)
    },
    () => {
      connecting = false
      // 401 has unpaired already; anything else (the PC unreachable): try again.
      if (token) scheduleReconnect()
      else setConn('offline')
    }
  )
}

function open(url: string, ticket: string): void {
  let socket: WebSocket
  try {
    socket = new WebSocket(url)
  } catch {
    scheduleReconnect()
    return
  }
  ws = socket
  authed = false
  socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', ticket }))
  socket.onmessage = (m) => {
    let ev: PhoneEvent
    try {
      ev = JSON.parse(String(m.data)) as PhoneEvent
    } catch {
      return
    }
    if (ev.type === 'ready') {
      authed = true
      retry = 0
      window.clearInterval(pollTimer)
      pollTimer = undefined
      setConn('live')
      // Catch up on anything missed while disconnected: the open chat once
      // the PC watches it for this socket.
      fire()
      void sendWatch().then((inPlace) => {
        if (inPlace) void reloadWatched()
      })
    } else if (ev.type === 'watching') watchAcked(ev.n)
    else if (ev.type === 'event') fire(ev.channel)
    else if (ev.type === 'chat') deliver(ev.change as ChatChange)
    else if (ev.type === 'partial')
      partialListeners.forEach((cb) => cb(ev.partial as PartialPreview))
    else if (ev.type === 'toast') toastListeners.forEach((cb) => cb(ev))
    else if (ev.type === 'revoked') unpaired()
  }
  socket.onclose = (e) => {
    ws = undefined
    authed = false
    // This socket's watches are gone with it.
    failWatches()
    if (e.code === 4401 || e.code === 4403) {
      // Signed out? A normal request tells (401 unpairs). Still paired (a
      // ticket too late, say), or the request failed too (the phone just
      // woke up): connect again.
      setConn('offline')
      void request('/api/me').then(
        () => scheduleReconnect(),
        () => {
          if (token) scheduleReconnect()
        }
      )
      return
    }
    scheduleReconnect()
  }
}

function scheduleReconnect(): void {
  setConn('offline')
  if (!token) return
  window.clearTimeout(retryTimer)
  retry++
  // WebSockets can be blocked: poll instead until they're back.
  if (retry >= 3 && !pollTimer)
    pollTimer = window.setInterval(() => {
      fire()
      if (watching) void reloadWatched()
    }, 20_000)
  retryTimer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(retry, 5)))
}

const resyncListeners = new Set<(sessionId: string) => Promise<void>>()

/**
 * Live changes for a chat whose snapshot is loading: held, then applied on
 * top of it, so an older snapshot never overwrites (or drops) a newer change.
 */
interface Hold {
  sessionId: string
  changes: ChatChange[]
}
let holds: Hold[] = []

function deliver(c: ChatChange): void {
  const h = holds.find((x) => x.sessionId === c.sessionId)
  if (h) h.changes.push(c)
  else chatListeners.forEach((cb) => cb(c))
}

function hold(sessionId: string): Hold {
  const h: Hold = { sessionId, changes: [] }
  holds.push(h)
  return h
}

function release(h: Hold): void {
  holds = holds.filter((x) => x !== h)
  for (const c of h.changes) deliver(c)
}

/** A reload is loading; another was asked for meanwhile (run it after: this one may be older). */
let reloading = false
let reloadAgain = false

/**
 * After a reconnect (or the phone coming back to the screen): the open chat
 * is loaded again in full and replaces what the phone had, since changes
 * (a queued message removed on the PC, say) may have been missed.
 */
async function reloadWatched(): Promise<void> {
  const sid = watching
  if (!sid) return
  if (reloading) {
    reloadAgain = true
    return
  }
  reloading = true
  const h = hold(sid)
  try {
    await Promise.all([...resyncListeners].map((cb) => cb(sid).catch(() => undefined)))
  } finally {
    release(h)
    reloading = false
    if (reloadAgain) {
      reloadAgain = false
      void reloadWatched()
    }
  }
}

if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    // Hidden (locked, another app): stop watching, so the PC sends push
    // alerts for the open chat. Back on screen: watch it, and reload it once
    // the PC watches it again.
    const watched = sendWatch()
    if (document.visibilityState !== 'visible') return
    if (token && !ws) {
      retry = 0
      connect()
    } else
      void watched.then((inPlace) => {
        if (inPlace) void reloadWatched()
      })
  })

// ------------------------------------------------------------ files

/** iPhone's picker converts HEIC to JPEG when only these are asked for (HEIC is still refused if it comes). */
export const PHONE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'

/** Text files and PDFs to discuss (Phase 11): a picker of their own, so the photo picker keeps PHONE_ACCEPT. */
export const PHONE_DOC_ACCEPT = DOC_EXTENSIONS.map((e) => `.${e}`).join(',')

function pickFiles(accept = PHONE_ACCEPT): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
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

async function upload(bytes: Uint8Array, name: string, imagesOnly = false): Promise<AttachResult> {
  try {
    return await sendBytes<AttachResult>(
      `/api/upload?name=${encodeURIComponent(name.slice(0, 200))}${imagesOnly ? '&kind=images' : ''}`,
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
  // image/svg+xml → .svg (not ".svg+xml").
  const ext =
    blob.type
      .split('/')[1]
      ?.replace('jpeg', 'jpg')
      .replace(/\+xml$/, '') ?? 'png'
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
  addKey: onPc('Keys'),
  useKey: onPc('Keys'),
  renameKey: onPc('Keys'),
  deleteKey: onPc('Keys'),
  testConnection: onPc('The connection test'),
  lastConnection: async () => null,
  endpoints: onPc('Custom endpoints'),
  addEndpoint: onPc('Custom endpoints'),
  updateEndpoint: onPc('Custom endpoints'),
  removeEndpoint: onPc('Custom endpoints'),
  endpointModels: onPc('Custom endpoints'),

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
  pendingChecks: async () => [],
  // Prices are set on the PC only.
  priceTables: async () => [],
  // Backups are made and imported on the PC only.
  backupSize: onPc('Backup'),
  createBackup: onPc('Backup'),
  chooseBackup: onPc('Import'),
  importBackup: onPc('Import'),
  resolvePendingCheck: onPc('Billing'),
  listPresets: () => rpc('listPresets'),
  savePreset: onPc('Changing a style preset'),
  addStarterPresets: onPc('Changing a style preset'),
  trashPreset: onPc('The Trash'),
  listSkills: onPc('Settings → Skills'),
  saveSkill: onPc('Settings → Skills'),
  setSkillEnabled: onPc('Settings → Skills'),
  duplicateSkill: onPc('Settings → Skills'),
  trashSkill: onPc('The Trash'),
  sentText: (sha) => rpc('sentText', sha),
  previewInstructions: onPc('Preview instructions'),
  listSessions: () => rpc('listSessions'),
  sessionActivity: () => rpc('sessionActivity'),

  createSession: (projectId) => rpc('createSession', projectId ?? null),
  renameSession: (id, title) => rpc('renameSession', id, title),
  pinSession: (id, on) => rpc('pinSession', id, on),
  archiveSession: (id, on) => rpc('archiveSession', id, on),
  moveSession: (id, projectId) => rpc('moveSession', id, projectId),
  branchSession: (id, messageId, before) => rpc('branchSession', id, messageId, before),
  setSessionOptions: (id, patch) => rpc('setSessionOptions', id, patch),
  trashSession: onPc('The Trash'),
  searchSessions: (q) => rpc('searchSessions', q),

  openChat: async (sid) => {
    watching = sid
    // Loaded once the PC watches it, so no change falls between the two (if
    // it doesn't answer, the connection starts again and reloads the chat).
    await sendWatch()
    // Changes that arrive while it loads wait until the caller has put the
    // snapshot in place (it does so as soon as this resolves), then apply on top.
    const h = hold(sid)
    try {
      return await rpc('openChat', sid)
    } finally {
      window.setTimeout(() => release(h), 0)
    }
  },
  sendDefaults: (sid) => rpc('sendDefaults', sid),
  estimate: (sid, draft) => rpc('estimate', sid, draft),
  send: (sid, draft) => rpc('send', sid, draft),
  stop: (sid) => rpc('stop', sid),
  stopClip: (sid, mid, key) => rpc('stopClip', sid, mid, key),
  keepOutsideMask: onPc('Keep outside the mask'),
  keepInfo: onPc('Keep outside the mask'),
  stopAndSendNow: (sid, mid) => rpc('stopAndSendNow', sid, mid),
  editQueued: (sid, mid, text) => rpc('editQueued', sid, mid, text),
  removeQueued: (sid, mid) => rpc('removeQueued', sid, mid),
  resumeQueue: (sid) => rpc('resumeQueue', sid),
  confirm: (sid, mid, key, ok, card) => rpc('confirm', sid, mid, key, ok, card),
  retry: (sid, mid) => rpc('retry', sid, mid),
  confirmRetry: (sid, mid, ok, card) => rpc('confirmRetry', sid, mid, ok, card),
  markSeen: (sid) => rpc('markSeen', sid),

  getAsset: (id) => rpc('getAsset', id),
  attachFiles: async (kind, left = MAX_FILES_PER_MESSAGE) => {
    const out: AttachResult[] = []
    const picked = await pickFiles(kind === 'files' ? PHONE_DOC_ACCEPT : PHONE_ACCEPT)
    // Files to discuss: more than the message's room is refused before any is read.
    const many = kind === 'files' ? tooManyFiles(picked.length, left) : null
    if (many) return [{ ok: false, name: `${picked.length} files`, error: many }]
    // Each one's size is checked before it's read.
    for (const f of picked.slice(0, 16))
      out.push(
        f.size > uploadLimit(f.name)
          ? { ok: false, name: f.name, error: tooLargeText(f.size, uploadLimit(f.name)) }
          : await upload(new Uint8Array(await f.arrayBuffer()), f.name, kind !== 'files')
      )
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
    // Over 40 MP: refused before anything is downloaded, as on the PC (1.10.0,
    // round 1 of the review).
    const a = await rpc<{ width?: number; height?: number } | null>('getAsset', id).catch(
      () => null
    )
    const refused = copyRefusal(a, true)
    if (refused) throw new Error(refused)
    const blob = await imageBlob(id)
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
  },
  showImageInFolder: onPc('Show in folder'),
  svgCode: onPc('View code'),
  // File access (Phase 12a) is on the PC only: the phone has no approved folders.
  fileFolders: async () => [],
  approveFolder: onPc('File access'),
  removeFolder: onPc('File access'),
  setFolderAi: onPc('File access'),
  listFolder: onPc('Your folders'),
  searchFiles: onPc('Your folders'),
  fileThumb: async () => null,
  previewFile: onPc('Your folders'),
  attachFromFolder: onPc('Your folders'),
  showFileInFolder: onPc('Show in folder'),
  fileAccessLog: onPc('The file-access log'),
  clearFileAccessLog: onPc('The file-access log'),
  onFileAccessLogChanged: () => () => undefined,
  // A file card's content (Phase 12b) is never on the phone: it shows only that the PC decides.
  aiFilePreview: async () => null,
  saveImageCopy: async (id) => {
    const a = await rpc<{ name?: string } | null>('getAsset', id).catch(() => null)
    return saveToPhone(id, a?.name)
  },

  queryGallery: (q) => rpc<PackedGalleryResult>('queryGallery', q).then(unpackGalleryResult),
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
  restorePrintSize: onPc('Changing settings'),
  printPlan: onPc('Save for print'),
  printFolder: onPc('Save for print'),
  printSave: onPc('Save for print'),
  printOpen: onPc('Save for print'),
  printShow: onPc('Save for print'),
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
  // The phone's page is a browser tab: nothing of the PC's to close.
  closeWindow: async () => undefined,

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
  ffmpegStatus: onPc('ffmpeg'),
  ffmpegCheck: onPc('ffmpeg'),
  ffmpegInstall: onPc('ffmpeg'),
  ffmpegCancel: onPc('ffmpeg'),
  ffmpegUseOwn: onPc('ffmpeg'),
  ffmpegRemove: onPc('ffmpeg'),
  onFfmpegChanged: () => () => undefined,
  convertStart: onPc('Converting'),
  convertCancel: onPc('Converting'),
  convertJobs: async () => [],
  convertPrepare: onPc('Converting'),
  // The phone plays results; it never starts conversions (Phase 7b).
  convertPreview: onPc('Converting'),
  convertCancelPreview: async () => undefined,
  convertAddAudio: async () => null,
  convertPresets: async () => [],
  saveConvertPreset: onPc('Converting'),
  trashConvertPreset: onPc('Converting'),
  onConvertChanged: () => () => undefined,
  // Batch from spreadsheet (Phase 15): nothing on the phone.
  batchJobs: async () => [],
  batchCreate: onPc('Batch jobs'),
  batchUpdate: onPc('Batch jobs'),
  batchUsePreset: onPc('Batch jobs'),
  batchPickCsv: onPc('Batch jobs'),
  batchImport: onPc('Batch jobs'),
  batchRows: onPc('Batch jobs'),
  batchPreview: onPc('Batch jobs'),
  batchPlan: onPc('Batch jobs'),
  batchSend: onPc('Batch jobs'),
  batchCancel: onPc('Batch jobs'),
  batchResolve: onPc('Batch jobs'),
  batchSetAside: onPc('Batch jobs'),
  batchTrash: onPc('Batch jobs'),
  batchChunks: async () => [],
  batchThumbs: onPc('Batch jobs'),
  batchOpenFolder: onPc('Batch jobs'),
  batchCheck: onPc('Batch jobs'),
  batchWriteCsv: onPc('Batch jobs'),
  batchChooseFolder: onPc('Batch jobs'),
  onBatchChanged: () => () => undefined,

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

// ------------------------------------------------------------ push (opt-in)

function pushSupported(): boolean {
  return (
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

function base64UrlBytes(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(
    s
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(s.length / 4) * 4, '=')
  )
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.length) return false
  const x = new Uint8Array(a)
  return x.every((v, i) => v === b[i])
}

export type PushState = 'on' | 'off' | 'denied' | 'unsupported' | 'unknown'

/** What only the phone app needs: pairing, its own device, push. */
export const phone = {
  /** This browser can receive push alerts here (iPhone: only from the Home Screen). */
  pushSupported,
  /**
   * 'on' only when this browser has a subscription and the PC holds that
   * same one for this phone; 'unknown' when the PC can't be reached.
   */
  async pushState(): Promise<PushState> {
    if (!pushSupported()) return 'unsupported'
    if (Notification.permission === 'denied') return 'denied'
    const reg = await navigator.serviceWorker.getRegistration()
    const sub = await reg?.pushManager.getSubscription()
    if (!sub || Notification.permission !== 'granted') return 'off'
    try {
      const pc = await request<{ on: boolean; matches: boolean }>('/api/push/check', {
        endpoint: sub.endpoint
      })
      return pc.on && pc.matches ? 'on' : 'off'
    } catch {
      return 'unknown'
    }
  },
  /** From a tap: asks for permission, subscribes, and gives the subscription to the PC. */
  async enablePush(): Promise<{ ok: boolean; error?: string }> {
    if (!pushSupported()) {
      const ios = /iPhone|iPad|iPod/.test(navigator.userAgent)
      const standalone =
        window.matchMedia?.('(display-mode: standalone)').matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true
      return {
        ok: false,
        error:
          ios && !standalone
            ? 'On iPhone and iPad, push alerts only work after adding this app to the Home Screen (Share → Add to Home Screen). Open it from there and try again.'
            : 'This browser can’t receive push alerts here.'
      }
    }
    try {
      const permission = await Notification.requestPermission()
      if (permission !== 'granted')
        return {
          ok: false,
          error:
            permission === 'denied'
              ? 'Notifications are blocked for this site. Allow them in the browser’s settings, then try again.'
              : 'Notifications weren’t allowed.'
        }
      const reg = await navigator.serviceWorker.ready
      const { publicKey } = await request<{ publicKey: string }>('/api/push/key', {})
      const key = base64UrlBytes(publicKey)
      let sub = await reg.pushManager.getSubscription()
      // One made for another key (the PC made new keys) is replaced.
      if (sub && !sameKey(sub.options.applicationServerKey, key)) {
        await sub.unsubscribe()
        sub = null
      }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      await request('/api/push/subscribe', { subscription: sub.toJSON() })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  },
  /** Off once the PC says so (if it can't be reached, it throws and stays on). */
  async disablePush(): Promise<void> {
    await request('/api/push/unsubscribe', {})
    if (!pushSupported()) return
    const reg = await navigator.serviceWorker.getRegistration()
    await (await reg?.pushManager.getSubscription())?.unsubscribe()
  },
  /** A test alert to this phone; resolves to how many were sent (0 or 1). */
  testPush: async (): Promise<number> =>
    (await request<{ sent: number }>('/api/push/test', {})).sent,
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
    void sendWatch()
  },
  on: (channel: Channel, cb: () => void): (() => void) => subscribe(channel, cb),
  /** The open chat must be loaded again in full (after a reconnect, or back on screen). */
  onResync(cb: (sessionId: string) => Promise<void>): () => void {
    resyncListeners.add(cb)
    return () => resyncListeners.delete(cb)
  },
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
