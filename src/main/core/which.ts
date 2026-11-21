// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Finding the programs the app starts (Tailscale's CLI), always by absolute
// path. Windows looks in the current folder before PATH, so the app never
// does: only the absolute folders on PATH are searched.

import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { win32 } from 'node:path'

export type Exists = (p: string) => Promise<boolean>

/** `access`, not `stat`: stat fails on app execution aliases. */
export async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p, constants.F_OK)
    return true
  } catch {
    return false
  }
}

/** `C:\…` or `\\server\share\…`; never relative, drive-relative or rooted on the current drive. */
export function isAbsoluteWindowsPath(p: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(p)
}

/** The absolute folders on a PATH value, in order. Relative entries are dropped. */
export function pathDirs(pathVar: string | undefined): string[] {
  return (pathVar ?? '')
    .split(';')
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(isAbsoluteWindowsPath)
}

/** The first `<dir>\<name><ext>` that exists, in PATH order (absolute folders only). */
export async function findOnPath(
  name: string,
  exts: string[],
  env: NodeJS.ProcessEnv = process.env,
  exists: Exists = fileExists
): Promise<string | undefined> {
  const candidates = pathDirs(env.PATH ?? env.Path).flatMap((dir) =>
    exts.map((ext) => win32.join(dir, name + ext))
  )
  const checks = candidates.map((p) => exists(p).catch(() => false))
  for (let i = 0; i < checks.length; i++) if (await checks[i]) return candidates[i]
  return undefined
}
