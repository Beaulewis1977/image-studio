// studio-asset://<asset id>: how the window shows images. Only images the app
// knows (by id) are served, from inside the app's own folders (links
// followed and checked); never an arbitrary path. The window's CSP allows
// this scheme for images only.
//
// studio-asset://<asset id>/thumb-256 (or thumb-512): the image's cached
// thumbnail (Phase 4), made first if needed; 404 when it can't be made.

import { readFile } from 'node:fs/promises'
import { protocol } from 'electron'
import { ASSET_SCHEME } from '../core/net-guard'

/** Before the app is ready: the scheme is standard and secure (so <img> can load it). */
export function registerAssetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: ASSET_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ])
}

export function handleAssetProtocol(
  fileOf: (id: string) => Promise<{ path: string; mime: string } | null>,
  thumbOf?: (id: string, size: 256 | 512) => Promise<string | null>
): void {
  protocol.handle(ASSET_SCHEME, async (req) => {
    const m =
      /^studio-asset:\/\/([A-Za-z0-9-]{1,80})(?:\/(thumb-(?:256|512))?)?\/?(?:\?[\w=.-]*)?$/i.exec(
        req.url
      )
    const id = m?.[1]
    if (!id) return new Response('Not found', { status: 404 })
    if (m?.[2]) {
      const path = thumbOf
        ? await thumbOf(id, m[2] === 'thumb-512' ? 512 : 256).catch(() => null)
        : null
      if (!path) return new Response('Not found', { status: 404 })
      try {
        return new Response(await readFile(path), {
          status: 200,
          headers: {
            'Content-Type': 'image/webp',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-cache'
          }
        })
      } catch {
        return new Response('Not available', { status: 404 })
      }
    }
    const f = await fileOf(id).catch(() => null)
    if (!f) return new Response('Not found', { status: 404 })
    try {
      const bytes = await readFile(f.path)
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': f.mime,
          // SVGs are shown as images only (no scripts run in <img>); opened on
          // their own, the sandbox keeps any script from running.
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'",
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, max-age=3600'
        }
      })
    } catch {
      return new Response('Not available', { status: 404 })
    }
  })
}
