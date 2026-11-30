// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Write guard. The app only ever writes, moves or deletes inside its own
// folders: the data folder (%APPDATA%\ImageStudio) and the image library
// (Pictures\Image Studio by default). Everything that touches the disk checks
// here first, links followed, so a junction inside a folder can't lead
// outside it.

import { lstat, realpath } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'

export function isInside(child: string, parent: string): boolean {
  const c = resolve(child).toLowerCase()
  const p = resolve(parent).toLowerCase()
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep)
}

export class UnsafeWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeWriteError'
  }
}

/** Throws unless `target` is strictly inside one of `roots` (never a root itself). */
export function assertInside(target: string, roots: readonly string[]): void {
  const ok = roots.some(
    (r) => isInside(target, r) && resolve(target).toLowerCase() !== resolve(r).toLowerCase()
  )
  if (!ok)
    throw new UnsafeWriteError(`Refusing to touch a file outside the app’s folders: ${target}`)
}

/** The real path (links followed) of `p`'s nearest folder that exists. */
async function realExisting(p: string): Promise<string> {
  for (let dir = resolve(p); ; dir = dirname(dir)) {
    try {
      return await realpath(dir)
    } catch (err) {
      if (dirname(dir) === dir) throw err
    }
  }
}

/** A root's real path, or (`exact` false) its nearest folder that exists. */
async function realRoot(r: string): Promise<{ real: string; exact: boolean }> {
  const exact = await realpath(r).catch(() => null)
  if (exact) return { real: exact, exact: true }
  return { real: await realExisting(r).catch(() => resolve(r)), exact: false }
}

/**
 * `assertInside`, then the same check on the real folders, with links
 * followed, and the target itself must not be a link. Call it before creating
 * the target's folder, so no folder is created beyond a link either.
 */
export async function assertRealInside(target: string, roots: readonly string[]): Promise<void> {
  assertInside(target, roots)
  // The roots first, then the target's folder: a root that's being made by
  // another write at this moment is never seen as there for the root and
  // not there for the target (the target's walk would end above it, and the
  // write be refused).
  const realRoots = await Promise.all(roots.map((r) => realRoot(r)))
  let [dir, st] = await Promise.all([
    realExisting(dirname(target)),
    lstat(target).catch(() => undefined)
  ])
  // A root that wasn't there stands for the folder above it, which is wider.
  // If it has been made since, the target's folder must be inside the root
  // itself (a link made in it meanwhile can't lead elsewhere under that
  // folder), and is looked up again (its first walk may have ended above the
  // root). Still not there: the target's folder, inside it, can't be there
  // either, so its walk ended above it.
  let appeared = false
  for (const [i, r] of realRoots.entries()) {
    if (r.exact) continue
    const now = await realpath(roots[i]).catch(() => null)
    if (now) {
      realRoots[i] = { real: now, exact: true }
      appeared = true
    }
  }
  if (appeared)
    [dir, st] = await Promise.all([
      realExisting(dirname(target)),
      lstat(target).catch(() => undefined)
    ])
  if (!realRoots.some((r) => isInside(dir, r.real)) || st?.isSymbolicLink()) {
    throw new UnsafeWriteError(`Refusing to touch a file outside the app’s folders: ${target}`)
  }
}
