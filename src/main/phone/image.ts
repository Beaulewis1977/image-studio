// What the phone companion shows of an image, by id (GET /api/image/…):
//
// - thumb-256, thumb-512: its cached thumbnail; an SVG has none unless it
//   moves, so it goes as `full` does;
// - full: the file; an SVG only as it may be drawn live (SvgShow.forShow);
// - pixels: what the phone decodes itself (a copy to attach, the mask editor,
//   Copy image): the file, or for an SVG the PNG the PC checked and drew
//   (SvgShow.pixels), as the PC's own window gets it (1.14.0);
// - download (Save to phone): the file, an SVG cleaned like a PC export.

import { readFile } from 'node:fs/promises'
import { forDownload, isSvg } from '../media/svg-safe'
import type { SvgShow } from '../media/svg-show'
import type { ImageKind } from './server'

export interface PhoneImageDeps {
  /** The image's file, checked to be inside the app's folders (ImageStore.fileOf). */
  fileOf(id: string): Promise<{ path: string; mime: string } | null>
  /** Its cached thumbnail's path, or null. */
  thumb(id: string, size: 256 | 512): Promise<string | null>
  show: Pick<SvgShow, 'forShow' | 'pixels'>
  nameOf(id: string): string | undefined
}

/** Throws for an SVG whose pixels can't be made (`pixels` only). */
export function phoneImage(d: PhoneImageDeps) {
  return async (
    id: string,
    kind: ImageKind
  ): Promise<{ body: Buffer; type: string; name?: string } | undefined> => {
    const thumb = kind === 'thumb-256' || kind === 'thumb-512'
    if (thumb) {
      const p = await d.thumb(id, kind === 'thumb-512' ? 512 : 256).catch(() => null)
      if (p) return { body: await readFile(p), type: 'image/webp' }
    }
    // Only images the app knows, from inside its own folders (as studio-asset://).
    const f = await d.fileOf(id)
    if (!f) return undefined
    if (thumb && !isSvg(f)) return undefined
    const raw = await readFile(f.path).catch(() => null)
    if (raw && isSvg(f) && kind === 'pixels')
      return { body: Buffer.from(await d.show.pixels(id, raw)), type: 'image/png' }
    if (raw && isSvg(f) && kind !== 'download') {
      const svg = await d.show.forShow(id, raw, thumb ? 512 : undefined).catch(() => undefined)
      return svg ? { body: Buffer.from(svg), type: 'image/svg+xml' } : undefined
    }
    // An SVG goes cleaned (older ones weren't when saved): like a PC export.
    const body = raw ? forDownload(raw, f.mime) : null
    return body ? { body: Buffer.from(body), type: f.mime, name: d.nameOf(id) } : undefined
  }
}
