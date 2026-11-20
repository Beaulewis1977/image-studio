// The app's sidecar .json next to an image (Settings → Library & files →
// Metadata): where it is, and whether a .json there is really the app's
// (never someone else's file). Used by rename, import and the Trash, so a
// sidecar moves, comes back and is deleted together with its image.
//
// fox.png and fox.jpg can sit side by side, and both would have fox.json: a
// sidecar belongs to an image only when no other image there has its name
// (and what it says matches the image's record), so one image never takes
// another's sidecar along.

import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname } from 'node:path'
import type { Asset } from '@shared/entities'

/** Image types Locate… and Import take (and that can own a sidecar). */
export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif']

/** The sidecar's path for an image's path (same folder and name, `.json`). */
export const sidecarOf = (p: string): string => p.slice(0, p.length - extname(p).length) + '.json'

async function readOurs(path: string): Promise<Record<string, unknown> | null> {
  try {
    const st = await stat(path)
    if (!st.isFile() || st.size > 1_000_000) return null
    const j = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown> | null
    return j && typeof j === 'object' && j.app === 'Image Studio' ? j : null
  } catch {
    return null
  }
}

/** A sidecar the app wrote (its JSON says `"app": "Image Studio"`). */
export async function isOurSidecar(path: string): Promise<boolean> {
  return (await readOurs(path)) !== null
}

/**
 * The app's sidecar of the image at `imagePath`, or null: the .json must be
 * the app's, no other image in that folder may have the same name (fox.png
 * and fox.jpg would share fox.json), and, given the image's record, its date
 * and prompt (when it has them) must be that record's.
 */
export async function ownSidecar(
  imagePath: string,
  a?: Pick<Asset, 'createdAt' | 'prompt'>
): Promise<string | null> {
  const sc = sidecarOf(imagePath)
  const j = await readOurs(sc)
  if (!j) return null
  const ext = extname(imagePath)
  const stem = basename(imagePath, ext).toLowerCase()
  const names = await readdir(dirname(imagePath)).catch(() => null)
  if (!names) return null
  const self = basename(imagePath).toLowerCase()
  for (const n of names) {
    const l = n.toLowerCase()
    const e = extname(l)
    if (l !== self && l.slice(0, l.length - e.length) === stem && IMAGE_EXTS.includes(e.slice(1)))
      return null
  }
  if (a) {
    if (typeof j.createdAt === 'string' && j.createdAt !== new Date(a.createdAt).toISOString())
      return null
    if (typeof j.prompt === 'string' && j.prompt !== (a.prompt ?? '')) return null
  }
  return sc
}
