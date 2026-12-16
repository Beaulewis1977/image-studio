// Copy image, Open with Windows and Show in folder, for the image card and
// the gallery (1.10.0: what a large image may and may not do). The file
// itself is never changed.

import { realpath } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import type { Asset } from '@shared/entities'
import { copyRefusal, inLibrary } from '@shared/edits'
import { isInside } from '../core/safe-paths'
import { TRASH_DIR } from '../services/trash'

export interface PictureDecoder {
  /** The image decoded (Electron's nativeImage: on the main thread). */
  decode(path: string): { isEmpty(): boolean; toPNG(): Buffer }
  /** Put a PNG on the clipboard. */
  write(png: Buffer): Promise<void>
}

/**
 * Copy image: the picture on the clipboard as a PNG. A large image (over
 * 40 MP) is refused before anything is decoded: on the main thread it would
 * hold the whole app for seconds.
 */
export async function copyAsPicture(a: Asset, d: PictureDecoder): Promise<void> {
  const refused = copyRefusal(a, false)
  if (refused) throw new Error(refused)
  const img = d.decode(a.path)
  if (img.isEmpty())
    throw new Error('This image can’t be copied (the clipboard doesn’t take its format).')
  await d.write(img.toPNG())
}

/**
 * The file types Open with Windows and Show in folder may point at, by the
 * format an image or video was saved as: its own extension only. An SVG
 * only to show in its folder (opened, a browser would run it).
 */
const TYPES: Record<string, readonly string[]> = {
  png: ['.png'],
  jpg: ['.jpg', '.jpeg'],
  jpeg: ['.jpg', '.jpeg'],
  webp: ['.webp'],
  gif: ['.gif'],
  avif: ['.avif'],
  mp4: ['.mp4'],
  webm: ['.webm']
}

export interface LibraryRoots {
  /** The app's data folder (uploads, layers, files waiting for the library): never. */
  dataDir: string
  /** The library folder now. */
  library: string
}

const NOT_HERE = 'Only an image or video saved in your library folder opens from here.'

/**
 * The file Open with Windows (`open`) or Show in folder (`show`) may point at
 * (round 1 of the 1.10.0 review; Show in folder had no check before): an
 * image's or a video's own file, by its id only. Its real path (links and
 * junctions followed) must be inside its library folder (the one now, or the
 * one it was saved to), not in that folder's .trash and never in the app's
 * data folder (uploads, layers and files waiting for the library get no
 * button), with its format's own extension. Returns that real path.
 */
export async function libraryFile(
  a: Asset,
  roots: LibraryRoots,
  action: 'open' | 'show'
): Promise<string> {
  const format = a.format.toLowerCase()
  const types = format === 'svg' ? (action === 'show' ? ['.svg'] : []) : (TYPES[format] ?? [])
  if (!inLibrary(a) || !types.includes(extname(a.path).toLowerCase())) throw new Error(NOT_HERE)
  const root = [roots.library, a.libraryRoot].find((r) => !!r && isInside(a.path, r))
  if (!root) throw new Error(NOT_HERE)
  let real: string
  let lib: string
  try {
    real = await realpath(a.path)
    lib = await realpath(root)
  } catch {
    throw new Error('The file isn’t where it was saved: use Locate… in the gallery.')
  }
  const data = await realpath(roots.dataDir).catch(() => resolve(roots.dataDir))
  if (
    !isInside(real, lib) ||
    isInside(real, join(lib, TRASH_DIR)) ||
    isInside(real, data) ||
    !types.includes(extname(real).toLowerCase())
  )
    throw new Error(NOT_HERE)
  return real
}
