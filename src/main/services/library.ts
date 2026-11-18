// The image library folder (Pictures\Image Studio by default, or the one
// chosen in Settings), and how much space the app's folders take.

import { constants } from 'node:fs'
import { access, lstat, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { StorageUsage } from '@shared/types'
import { TRASH_DIR } from './trash'

export function defaultLibraryDir(picturesDir: string): string {
  return join(picturesDir, 'Image Studio')
}

/** The folder exists (made if missing) and can be written. */
export async function ensureLibrary(dir: string): Promise<boolean> {
  try {
    await mkdir(dir, { recursive: true })
    await access(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Total size of the files in a folder (links not followed), skipping `skip` names at the top. */
export async function folderBytes(dir: string, skip: readonly string[] = []): Promise<number> {
  let total = 0
  const walk = async (d: string, top: boolean): Promise<void> => {
    const entries = await readdir(d, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (top && skip.includes(e.name)) continue
      const p = join(d, e.name)
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) await walk(p, false)
      else if (e.isFile())
        total += await lstat(p).then(
          (s) => s.size,
          () => 0
        )
    }
  }
  await walk(dir, true)
  return total
}

export async function storageUsage(dataDir: string, libraryDir: string): Promise<StorageUsage> {
  const [dataBytes, libraryBytes, trashBytes, thumbsBytes] = await Promise.all([
    // Chromium's own cache isn't the app's data.
    folderBytes(dataDir, ['chromium', 'thumbs']),
    folderBytes(libraryDir, [TRASH_DIR]),
    folderBytes(join(libraryDir, TRASH_DIR)),
    folderBytes(join(dataDir, 'thumbs'))
  ])
  return { dataBytes, libraryBytes, trashBytes, thumbsBytes }
}
