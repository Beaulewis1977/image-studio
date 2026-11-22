// Export (Phase 4): copies of images into a folder you choose, never moving
// or changing the originals and never writing over a file (a taken name gets
// a suffix). Location data is removed by default (Settings → Edits &
// references → Remove location, the same setting as attaching). Metadata
// goes in a sidecar .json, or inside the PNG (other formats get a sidecar),
// with only the fields you chose. The preview is built by the same code as
// the files, so what it shows is exactly what's written.

import { open, readFile, readdir, mkdir } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { Asset } from '@shared/entities'
import type { ExportItemPreview, ExportOptions, ExportPreview, ExportResult } from '@shared/gallery'
export type { ExportOptions, ExportResult }
import { uniqueName, safeSegment } from '@shared/naming'
import { writeFully } from '../core/file-moves'
import { guardWrite } from '../core/write-guard'
import { log } from '../core/logger'
import { inspectImage } from '../edits/inspect'
import { removeLocation } from '../edits/location'
import { isPng } from '../edits/png'
import { isSvgMime, safeSvgBytes } from '../media/svg-safe'
import type { Database } from '../services/db'
import { buildMeta, pngTextValue, sidecarText, withPngText, type MetaContext } from './metadata'

export interface ExportDeps {
  db: Database
  /** An image's file, checked to be inside the app's folders. */
  fileOf: (id: string) => Promise<{ path: string; mime: string } | null>
}

/** At most this many items get a full preview (bytes read); the rest are summed up. */
export const PREVIEW_ITEMS = 20

function contextOf(db: Database, a: Asset): MetaContext {
  const s = a.sessionId ? db.sessions.get(a.sessionId) : undefined
  const p = s?.projectId ? db.projects.get(s.projectId) : undefined
  const names = new Map(db.collections.list().map((c) => [c.id, c.name]))
  return {
    chat: s?.title ?? null,
    project: p?.name ?? null,
    collections: (a.collectionIds ?? []).map((c) => names.get(c)).filter((n): n is string => !!n)
  }
}

/** The export file's name (without folder): the image's file name, or its name. */
function exportName(a: Asset, path: string): { base: string; ext: string } {
  const ext = extname(path) || `.${a.format}`
  const fromFile = basename(path, extname(path))
  // Uploads and waiting images are stored under an id: use the name you know instead.
  const known = a.source === 'upload' || a.pending ? (a.originalName ?? a.name) : fromFile
  return { base: safeSegment(basename(known, extname(known)), 'image', 100), ext }
}

/** What one image's export would be (its bytes are read; nothing is written). */
async function plan(
  d: ExportDeps,
  a: Asset,
  o: ExportOptions
): Promise<{ preview: ExportItemPreview; bytes: Uint8Array; sidecar: string | null } | null> {
  const f = await d.fileOf(a.id)
  if (!f) return null
  let bytes: Uint8Array = new Uint8Array(await readFile(f.path))
  // An SVG goes out cleaned (the app's are already; this covers any other).
  if (isSvgMime(f.mime) || /\.svg$/i.test(f.path)) {
    const safe = safeSvgBytes(bytes)
    if (!safe) return null
    bytes = safe.bytes
  }
  let locationRemoved: string[] = []
  if (o.removeLocation) {
    const r = removeLocation(bytes)
    if (r.removed.length) {
      bytes = new Uint8Array(r.bytes)
      locationRemoved = r.removed
    }
  }
  const meta = buildMeta(a, o.fields, contextOf(d.db, a))
  const png = isPng(bytes)
  const as: ExportItemPreview['metadataAs'] =
    o.metadata === 'none' ? 'none' : o.metadata === 'png-text' && png ? 'png-text' : 'sidecar'
  let sidecar: string | null = null
  if (as === 'png-text') bytes = new Uint8Array(withPngText(bytes, meta))
  if (as === 'sidecar') sidecar = sidecarText(meta)
  const carried = ((): string[] => {
    try {
      return inspectImage(bytes)
        .metadata.filter((m) => !(as === 'png-text' && m.kind === 'PNG text'))
        .map((m) => `${m.kind}: ${m.label}`)
    } catch {
      return []
    }
  })()
  const { base, ext } = exportName(a, f.path)
  return {
    bytes,
    sidecar,
    preview: {
      id: a.id,
      name: a.name,
      fileName: `${base}${ext}`,
      metadataAs: as,
      metadata: as === 'none' ? null : as === 'sidecar' ? sidecar : pngTextValue(meta),
      carried,
      locationRemoved,
      bytes: bytes.byteLength
    }
  }
}

/** The Export dialog's preview: the first images in full, and how many there are. */
export async function previewExport(
  d: ExportDeps,
  ids: readonly string[],
  o: ExportOptions
): Promise<ExportPreview> {
  const list = ids.map((id) => d.db.assets.get(id)).filter((a): a is Asset => !!a)
  const items: ExportItemPreview[] = []
  let missing = 0
  for (const a of list.slice(0, PREVIEW_ITEMS)) {
    const p = await plan(d, a, o).catch(() => null)
    if (p) items.push(p.preview)
    else missing++
  }
  return { count: list.length, items, missing, more: Math.max(0, list.length - PREVIEW_ITEMS) }
}

/** Write a new file, never over one (exclusive create; every byte; synced). */
function writeNew(path: string, data: Uint8Array): Promise<void> {
  // Never cut short by a forced quit: written whole, or not started.
  return guardWrite(async () => {
    const fh = await open(path, 'wx')
    try {
      const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      await writeFully(fh, buf, buf.length, 0)
      await fh.sync()
    } finally {
      await fh.close()
    }
  })
}

/** Copy the images into `folder` (made if needed). Originals are only read. */
export async function runExport(
  d: ExportDeps,
  ids: readonly string[],
  o: ExportOptions,
  folder: string
): Promise<ExportResult> {
  await mkdir(folder, { recursive: true })
  const skipped: string[] = []
  let written = 0
  for (const id of ids) {
    const a = d.db.assets.get(id)
    if (!a) continue
    const p = await plan(d, a, o).catch(() => null)
    if (!p) {
      skipped.push(a.name)
      continue
    }
    const ext = extname(p.preview.fileName)
    const base = basename(p.preview.fileName, ext)
    for (let attempt = 0; ; attempt++) {
      const names = new Set((await readdir(folder)).map((n) => n.toLowerCase()))
      // The image's name and its sidecar's must both be free.
      const name = uniqueName(base, ext, (n) => {
        const l = n.toLowerCase()
        return (
          names.has(l) || (!!p.sidecar && names.has(`${l.slice(0, l.length - ext.length)}.json`))
        )
      })
      const target = join(folder, name)
      try {
        await writeNew(target, p.bytes)
      } catch (err) {
        // Someone made that name in between: the next one (never over a file).
        if ((err as NodeJS.ErrnoException).code === 'EEXIST' && attempt < 20) continue
        throw err
      }
      written++
      if (p.sidecar) {
        const stem = target.slice(0, target.length - ext.length)
        const sidecarNames = new Set((await readdir(folder)).map((n) => n.toLowerCase()))
        // Its own name, or (if another program took it just now) the next free one.
        const sc = uniqueName(basename(stem), '.json', (n) => sidecarNames.has(n.toLowerCase()))
        await writeNew(join(folder, sc), Buffer.from(p.sidecar, 'utf8'))
      }
      break
    }
  }
  log.info(`Exported ${written} image(s)${skipped.length ? `, ${skipped.length} skipped` : ''}`)
  return { written, skipped, folder }
}
