// The network allow-list (CLAUDE.md hard rule 3). The main process talks to
// the API bases of the providers it has (https://api.openai.com/v1 and, from
// Phase 9a, https://generativelanguage.googleapis.com/v1beta; from 1.13.0,
// https://api.anthropic.com/v1; and the custom endpoints you add) and nothing
// else. In fixtures mode and tests it talks
// to the local fake servers instead, and never to a real API.
//
// Enforced in four places:
//  1. Each provider's client builds URLs only from its API base + allowed
//     paths (e.g. src/main/providers/openai/client.ts).
//  2. Every fetch in the main process goes through guardFetch: any other
//     origin is refused before a connection is made.
//  3. Result downloads (a generated image or video a provider serves from its
//     storage or CDN) are allowed only for the exact HTTPS URL the provider
//     returned for your own job, while that job's grant lasts (DownloadGrants),
//     and they never carry a key (src/main/net/downloader.ts).
//  4. The window's own requests (renderer) are cancelled unless they're the
//     app's files or the dev server (rendererRequestAllowed).
//  5. Web Push (phone companion, opt-in): an encrypted POST to a push
//     endpoint a paired phone gave, only on the browsers' push services
//     (PUSH_EXACT_HOSTS, PUSH_SUFFIX_HOSTS), checked again before each send,
//     no redirects, never a key (src/main/phone/webpush.ts).
//  6. The one-time ffmpeg download (Phase 7, approved 2026-11-21): only while
//     an install you agreed to runs (ToolDownloads), a GET of the pinned URL
//     on github.com and of the signed address it redirects to on
//     release-assets.githubusercontent.com; never a key (media/ffmpeg-tool.ts).

import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDevServerUrl } from './app-url'

export const OPENAI_ORIGIN = 'https://api.openai.com'
export const OPENAI_BASE = `${OPENAI_ORIGIN}/v1`
/** The Gemini API (Interactions API and the models list; checked 2026-11-24). */
export const GEMINI_ORIGIN = 'https://generativelanguage.googleapis.com'
export const GEMINI_BASE = `${GEMINI_ORIGIN}/v1beta`
/**
 * The Claude API (1.13.0, approved 2026-12-22): its client opens only
 * /messages and /models on it (never the Files, Batches, token counting or
 * Admin endpoints).
 */
export const ANTHROPIC_ORIGIN = 'https://api.anthropic.com'
export const ANTHROPIC_BASE = `${ANTHROPIC_ORIGIN}/v1`
/** Everything the app may ask of the Claude API's base (hard rule 3): nothing else on it. */
export const ANTHROPIC_ROUTES = ['POST /messages', 'GET /models']
/** Every real provider's API origin: a fake server's base may never be one of them. */
const REAL_ORIGINS = [OPENAI_ORIGIN, GEMINI_ORIGIN, ANTHROPIC_ORIGIN]

export class NetworkBlockedError extends Error {
  constructor(url: string) {
    let where = url
    try {
      where = new URL(url).origin
    } catch {
      // keep as is
    }
    super(`Blocked by the app’s network allow-list: ${where}`)
    this.name = 'NetworkBlockedError'
  }
}

function parse(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/** A loopback http(s) origin (the fake server): 127.0.0.1, ::1 or localhost, any port. */
export function isLoopbackOrigin(url: string): boolean {
  const u = parse(url)
  if (!u || u.username || u.password) return false
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  return u.hostname === '127.0.0.1' || u.hostname === '[::1]' || u.hostname === 'localhost'
}

/**
 * A provider's API base for this run. Real runs: exactly that provider's
 * base (`real`: https://api.openai.com/v1 by default,
 * https://generativelanguage.googleapis.com/v1beta for Gemini, or
 * https://api.anthropic.com/v1 for Claude). Fixtures and
 * tests (`fake: true`): a loopback base only, never a real API.
 */
export function checkApiBase(base: string, fake: boolean, real: string = OPENAI_BASE): string {
  const u = parse(base)
  if (!u) throw new NetworkBlockedError(base)
  const clean = `${u.origin}${u.pathname.replace(/\/+$/, '')}`
  if (fake) {
    if (!isLoopbackOrigin(clean) || REAL_ORIGINS.includes(u.origin))
      throw new Error('Fixtures mode and tests only talk to the local fake servers.')
    return clean
  }
  if (clean !== real || !REAL_ORIGINS.includes(u.origin)) throw new NetworkBlockedError(base)
  return clean
}

/** May the main process open this URL? Only the API base's origin (exactly). */
export function outboundAllowed(url: string, apiBase: string): boolean {
  const u = parse(url)
  const b = parse(apiBase)
  if (!u || !b || u.username || u.password) return false
  // A base at the origin's root (a custom endpoint at https://host, Phase 10a): that whole origin.
  if (b.pathname === '/') return u.origin === b.origin
  return (
    u.origin === b.origin && (u.pathname === b.pathname || u.pathname.startsWith(`${b.pathname}/`))
  )
}

/** Exactly one of the Claude API's two routes on `base`, with its own method. */
function anthropicAllowed(url: string, base: string, method: string): boolean {
  const u = parse(url)
  const b = parse(base)
  if (!u || !b || !outboundAllowed(url, base)) return false
  return ANTHROPIC_ROUTES.includes(`${method.toUpperCase()} ${u.pathname.slice(b.pathname.length)}`)
}

/** A host as it's reached: any port, and without the dots DNS allows at its end. */
const hostOf = (url: string): string => new URL(url).hostname.toLowerCase().replace(/\.+$/, '')

type FetchFn = typeof globalThis.fetch

/**
 * A base URL you enter in Settings (a custom endpoint, your Foundry
 * resource): HTTPS only, or http:// on this PC (a local model server). No
 * user name or password in it, no query or fragment. Returns it cleaned
 * (no trailing slash), or throws.
 */
export function checkUserBase(url: string): string {
  const u = parse(url.trim())
  if (!u) throw new Error('That isn’t a web address.')
  if (u.username || u.password)
    throw new Error('Leave the user name and password out of the address.')
  if (u.search || u.hash) throw new Error('Leave out anything after ? or #.')
  if (u.protocol === 'http:') {
    if (!isLoopbackOrigin(u.href))
      throw new Error('Only https:// addresses (or http://localhost for a server on this PC).')
  } else if (u.protocol !== 'https:') throw new Error('Only https:// addresses.')
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
}

/**
 * A custom endpoint's base (Phase 10a): checkUserBase, and never a built-in
 * provider's host, whatever the port (use that provider: its key and checks
 * are its own). In
 * fixtures mode and tests (`fake`): the local fake servers only. `saved`: an
 * endpoint you already have is checked exactly as before 1.13.0 (one on the
 * Claude API's host, or on a built-in host with a port or a dot at its end,
 * keeps working, with its keys); a new one there is refused.
 */
export function checkEndpointBase(url: string, fake = false, saved = false): string {
  const clean = checkUserBase(url)
  const origin = new URL(clean).origin
  if (
    saved
      ? REAL_ORIGINS.includes(origin) && origin !== ANTHROPIC_ORIGIN
      : REAL_ORIGINS.some((o) => hostOf(o) === hostOf(clean))
  )
    throw new Error('That’s a built-in provider: use it in its own part of Settings.')
  if (fake && !isLoopbackOrigin(clean))
    throw new Error('Fixtures mode and tests only talk to the local fake servers.')
  return clean
}

/**
 * One-time permissions to download a provider's result from the exact URL it
 * returned for your job (images and videos are often served from storage or a
 * CDN). Only HTTPS URLs (loopback ones too in fixtures mode and tests, for the
 * fake servers); each grant expires.
 */
export class DownloadGrants {
  private readonly grants = new Map<string, number>()
  /** Grants that last only while their source exists (a custom endpoint's image link). */
  private readonly alive = new Map<string, () => boolean>()

  constructor(
    private readonly allowLoopback = false,
    private readonly now: () => number = Date.now
  ) {}

  /**
   * Allow downloading `url` for `ttlMs` (default 1 hour). Throws for a URL
   * that can't be allowed. `origin`: the URL must be on exactly this origin
   * (a custom endpoint's image link, Phase 10a: only from the endpoint's own
   * host); an endpoint on this PC (`http://localhost`) may then be http.
   */
  grant(url: string, ttlMs = 60 * 60_000, origin?: string, alive?: () => boolean): string {
    const u = parse(url)
    if (!u || u.username || u.password) throw new NetworkBlockedError(url)
    if (origin !== undefined && u.origin !== origin) throw new NetworkBlockedError(url)
    const loopback = isLoopbackOrigin(u.href)
    const ownLoopback = origin !== undefined && loopback
    if (loopback ? !(this.allowLoopback || ownLoopback) : u.protocol !== 'https:')
      throw new NetworkBlockedError(url)
    this.grants.set(u.href, this.now() + ttlMs)
    if (alive) this.alive.set(u.href, alive)
    else this.alive.delete(u.href)
    return u.href
  }

  has(url: string): boolean {
    const u = parse(url)
    if (!u) return false
    const until = this.grants.get(u.href)
    if (until === undefined) return false
    // Checked at the time of each request: an endpoint removed since is never reached.
    if (until < this.now() || this.alive.get(u.href)?.() === false) {
      this.revoke(u.href)
      return false
    }
    return true
  }

  revoke(url: string): void {
    const u = parse(url)
    if (!u) return
    this.grants.delete(u.href)
    this.alive.delete(u.href)
  }
}

/**
 * The browsers' push services (Web Push for the phone companion, Phase 6):
 * Chrome and Android, Safari and iOS, Firefox. Approved 2026-11-21; nothing
 * else (no Windows notification service).
 */
export const PUSH_EXACT_HOSTS: readonly string[] = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com'
]
export const PUSH_SUFFIX_HOSTS: readonly string[] = ['.push.apple.com']

/**
 * A push endpoint on one of those hosts: HTTPS on the default port, no user
 * name or password, at most 2,048 characters. Anything else (a host on the
 * tailnet, an IP address, a port) is refused, so a phone can't make the PC
 * call it.
 */
export function isAllowedPushEndpoint(url: unknown): boolean {
  if (typeof url !== 'string' || url.length > 2048) return false
  const u = parse(url)
  if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return false
  const host = u.hostname.toLowerCase()
  if (PUSH_EXACT_HOSTS.includes(host)) return true
  return PUSH_SUFFIX_HOSTS.some((s) => host.endsWith(s) && /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host))
}

/**
 * The one download allowed at a time (the ffmpeg install you agreed to):
 * its exact URL, and HTTPS addresses on its redirect hosts (default port, no
 * user name). Nothing while no install runs.
 */
export class ToolDownloads {
  private current: { url: string; hosts: readonly string[]; id: number } | null = null
  private next = 1

  /** Allow it until the returned undo is called (calling it twice is fine). */
  allow(d: { url: string; redirectHosts: readonly string[] }): () => void {
    const id = this.next++
    this.current = { url: new URL(d.url).href, hosts: d.redirectHosts, id }
    return () => {
      if (this.current?.id === id) this.current = null
    }
  }

  has(url: string, method: string): boolean {
    const c = this.current
    if (!c || method.toUpperCase() !== 'GET') return false
    const u = parse(url)
    if (!u || u.username || u.password) return false
    if (u.href === c.url) return true
    return u.protocol === 'https:' && !u.port && c.hosts.includes(u.hostname.toLowerCase())
  }
}

/** What the main process may connect to right now. */
export interface NetPolicy {
  /** API bases (each with its path): a URL must be under one of them. */
  bases: string[]
  /** The Claude API's base: only ANTHROPIC_ROUTES on it (never put it in `bases`). */
  anthropic?: string
  /**
   * The custom endpoints you added (Phase 10a), read on each request: a
   * removed endpoint is blocked at once.
   */
  userBases?: () => readonly string[]
  /** Exact result-download URLs a provider returned. */
  grants?: DownloadGrants
  /**
   * Web Push: the endpoints paired phones gave (POST only, and only on the
   * push services' hosts above). Read on each request.
   */
  pushEndpoints?: () => ReadonlySet<string>
  /** The ffmpeg download, only while an install you agreed to runs. */
  tools?: ToolDownloads
}

/** May the main process open `url` under this policy? */
export function policyAllows(
  url: string,
  policy: NetPolicy | string | null,
  method = 'GET'
): boolean {
  if (!policy) return false
  if (typeof policy === 'string') return outboundAllowed(url, policy)
  if (policy.bases.some((b) => outboundAllowed(url, b))) return true
  if (policy.anthropic && anthropicAllowed(url, policy.anthropic, method)) return true
  if (policy.userBases?.().some((b) => outboundAllowed(url, b))) return true
  if (policy.grants?.has(url)) return true
  if (policy.tools?.has(url, method)) return true
  return (
    method.toUpperCase() === 'POST' &&
    isAllowedPushEndpoint(url) &&
    !!policy.pushEndpoints?.().has(url)
  )
}

/**
 * A fetch that refuses every URL the policy doesn't allow. `getPolicy` is
 * read on each call (fixtures mode sets it once the fake servers have started).
 * Redirects are never followed inside it (only the first URL is checked):
 * the caller gets the redirect back (`manual`) or an error (`error`), and
 * checks any next address itself.
 */
export function guardFetch(inner: FetchFn, getPolicy: () => NetPolicy | string | null): FetchFn {
  return (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    const method =
      init?.method ??
      (typeof input === 'string' || input instanceof URL ? 'GET' : (input as Request).method)
    if (!policyAllows(url, getPolicy(), method)) return Promise.reject(new NetworkBlockedError(url))
    return inner(input, { ...init, redirect: init?.redirect === 'error' ? 'error' : 'manual' })
  }
}

let installed = false

/** Replace the main process's global fetch with the guarded one (once, at startup). */
export function installFetchGuard(getPolicy: () => NetPolicy | string | null): void {
  if (installed) return
  installed = true
  globalThis.fetch = guardFetch(globalThis.fetch.bind(globalThis), getPolicy)
}

/** A file: URL (no host) for a file inside `dir`, after resolving `..` (case-insensitive, Windows). */
function insideFolder(url: string, dir: string): boolean {
  let path: string
  try {
    const u = new URL(url)
    if (u.host) return false
    path = fileURLToPath(u)
  } catch {
    return false
  }
  const norm = (p: string): string => resolve(p).toLowerCase()
  const root = norm(dir)
  const file = norm(path)
  return file.startsWith(root.endsWith(sep) ? root : root + sep)
}

/** The app's own protocol for images (studio-asset://<id>), served only for known assets. */
export const ASSET_SCHEME = 'studio-asset'

/** A batch job's masters (Phase 15): studio-batch://<job id>/<recipe id>, only ones the job recorded. */
export const BATCH_SCHEME = 'studio-batch'

/**
 * The window's own requests: only the app's files (inside `rendererDir`, the
 * built renderer folder: never another file on this PC), data/blob URLs,
 * devtools and the dev server.
 */
export function rendererRequestAllowed(
  url: string,
  devUrl: string | undefined,
  rendererDir: string
): boolean {
  return (
    (url.startsWith('file:') && insideFolder(url, rendererDir)) ||
    url.startsWith(`${ASSET_SCHEME}:`) ||
    url.startsWith(`${BATCH_SCHEME}:`) ||
    url.startsWith('devtools:') ||
    url.startsWith('data:') ||
    url.startsWith('blob:') ||
    isDevServerUrl(url, devUrl)
  )
}

/**
 * Links the app opens in your browser: OpenAI's own pages, and the terms and
 * privacy pages of the providers you have (`extraHosts`, from their info).
 */
export function externalAllowed(url: string, extraHosts: readonly string[] = []): boolean {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || u.username || u.password) return false
    const host = u.hostname.toLowerCase()
    return (
      /(^|\.)openai\.com$/.test(host) ||
      extraHosts.some((h) => host === h.toLowerCase() || host.endsWith(`.${h.toLowerCase()}`))
    )
  } catch {
    return false
  }
}
