// The network allow-list (CLAUDE.md hard rule 3): the app talks to
// https://api.openai.com and nothing else. In fixtures mode and tests it
// talks to the local fake OpenAI server instead, and never to the real API.
//
// Enforced in three places:
//  1. The OpenAI client builds URLs only from the API base + allowed paths
//     (src/main/openai/client.ts).
//  2. Every fetch in the main process goes through guardFetch: any other
//     origin is refused before a connection is made.
//  3. The window's own requests (renderer) are cancelled unless they're the
//     app's files or the dev server (rendererRequestAllowed).

import { isDevServerUrl } from './app-url'

export const OPENAI_ORIGIN = 'https://api.openai.com'
export const OPENAI_BASE = `${OPENAI_ORIGIN}/v1`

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
 * The API base for this run. Real runs: exactly https://api.openai.com/v1.
 * Fixtures and tests (`fake: true`): a loopback base only, never the real API.
 */
export function checkApiBase(base: string, fake: boolean): string {
  const u = parse(base)
  if (!u) throw new NetworkBlockedError(base)
  const clean = `${u.origin}${u.pathname.replace(/\/+$/, '')}`
  if (fake) {
    if (!isLoopbackOrigin(clean) || u.origin === OPENAI_ORIGIN)
      throw new Error('Fixtures mode and tests only talk to the local fake OpenAI server.')
    return clean
  }
  if (clean !== OPENAI_BASE) throw new NetworkBlockedError(base)
  return clean
}

/** May the main process open this URL? Only the API base's origin (exactly). */
export function outboundAllowed(url: string, apiBase: string): boolean {
  const u = parse(url)
  const b = parse(apiBase)
  if (!u || !b || u.username || u.password) return false
  return (
    u.origin === b.origin && (u.pathname === b.pathname || u.pathname.startsWith(`${b.pathname}/`))
  )
}

type FetchFn = typeof globalThis.fetch

/**
 * A fetch that refuses every URL outside the API base. `getBase` is read on
 * each call (fixtures mode sets it once the fake server has started).
 */
export function guardFetch(inner: FetchFn, getBase: () => string | null): FetchFn {
  return (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    const base = getBase()
    if (!base || !outboundAllowed(url, base)) return Promise.reject(new NetworkBlockedError(url))
    return inner(input, init)
  }
}

let installed = false

/** Replace the main process's global fetch with the guarded one (once, at startup). */
export function installFetchGuard(getBase: () => string | null): void {
  if (installed) return
  installed = true
  globalThis.fetch = guardFetch(globalThis.fetch.bind(globalThis), getBase)
}

/** The window's own requests: only the app's files, data/blob URLs, devtools and the dev server. */
export function rendererRequestAllowed(url: string, devUrl: string | undefined): boolean {
  return (
    url.startsWith('file:') ||
    url.startsWith('devtools:') ||
    url.startsWith('data:') ||
    url.startsWith('blob:') ||
    isDevServerUrl(url, devUrl)
  )
}

/** Links the app opens in your browser: OpenAI's own pages only. */
export function externalAllowed(url: string): boolean {
  try {
    const u = new URL(url)
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      /(^|\.)openai\.com$/i.test(u.hostname)
    )
  } catch {
    return false
  }
}
