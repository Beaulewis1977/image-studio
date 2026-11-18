// studio-asset://<asset id>: how the window shows images. Only images the app
// knows (by id) are served, from inside the app's own folders (links
// followed and checked); never an arbitrary path. The window's CSP allows
// this scheme for images only.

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
  fileOf: (id: string) => Promise<{ path: string; mime: string } | null>
): void {
  protocol.handle(ASSET_SCHEME, async (req) => {
    const id = /^studio-asset:\/\/([A-Za-z0-9-]{1,80})\/?$/i.exec(req.url)?.[1]
    if (!id) return new Response('Not found', { status: 404 })
    const f = await fileOf(id).catch(() => null)
    if (!f) return new Response('Not found', { status: 404 })
    try {
      const bytes = await readFile(f.path)
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': f.mime,
          // SVGs are shown as images only (no scripts run in <img>); never framed.
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, max-age=3600'
        }
      })
    } catch {
      return new Response('Not available', { status: 404 })
    }
  })
}
