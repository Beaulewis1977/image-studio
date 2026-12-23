// studio-asset://<asset id>: how the window shows images. Only images the app
// knows (by id) are served, from inside the app's own folders (links
// followed and checked); never an arbitrary path. The window's CSP allows
// this scheme for images only.
//
// studio-asset://<asset id>/thumb-256 (or thumb-512): the image's cached
// thumbnail (Phase 4), made first if needed; 404 when it can't be made.
//
// An SVG is served as its cleaned text, and only when it may be drawn live
// (1.14.0, media/svg-show.ts); one that's too complex is served as the app's
// own "Too complex to preview" picture, never as itself.

import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import { ASSET_SCHEME, BATCH_SCHEME } from '../core/net-guard'
import { videoSpan } from '../core/byte-range'

/** Before the app is ready: the scheme is standard and secure (so <img> can load it). */
export function registerAssetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    // stream: videos (MP4 / WebM conversions) play from it (Chromium needs it, and byte ranges).
    {
      scheme: ASSET_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
    },
    // The Batch page's thumbnails (Phase 15): images only.
    { scheme: BATCH_SCHEME, privileges: { standard: true, secure: true } }
  ])
}

/**
 * studio-batch://<job id>/<recipe id> (Phase 15): a master a batch job
 * recorded, read only through the job's folder rule and only with the bytes
 * recorded for it (`masterOf` does both), never any other file.
 */
export function handleBatchProtocol(
  masterOf: (jobId: string, recipeId: string) => Promise<Buffer | null>
): void {
  protocol.handle(BATCH_SCHEME, async (req) => {
    const m =
      /^studio-batch:\/\/([A-Za-z0-9-]{1,80})\/([A-Za-z0-9._-]{1,64})\/?(?:\?[\w=.-]*)?$/i.exec(
        req.url
      )
    if (!m) return new Response('Not found', { status: 404 })
    const bytes = await masterOf(m[1], decodeURIComponent(m[2])).catch(() => null)
    if (!bytes) return new Response('Not found', { status: 404 })
    const type = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0x52 ? 'image/webp' : 'image/jpeg'
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': type,
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        // Never kept by the window's cache (1.8.1): every request comes here,
        // so a job moved to the Trash (or removed) shows no thumbnail at once.
        'Cache-Control': 'no-store'
      }
    })
  })
}

/** An SVG file (its type, or its name when an older record has no type). */
export function isSvg(f: { path: string; mime: string }): boolean {
  return f.mime === 'image/svg+xml' || /\.svg$/i.test(f.path)
}

export function handleAssetProtocol(
  fileOf: (id: string) => Promise<{ path: string; mime: string } | null>,
  /** What to draw for an SVG (SvgShow.forShow). Throws: not known yet. */
  svgOf: (id: string, bytes: Uint8Array, px?: number) => Promise<string>,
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
      if (path)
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
      // An SVG has no thumbnail (it's drawn at any size, and small): its own
      // file, served as below (1.10.0: cards, trays and Versions always ask
      // for a thumbnail, never the full file of an image that may be 8K).
      const svg = await fileOf(id).catch(() => null)
      if (!svg || !isSvg(svg)) return new Response('Not found', { status: 404 })
    }
    const f = await fileOf(id).catch(() => null)
    if (!f) return new Response('Not found', { status: 404 })
    try {
      // Videos: one byte range when asked (the player seeks with them), only
      // that span read from the file, as it's sent.
      if (/^(video|audio)\//.test(f.mime)) {
        const size = (await stat(f.path)).size
        const span = videoSpan(req.headers.get('range') ?? '', size)
        if (span === 'bad')
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${size}` }
          })
        const body =
          size === 0
            ? null
            : (Readable.toWeb(
                createReadStream(f.path, { start: span.start, end: span.end })
              ) as ReadableStream<Uint8Array>)
        return new Response(body, {
          status: span.status,
          headers: {
            'Content-Type': f.mime,
            ...span.headers,
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, max-age=3600'
          }
        })
      }
      const bytes = await readFile(f.path)
      const svg = isSvg(f) ? await svgOf(id, bytes, m?.[2] ? 512 : undefined) : undefined
      return new Response(svg ?? bytes, {
        status: 200,
        headers: {
          'Content-Type': svg === undefined ? f.mime : 'image/svg+xml',
          // SVGs are shown as images only (no scripts run in <img>); opened on
          // their own, the sandbox keeps any script from running.
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'",
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': svg === undefined ? 'private, max-age=3600' : 'no-cache'
        }
      })
    } catch {
      return new Response('Not available', { status: 404 })
    }
  })
}
