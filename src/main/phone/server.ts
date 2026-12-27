// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// The phone companion's server: the phone web app, a small JSON API, the
// images (by id, never by path) and live updates over a WebSocket.
//
// It listens on 127.0.0.1 only (`tailscale serve` publishes it over HTTPS to
// your tailnet), answers only its own Host names (421 otherwise: no DNS
// rebinding), refuses POSTs from other origins, and every API call except
// pairing needs a paired phone's token in the Authorization header (never in
// a URL, never logged). Every answer is scrubbed (scrub.ts): no path on this
// PC, no key.

import { uploadLimit } from '@shared/documents'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { gzipSync } from 'node:zlib'
import { WebSocketServer, type WebSocket } from 'ws'
import type { PhoneEvent, PhoneMe } from '@shared/phone'
import { MAX_UPLOAD_BYTES } from '@shared/edits'
import { cleanDeviceName, type DeviceRegistry, type StoredDevice } from './devices'
import { LOOPBACK, originAllowed } from './network'
import { RateLimiter } from './rate-limit'
import { rpcMethod } from './rpc'
import { phoneError, toPhone, type ScrubOptions } from './scrub'
import type { WebAssets } from './web-assets'
import { toRenderer } from '../outgoing'
import { log } from '../core/logger'
import { byteRange, videoSpan } from '../core/byte-range'

export { byteRange }

export type ImageKind = 'thumb-256' | 'thumb-512' | 'full' | 'pixels' | 'download'

export interface ServerDeps {
  registry: DeviceRegistry
  /** Calls a window IPC handler as the phone (only channels from rpc.ts reach this). */
  call(channel: string, args: unknown[]): Promise<unknown>
  /** An image's bytes by id (thumbnail, full size, pixels, or the file to download), or undefined. */
  image(
    id: string,
    kind: ImageKind
  ): Promise<{ body: Buffer; type: string; name?: string } | undefined>
  /**
   * A video's own file (the app's, by id) and its size, or undefined (not a
   * video): its byte ranges are streamed from the file, never read whole.
   */
  video?(id: string): Promise<{ path: string; size: number; type: string } | undefined>
  /**
   * An image (or a file to discuss) the phone attached (the Phase 3 checks:
   * type, size, location). `imagesOnly`: from "Attach images" (a document is refused).
   */
  upload(bytes: Uint8Array, name: string, imagesOnly?: boolean): Promise<unknown>
  /** A mask or markup layer painted on the phone (checked: PNG, transparency, same size). */
  layer(kind: 'mask' | 'markup', assetId: string, bytes: Uint8Array): Promise<unknown>
  /** A copy made on the phone (PNG, smaller, without location), checked as on the PC. */
  copy(assetId: string, bytes: Uint8Array, changes: string[]): Promise<unknown>
  web: WebAssets
  flags(): { readOnly: boolean; confirmOnPc: boolean; appVersion: string; pushAllowed: boolean }
  /** Host header values to answer. */
  hosts(): Set<string>
  /** Folders to hide in what the phone gets. */
  scrub(): ScrubOptions
  /** Devices or connections changed (for Settings → Phone & remote). */
  changed(): void
  /** A phone watches this chat (its live changes go to that phone only). */
  watch?(deviceId: string, sessionIds: readonly string[]): void
  /** Web Push (opt-in): the public VAPID key, and this phone's subscription. */
  push?: {
    publicKey(): Promise<string>
    subscribe(deviceId: string, subscription: unknown): Promise<{ ok: boolean; error?: string }>
    unsubscribe(deviceId: string): void
    /** A test push to this phone only; how many were sent. */
    test(deviceId: string): Promise<number>
    state(deviceId: string, endpoint: unknown): { on: boolean; matches: boolean }
  }
  now?: () => number
}

/** JSON bodies: a message's text is at most 100,000 characters. */
const MAX_JSON = 512 * 1024
const AUTH_TIMEOUT_MS = 5000
/** A WebSocket sign-in ticket lasts this long, and works once. */
const TICKET_TTL_MS = 30_000
const MAX_SOCKETS_PER_DEVICE = 4
const ID_RE = /^[A-Za-z0-9-]{1,80}$/

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'microphone=(), geolocation=(), payment=(), usb=()'
}

/** For image and video files: no scripts, no outside loads, not framed (an SVG opened on its own). */
export const IMAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'"

function csp(host: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    // Images come as blobs (fetched with the token in a header, never in a URL).
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' wss://${host} ws://${host}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'"
  ].join('; ')
}

/** An SVG's pixels were asked for (a copy to attach, the mask editor), and there are none. */
export const NO_PIXELS =
  'This SVG can’t be drawn (it may be too complex), so it can’t be attached or painted on.'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly headers: Record<string, string> = {},
    readonly code?: string
  ) {
    super(message)
  }
}

/**
 * The ticket from a phone's first WebSocket message ({"type":"auth","ticket":…}),
 * if any. Browsers can't add headers to a WebSocket, so the phone first gets a
 * one-time ticket (30 s) with its token in the Authorization header: the
 * long-lived token itself never goes anywhere but that header.
 */
export function authTicket(data: unknown): string | undefined {
  const m = parseMessage(data)
  return m?.type === 'auth' && typeof m.ticket === 'string' ? m.ticket : undefined
}

function parseMessage(data: unknown): Record<string, unknown> | undefined {
  let msg: unknown
  try {
    msg = JSON.parse(String(data))
  } catch {
    return undefined
  }
  return msg && typeof msg === 'object' && !Array.isArray(msg)
    ? (msg as Record<string, unknown>)
    : undefined
}

/** The request's path, or undefined if it can't be parsed. */
function pathOf(url: string | undefined): string | undefined {
  try {
    return decodeURIComponent(new URL(url ?? '/', 'http://x').pathname)
  } catch {
    return undefined
  }
}

/**
 * Who is asking, for counting wrong pairing codes. Through `tailscale serve`
 * every request comes from 127.0.0.1, so Tailscale's own headers (set by the
 * proxy, which replaces any a client sends) tell the phones apart.
 */
function clientKey(req: IncomingMessage): string {
  const ts = req.headers['tailscale-user-login']
  const fwd = req.headers['x-forwarded-for']
  const via = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim()
  return `ts:${typeof ts === 'string' ? ts : ''}:${via ?? 'local'}`
}

function bearer(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : undefined
}

async function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > max) throw new HttpError(413, 'Request too large')
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > max) throw new HttpError(413, 'Request too large')
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const type = req.headers['content-type'] ?? ''
  if (!type.startsWith('application/json')) throw new HttpError(415, 'Send JSON')
  const body = await readBody(req, MAX_JSON)
  try {
    return body.length ? JSON.parse(body.toString('utf8')) : {}
  } catch {
    throw new HttpError(400, 'Bad JSON')
  }
}

/** A file name safe for Content-Disposition (ASCII, no quotes or slashes). */
function safeName(name: string | undefined, type: string): string {
  const ext = type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'
  const base = (name ?? 'image')
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/["\\/:*?<>|;]/g, '_')
    .trim()
    .slice(0, 100)
  return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base || 'image'}.${ext}`
}

/** The chat each socket (a tab) has on screen. */
const watched = new WeakMap<WebSocket, string | null>()

const NOT_PAIRED = 'This phone isn’t paired (or was revoked). Pair it again.'
const READ_ONLY = 'Read-only mode is on. Change it on the PC.'

export class PhoneServer {
  private server: Server | undefined
  private wss: WebSocketServer | undefined
  private sockets = new Map<string, Set<WebSocket>>()
  private heartbeat: NodeJS.Timeout | undefined
  private readonly pairLimiter: RateLimiter
  private readonly apiLimiter: RateLimiter
  private readonly writeLimiter: RateLimiter
  private readonly uploadLimiter: RateLimiter
  private lastAuthFailLog = 0

  constructor(private readonly deps: ServerDeps) {
    const now = deps.now
    this.pairLimiter = new RateLimiter([{ max: 20, windowMs: 60_000 }], now)
    this.apiLimiter = new RateLimiter([{ max: 600, windowMs: 60_000 }], now)
    this.writeLimiter = new RateLimiter([{ max: 60, windowMs: 60_000 }], now)
    this.uploadLimiter = new RateLimiter([{ max: 10, windowMs: 60_000 }], now)
  }

  get running(): boolean {
    return !!this.server?.listening
  }

  address(): { host: string; port: number } | undefined {
    const a = this.server?.address()
    return a && typeof a === 'object' ? { host: a.address, port: a.port } : undefined
  }

  /** Listen on 127.0.0.1 only (port 0: any free port, for tests). */
  async start(port: number): Promise<void> {
    await this.stop()
    const server = createServer((req, res) => void this.handle(req, res))
    server.headersTimeout = 15_000
    // Uploads over a phone connection may take a while.
    server.requestTimeout = 120_000
    server.keepAliveTimeout = 10_000
    const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 })
    server.on('upgrade', (req, socket, head) => {
      const host = (req.headers.host ?? '').toLowerCase()
      const hosts = this.deps.hosts()
      // Nothing here may throw: this runs outside any request's error handling.
      if (
        !hosts.has(host) ||
        !originAllowed(req.headers.origin, hosts) ||
        pathOf(req.url) !== '/api/ws'
      ) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => this.onSocket(ws))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, LOOPBACK, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    this.wss = wss
    this.heartbeat = setInterval(() => this.ping(), 30_000)
  }

  async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = undefined
    for (const set of this.sockets.values()) for (const ws of set) ws.terminate()
    this.sockets.clear()
    this.wss?.close()
    this.wss = undefined
    const s = this.server
    this.server = undefined
    if (s) {
      s.closeAllConnections()
      await new Promise<void>((resolve) => s.close(() => resolve()))
    }
  }

  // ---------------------------------------------------------- WebSocket

  private onSocket(ws: WebSocket): void {
    let device: StoredDevice | undefined
    const timer = setTimeout(() => ws.close(4401, 'auth timeout'), AUTH_TIMEOUT_MS)
    ;(ws as WebSocket & { alive?: boolean }).alive = true
    ws.on('pong', () => {
      ;(ws as WebSocket & { alive?: boolean }).alive = true
    })
    ws.on('message', (data) => {
      // Anything a client sends must be refused, never thrown: this runs
      // outside any request's error handling, in the app's main process.
      try {
        if (device) {
          // Signed in: the only thing a phone may say is which chat it has open (per tab).
          const m = parseMessage(data)
          if (m?.type !== 'watch') return
          const sid = m.sessionId === null ? null : String(m.sessionId ?? '')
          if (sid !== null && !ID_RE.test(sid)) return
          if (!this.deps.registry.isActive(device.id)) return
          watched.set(ws, sid)
          this.reportWatch(device.id)
          // Said after the watch is in place: a snapshot the phone loads after
          // this, plus the changes that follow it here, misses nothing. `n`
          // is the phone's number for this watch (which request it answers).
          const n = Number.isSafeInteger(m.n) ? (m.n as number) : undefined
          this.send(ws, { type: 'watching', sessionId: sid, ...(n === undefined ? {} : { n }) })
          return
        }
        // Before signing in, anything but a sign-in is ignored (the deadline still runs).
        const m = parseMessage(data)
        if (m?.type !== 'auth') return
        clearTimeout(timer)
        const d = this.useTicket(authTicket(data))
        if (!d) {
          this.authFailed()
          ws.close(4401, 'not paired')
          return
        }
        device = d
        this.addSocket(d, ws)
      } catch (err) {
        log.warn(`Phone WebSocket message refused: ${(err as Error)?.message}`)
        ws.terminate()
      }
    })
    ws.on('close', () => {
      clearTimeout(timer)
      if (!device) return
      const set = this.sockets.get(device.id)
      set?.delete(ws)
      watched.delete(ws)
      if (set && !set.size) this.sockets.delete(device.id)
      this.reportWatch(device.id)
      this.deps.changed()
    })
    ws.on('error', () => ws.terminate())
  }

  private addSocket(d: StoredDevice, ws: WebSocket): void {
    const set = this.sockets.get(d.id) ?? new Set()
    // A phone that reconnects a lot keeps only its newest connections.
    while (set.size >= MAX_SOCKETS_PER_DEVICE) {
      const oldest = set.values().next().value as WebSocket
      set.delete(oldest)
      oldest.terminate()
    }
    set.add(ws)
    this.sockets.set(d.id, set)
    this.send(ws, { type: 'ready' })
    this.deps.changed()
  }

  /**
   * Every 30 seconds: drop dead connections, and those of phones that are no
   * longer paired (expired); a live connection counts as the phone being used.
   */
  private ping(): void {
    for (const id of [...this.sockets.keys()]) {
      if (!this.deps.registry.isActive(id)) {
        this.disconnect(id)
        this.deps.changed()
      } else this.deps.registry.touch(id)
    }
    for (const set of this.sockets.values())
      for (const ws of set) {
        const w = ws as WebSocket & { alive?: boolean }
        if (!w.alive) {
          ws.terminate()
          continue
        }
        w.alive = false
        ws.ping()
      }
  }

  private send(ws: WebSocket, ev: PhoneEvent): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(ev))
  }

  /** Push to every connected phone (or one). Live data is scrubbed here. */
  broadcast(ev: PhoneEvent, deviceId?: string): number {
    const out =
      ev.type === 'chat'
        ? { ...ev, change: toPhone(toRenderer(ev.change), this.deps.scrub()) }
        : ev.type === 'partial'
          ? { ...ev, partial: toPhone(ev.partial, this.deps.scrub()) }
          : ev
    let n = 0
    for (const [id, set] of this.sockets) {
      if (deviceId && id !== deviceId) continue
      if (!this.deps.registry.isActive(id)) {
        this.disconnect(id)
        continue
      }
      for (const ws of set) {
        this.send(ws, out as PhoneEvent)
        n++
      }
    }
    return n
  }

  isConnected(deviceId: string): boolean {
    return (this.sockets.get(deviceId)?.size ?? 0) > 0
  }

  /** A revoked phone is told so and disconnected at once. */
  disconnect(deviceId: string): void {
    const set = this.sockets.get(deviceId)
    if (!set) return
    for (const ws of set) {
      this.send(ws, { type: 'revoked' })
      ws.close(4403, 'revoked')
    }
    this.sockets.delete(deviceId)
    this.reportWatch(deviceId)
  }

  // ---------------------------------------------------------------- HTTP

  private authFailed(): void {
    const t = (this.deps.now ?? Date.now)()
    if (t - this.lastAuthFailLog < 60_000) return
    this.lastAuthFailLog = t
    this.deps.registry.log({
      action: 'denied',
      detail: 'Refused a request without a valid phone token',
      ok: false
    })
  }

  private reply(
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    body: Buffer | string,
    type: string,
    headers: Record<string, string> = {}
  ): void {
    let data = typeof body === 'string' ? Buffer.from(body, 'utf8') : body
    const h: Record<string, string> = { ...SECURITY_HEADERS, 'Content-Type': type, ...headers }
    const compressible = /json|javascript|css|html|svg|manifest/.test(type)
    if (
      compressible &&
      data.length > 1024 &&
      /\bgzip\b/.test(String(req.headers['accept-encoding']))
    ) {
      data = gzipSync(data)
      h['Content-Encoding'] = 'gzip'
      h['Vary'] = 'Accept-Encoding'
    }
    h['Content-Length'] = String(data.length)
    res.writeHead(status, h)
    res.end(req.method === 'HEAD' ? undefined : data)
  }

  /** What each open tab of each phone has on screen (one tab hiding doesn't stop another). */
  private reportWatch(deviceId: string): void {
    const ids = new Set<string>()
    for (const ws of this.sockets.get(deviceId) ?? []) {
      const sid = watched.get(ws)
      if (sid) ids.add(sid)
    }
    this.deps.watch?.(deviceId, [...ids])
  }

  /** A pairing token or sign-in ticket: exactly as made, never scrubbed. */
  private credential(req: IncomingMessage, res: ServerResponse, value: object): void {
    this.reply(req, res, 200, JSON.stringify(value), 'application/json; charset=utf-8', {
      'Cache-Control': 'no-store'
    })
  }

  private json(req: IncomingMessage, res: ServerResponse, status: number, value: unknown): void {
    // Fixtures mode: sample paths (outgoing.ts); then nothing of this PC's (scrub.ts).
    const safe = toPhone(toRenderer(value), this.deps.scrub())
    this.reply(req, res, status, JSON.stringify(safe ?? null), 'application/json; charset=utf-8', {
      'Cache-Control': 'no-store'
    })
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = (req.headers.host ?? '').toLowerCase()
    if (!this.deps.hosts().has(host)) {
      this.reply(req, res, 421, 'Unknown host', 'text/plain; charset=utf-8')
      return
    }
    const path = pathOf(req.url)
    if (path === undefined) {
      this.reply(req, res, 400, 'Bad path', 'text/plain; charset=utf-8')
      return
    }
    try {
      if (path.startsWith('/api/')) {
        const image = path.startsWith('/api/image/')
        const getOk = path === '/api/me' || image
        if (req.method !== 'POST' && !(req.method === 'GET' && getOk))
          throw new HttpError(405, 'Method not allowed')
        // A page on another site is refused (browsers send Origin on POST).
        if (
          req.method === 'POST' &&
          req.headers.origin &&
          !originAllowed(req.headers.origin, this.deps.hosts())
        )
          throw new HttpError(403, 'Wrong origin')
        // The token goes in a header only: one in the address is refused (and never logged).
        if (/[?&](token|auth|access_token)=/i.test(req.url ?? ''))
          throw new HttpError(400, 'Send the token in the Authorization header')
        if (image) await this.image(req, res, path)
        else await this.api(req, res, path)
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD')
        throw new HttpError(405, 'Method not allowed')
      const file = await this.deps.web.file(path === '/' ? '/mobile.html' : path)
      if (!file) throw new HttpError(404, 'Not found')
      const isHtml = file.type.startsWith('text/html')
      this.reply(req, res, 200, file.body, file.type, {
        'Cache-Control': file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        ...(isHtml ? { 'Content-Security-Policy': csp(host) } : {})
      })
    } catch (err) {
      const e =
        err instanceof HttpError ? err : new HttpError(500, 'Something went wrong on the PC')
      if (!(err instanceof HttpError)) log.warn(`Phone server error: ${(err as Error)?.message}`)
      if (path.startsWith('/api/'))
        this.reply(
          req,
          res,
          e.status,
          JSON.stringify({ error: e.message, ...(e.code ? { code: e.code } : {}) }),
          'application/json; charset=utf-8',
          { 'Cache-Control': 'no-store', ...e.headers }
        )
      else this.reply(req, res, e.status, e.message, 'text/plain; charset=utf-8', e.headers)
    }
  }

  private device(req: IncomingMessage): StoredDevice {
    const d = this.deps.registry.authenticate(bearer(req))
    if (!d) {
      this.authFailed()
      throw new HttpError(401, NOT_PAIRED)
    }
    if (!this.apiLimiter.take(d.id))
      throw new HttpError(429, 'Too many requests', {
        'Retry-After': String(this.apiLimiter.retryAfter(d.id))
      })
    return d
  }

  /** The body may arrive slowly: check the phone again (revoked meanwhile?). */
  private stillPaired(d: StoredDevice): void {
    if (!this.deps.registry.isActive(d.id)) throw new HttpError(401, NOT_PAIRED)
  }

  private writable(d: StoredDevice, limiter = this.writeLimiter): void {
    if (this.deps.flags().readOnly) throw new HttpError(403, READ_ONLY)
    if (!limiter.take(d.id)) throw new HttpError(429, 'Too many changes. Wait a minute.')
  }

  /** GET /api/image/<id>/<thumb-256|thumb-512|full|pixels|download>: only by id, only with a token. */
  private async image(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const d = this.device(req)
    const m =
      /^\/api\/image\/([A-Za-z0-9-]{1,80})\/(thumb-256|thumb-512|full|pixels|download)$/.exec(path)
    if (!m) throw new HttpError(404, 'Not found')
    const kind = m[2] as ImageKind
    // A video: only the bytes asked for, streamed from its file.
    if (kind === 'full') {
      const v = await this.deps.video?.(m[1])
      if (v) {
        this.stillPaired(d)
        this.sendVideo(req, res, v)
        return
      }
    }
    const img = await this.deps.image(m[1], kind).catch((err: unknown) => {
      // An SVG the PC couldn't draw (too complex, say): said in the app's own words.
      if (kind === 'pixels') throw new HttpError(422, NO_PIXELS)
      throw err
    })
    if (!img) throw new HttpError(404, 'That image isn’t there any more.')
    this.stillPaired(d)
    // Nothing in an image runs, even opened on its own (an SVG in a new tab):
    // a sandbox with no scripts, in no frame.
    const sandbox = { 'Content-Security-Policy': IMAGE_CSP }
    // Videos (MP4, WebM conversions): byte ranges, which phone browsers
    // (Safari) need to play them. Only one range; anything else gets it all.
    if (kind === 'full' && /^(video|audio)\//.test(img.type)) {
      const range = byteRange(String(req.headers.range ?? ''), img.body.length)
      if (range === 'bad') {
        res.writeHead(416, { ...SECURITY_HEADERS, 'Content-Range': `bytes */${img.body.length}` })
        res.end()
        return
      }
      const part = range ? img.body.subarray(range.start, range.end + 1) : img.body
      this.reply(req, res, range ? 206 : 200, part, img.type, {
        ...sandbox,
        'Cache-Control': 'private, max-age=3600',
        'Accept-Ranges': 'bytes',
        ...(range
          ? { 'Content-Range': `bytes ${range.start}-${range.end}/${img.body.length}` }
          : {})
      })
      return
    }
    this.reply(req, res, 200, img.body, img.type, {
      ...sandbox,
      // An SVG is asked for again each time (1.14.0): what may be shown can change.
      'Cache-Control':
        kind === 'download' || kind === 'pixels'
          ? 'no-store'
          : img.type === 'image/svg+xml'
            ? 'no-cache'
            : 'private, max-age=3600',
      ...(kind === 'download'
        ? // A fixed name: an image's own name never goes into a header (the phone names the file itself).
          {
            'Content-Disposition': `attachment; filename="${safeName(`image-${m[1].slice(0, 8)}`, img.type)}"`
          }
        : {})
    })
  }

  /** A video's one byte range (or all of it), streamed from its file as it's sent. */
  private sendVideo(
    req: IncomingMessage,
    res: ServerResponse,
    v: { path: string; size: number; type: string }
  ): void {
    const span = videoSpan(String(req.headers.range ?? ''), v.size)
    if (span === 'bad') {
      res.writeHead(416, { ...SECURITY_HEADERS, 'Content-Range': `bytes */${v.size}` })
      res.end()
      return
    }
    res.writeHead(span.status, {
      ...SECURITY_HEADERS,
      'Content-Type': v.type,
      // Nothing in it runs, even opened on its own.
      'Content-Security-Policy': IMAGE_CSP,
      'Cache-Control': 'private, max-age=3600',
      ...span.headers
    })
    if (req.method === 'HEAD' || v.size === 0) {
      res.end()
      return
    }
    const stream = createReadStream(v.path, { start: span.start, end: span.end })
    stream.on('error', () => res.destroy())
    res.on('close', () => stream.destroy())
    stream.pipe(res)
  }

  /** One-time WebSocket tickets: ticket → the phone it was made for, until when. */
  private tickets = new Map<string, { deviceId: string; until: number }>()

  private makeTicket(d: StoredDevice): string {
    const t = (this.deps.now ?? Date.now)()
    for (const [k, v] of this.tickets) if (v.until < t) this.tickets.delete(k)
    const ticket = randomBytes(24).toString('base64url')
    this.tickets.set(ticket, { deviceId: d.id, until: t + TICKET_TTL_MS })
    return ticket
  }

  /** The phone a ticket was made for (once; expired, unknown or revoked: none). */
  private useTicket(ticket: string | undefined): StoredDevice | undefined {
    if (!ticket) return undefined
    const v = this.tickets.get(ticket)
    this.tickets.delete(ticket)
    if (!v || v.until < (this.deps.now ?? Date.now)()) return undefined
    if (!this.deps.registry.isActive(v.deviceId)) return undefined
    this.deps.registry.touch(v.deviceId)
    return this.deps.registry.get(v.deviceId)
  }

  private async api(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (path === '/api/pair') {
      const from = clientKey(req)
      if (!this.pairLimiter.take(from)) throw new HttpError(429, 'Too many tries. Wait a minute.')
      const body = (await readJson(req)) as { code?: unknown; name?: unknown }
      const r = this.deps.registry.pair(
        body.code,
        body.name,
        String(req.headers['user-agent'] ?? ''),
        from
      )
      if (!r.ok) throw new HttpError(r.status, r.error)
      this.deps.changed()
      // A credential the server just made: sent exactly as made (never through the scrubber).
      this.credential(req, res, {
        token: r.token,
        device: { id: r.device.id, name: r.device.name, createdAt: r.device.createdAt }
      })
      return
    }
    const d = this.device(req)
    const flags = this.deps.flags()
    switch (path) {
      case '/api/me': {
        const me: PhoneMe = {
          device: { id: d.id, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt },
          readOnly: flags.readOnly,
          confirmOnPc: flags.confirmOnPc,
          appVersion: flags.appVersion,
          push: !!d.push,
          pushAllowed: flags.pushAllowed
        }
        this.json(req, res, 200, me)
        return
      }
      case '/api/ws-ticket': {
        this.credential(req, res, { ticket: this.makeTicket(d) })
        return
      }
      case '/api/rpc': {
        const body = (await readJson(req)) as { method?: unknown; args?: unknown }
        this.stillPaired(d)
        const m = rpcMethod(body.method)
        if (!m) throw new HttpError(404, 'Not available from the phone')
        if (m.kind === 'write') this.writable(d)
        const args = Array.isArray(body.args) ? body.args.slice(0, m.args) : []
        let out: unknown
        try {
          out = await this.deps.call(m.channel, args)
        } catch (err) {
          throw this.callError(err)
        }
        if (m.kind === 'write' && !m.quiet) this.logWrite(d, String(body.method))
        this.json(req, res, 200, m.result ? m.result(out) : out)
        return
      }
      case '/api/upload':
      case '/api/layer':
      case '/api/copy': {
        this.writable(d, this.uploadLimiter)
        const q = new URL(req.url ?? '/', 'http://x').searchParams
        // An upload's limit by its name (a PDF 10 MB, a text file 1 MB):
        // Content-Length checked first, reading stopped past it.
        const bytes = await readBody(
          req,
          path === '/api/upload'
            ? uploadLimit((q.get('name') ?? 'Photo').slice(0, 200))
            : MAX_UPLOAD_BYTES
        )
        this.stillPaired(d)
        // The body may take a while: read-only may have been turned on meanwhile.
        if (this.deps.flags().readOnly) throw new HttpError(403, READ_ONLY)
        if (!bytes.length) throw new HttpError(400, 'Nothing was sent.')
        let out: unknown
        try {
          if (path === '/api/upload') {
            const name = (q.get('name') ?? 'Photo').slice(0, 200)
            out = await this.deps.upload(new Uint8Array(bytes), name, q.get('kind') === 'images')
          } else if (path === '/api/copy') {
            const id = q.get('id') ?? ''
            const changes = (q.get('changes') ?? '').split(',').filter(Boolean).slice(0, 3)
            if (!ID_RE.test(id)) throw new HttpError(400, 'Bad copy')
            out = await this.deps.copy(id, new Uint8Array(bytes), changes)
          } else {
            const kind = q.get('kind')
            const id = q.get('id') ?? ''
            if ((kind !== 'mask' && kind !== 'markup') || !ID_RE.test(id))
              throw new HttpError(400, 'Bad layer')
            out = await this.deps.layer(kind, id, new Uint8Array(bytes))
          }
        } catch (err) {
          throw this.callError(err)
        }
        this.deps.registry.log({
          action: path === '/api/upload' ? 'upload' : path === '/api/copy' ? 'copy' : 'mask',
          deviceId: d.id,
          device: d.name,
          detail:
            path === '/api/upload'
              ? 'Attached an image'
              : path === '/api/copy'
                ? 'Made a copy of an image to send'
                : 'Saved a painted layer',
          ok: true
        })
        this.json(req, res, 200, out)
        return
      }
      case '/api/push/key':
      case '/api/push/subscribe':
      case '/api/push/unsubscribe':
      case '/api/push/test':
      case '/api/push/check': {
        // In read-only mode only checking and a test alert (they change nothing on the PC).
        const push = this.deps.push
        if (!push) throw new HttpError(404, 'Not available')
        const body = (await readJson(req)) as { subscription?: unknown; endpoint?: unknown }
        this.stillPaired(d)
        if (path === '/api/push/key') {
          // Only for turning alerts on (refused in read-only mode), and getting
          // it may make or replace the PC's push keys: not in read-only mode.
          if (this.deps.flags().readOnly) throw new HttpError(403, READ_ONLY)
          if (!flags.pushAllowed)
            throw new HttpError(403, 'Push alerts are off on the PC (Settings → Phone & remote).')
          let publicKey: string
          try {
            publicKey = await push.publicKey()
          } catch (err) {
            throw new HttpError(503, phoneError(err, this.deps.scrub()))
          }
          this.json(req, res, 200, { publicKey })
          return
        }
        if (path === '/api/push/check') {
          this.json(req, res, 200, push.state(d.id, body.endpoint))
          return
        }
        // Turning alerts on or off changes the PC's record of this phone: not in read-only mode.
        if (path !== '/api/push/test' && this.deps.flags().readOnly)
          throw new HttpError(403, READ_ONLY)
        if (!this.writeLimiter.take(d.id))
          throw new HttpError(429, 'Too many changes. Wait a minute.')
        if (path === '/api/push/subscribe') {
          if (!flags.pushAllowed)
            throw new HttpError(403, 'Push alerts are off on the PC (Settings → Phone & remote).')
          const r = await push.subscribe(d.id, body.subscription)
          if (!r.ok && this.deps.flags().readOnly) throw new HttpError(403, READ_ONLY)
          if (!r.ok) throw new HttpError(400, r.error ?? 'Bad subscription')
          this.deps.changed()
          this.json(req, res, 200, { ok: true })
        } else if (path === '/api/push/unsubscribe') {
          push.unsubscribe(d.id)
          this.deps.changed()
          this.json(req, res, 200, { ok: true })
        } else this.json(req, res, 200, { sent: await push.test(d.id) })
        return
      }
      case '/api/unpair': {
        this.deps.registry.revoke(d.id, 'phone')
        this.disconnect(d.id)
        this.deps.changed()
        this.json(req, res, 200, { ok: true })
        return
      }
      case '/api/rename-device': {
        const body = (await readJson(req)) as { name?: unknown }
        this.writable(d)
        this.deps.registry.rename(d.id, cleanDeviceName(body.name))
        this.deps.changed()
        this.json(req, res, 200, { ok: true })
        return
      }
      default:
        throw new HttpError(404, 'Not found')
    }
  }

  /** A handler's error, as the phone sees it ("only the PC can OK this" gets its own code). */
  private callError(err: unknown): HttpError {
    if (err instanceof HttpError) return err
    const message = phoneError(err, this.deps.scrub())
    if ((err as Error)?.name === 'PcOnlyError') return new HttpError(409, message, {}, 'pc-only')
    return new HttpError(400, message)
  }

  /** Every change from a phone is in the activity log: what kind of change, never its text. */
  private logWrite(d: StoredDevice, method: string): void {
    this.deps.registry.log({ action: method, deviceId: d.id, device: d.name, ok: true })
  }
}
