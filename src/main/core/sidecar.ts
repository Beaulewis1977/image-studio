// The app's sidecar .json next to an image (Settings → Library & files →
// Metadata): where it is, and whether a .json there is really the app's
// (never someone else's file). Used by rename, import and the Trash, so a
// sidecar moves, comes back and is deleted together with its image.

import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'

/** The sidecar's path for an image's path (same folder and name, `.json`). */
export const sidecarOf = (p: string): string => p.slice(0, p.length - extname(p).length) + '.json'

/** A sidecar the app wrote (its JSON says `"app": "Image Studio"`). */
export async function isOurSidecar(path: string): Promise<boolean> {
  try {
    const st = await stat(path)
    if (!st.isFile() || st.size > 1_000_000) return false
    const j = JSON.parse(await readFile(path, 'utf8')) as { app?: unknown }
    return j?.app === 'Image Studio'
  } catch {
    return false
  }
}
