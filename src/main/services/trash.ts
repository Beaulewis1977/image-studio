// The Trash (CLAUDE.md hard rule 1). Deleting a project, chat or image moves
// it here; nothing is deleted. Images' files move into a `.trash` folder in
// the library (a rename on the same drive), and come back on restore: to
// where they were, or next to it with a suffix if that name is taken now
// (never overwriting).
//
// Deleting for good is two steps: prepareDelete says what would go and gives
// a one-time token (the window shows that in its confirmation), and only
// deleteForever with that token, within 2 minutes, removes anything. It only
// removes files the Trash itself moved, inside a `.trash` folder.

import { randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, rename, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type {
  Asset,
  DeletePreview,
  EntityKind,
  Project,
  Session,
  TrashEntry,
  TrashItem,
  TrashedFile
} from '@shared/entities'
import { plural } from '@shared/format'
import { uniqueName } from '@shared/naming'
import { JsonStore } from '../core/json-store'
import { assertRealInside, isInside } from '../core/safe-paths'
import { log } from '../core/logger'
import type { Database } from './db'

export const TRASH_DIR = '.trash'
export const DELETE_TOKEN_MS = 2 * 60_000

interface TrashFile {
  version: 1
  items: (TrashItem & { trashRoot?: string })[]
}

interface PendingDelete {
  ids: string[]
  expiresAt: number
}

export interface TrashOptions {
  path: string
  /** Folders the app writes to (data folder, library). */
  roots: () => readonly string[]
  db: Database
  libraryDir: () => string
  now?: () => number
}

async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false
  )
}

/** Move a file; across drives, copy then remove the original (both inside the app's folders). */
async function moveFile(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true })
  try {
    await rename(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    await copyFile(from, to)
    await unlink(from)
  }
}

/** Remove a folder only if it's empty (never anything in it). */
async function removeIfEmpty(dir: string): Promise<void> {
  const entries = await readdir(dir).catch(() => null)
  if (entries && entries.length === 0) await rmdir(dir).catch(() => undefined)
}

export class TrashService {
  private readonly store: JsonStore<TrashFile>
  private pending = new Map<string, PendingDelete>()
  private readonly now: () => number

  constructor(private readonly o: TrashOptions) {
    this.now = o.now ?? Date.now
    this.store = new JsonStore<TrashFile>(o.path, o.roots(), () => ({ version: 1, items: [] }), {
      debounceMs: 0,
      parse: (raw) => {
        const items = (raw as Partial<TrashFile> | null)?.items
        return {
          version: 1,
          items: Array.isArray(items)
            ? items.filter(
                (i) =>
                  i &&
                  typeof i.id === 'string' &&
                  Array.isArray(i.entries) &&
                  Array.isArray(i.files)
              )
            : []
        }
      }
    })
  }

  async load(): Promise<void> {
    await this.store.load()
  }

  /** Newest first. */
  list(): TrashItem[] {
    return [...this.store.value.items].sort((a, b) => b.trashedAt - a.trashedAt)
  }

  /** Move a project (with its chats), a chat or an image to the Trash. */
  async trash(kind: EntityKind, id: string): Promise<TrashItem> {
    const { db } = this.o
    const entries: TrashEntry[] = []
    const files: TrashedFile[] = []
    const itemId = randomUUID()
    const trashRoot = join(this.o.libraryDir(), TRASH_DIR)
    let label: string

    if (kind === 'project') {
      const p = db.projects.get(id)
      if (!p) throw new Error('That project no longer exists.')
      const sessions = db.sessions.list().filter((s) => s.projectId === id)
      entries.push(
        { kind, record: p },
        ...sessions.map((s) => ({ kind: 'session' as const, record: s }))
      )
      label = sessions.length
        ? `Project “${p.name}” and ${plural(sessions.length, 'chat')}`
        : `Project “${p.name}”`
    } else if (kind === 'session') {
      const s = db.sessions.get(id)
      if (!s) throw new Error('That chat no longer exists.')
      entries.push({ kind, record: s })
      label = `Chat “${s.title}”`
    } else {
      const a = db.assets.get(id)
      if (!a) throw new Error('That image no longer exists.')
      entries.push({ kind, record: a })
      label = `Image “${a.name}”`
      if (a.path && (await exists(a.path))) {
        const to = join(trashRoot, itemId, basename(a.path))
        await assertRealInside(a.path, [this.o.libraryDir()])
        await assertRealInside(to, [trashRoot])
        const bytes = (await stat(a.path)).size
        await moveFile(a.path, to)
        files.push({ from: a.path, to, bytes })
      }
    }

    // The records leave their lists only once the files have moved.
    for (const e of entries) {
      if (e.kind === 'project') db.projects.remove(e.record.id)
      else if (e.kind === 'session') db.sessions.remove(e.record.id)
      else db.assets.remove(e.record.id)
    }
    const item: TrashItem & { trashRoot: string } = {
      id: itemId,
      entries,
      files,
      label,
      trashedAt: this.now(),
      trashRoot
    }
    this.store.update((d) => {
      d.items.push(item)
    })
    await this.store.flush()
    log.info(`Moved to Trash: ${kind} ${id} (${files.length} file(s))`)
    return item
  }

  /** Put items back. Files return to where they were, or get a suffix if that name is taken. */
  async restore(ids: string[]): Promise<{ restored: number; renamed: string[] }> {
    const { db } = this.o
    const renamed: string[] = []
    let restored = 0
    const wanted = new Set(ids)
    // Projects first, so chats restored with them find their project.
    const hasProject = (i: TrashItem): number => Number(i.entries.some((e) => e.kind === 'project'))
    const items = this.store.value.items
      .filter((i) => wanted.has(i.id))
      .sort((a, b) => hasProject(b) - hasProject(a))
    for (const item of items) {
      const newPaths = new Map<string, string>()
      for (const f of item.files) {
        if (!(await exists(f.to))) continue
        const dir = dirname(f.from)
        const ext = extname(f.from)
        const base = basename(f.from, ext)
        // Back into the app's folders, or the library it was in (if you changed the library since).
        const library = item.trashRoot ? [dirname(item.trashRoot)] : []
        await assertRealInside(f.from, [...this.o.roots(), ...library])
        await mkdir(dir, { recursive: true })
        const names = new Set(
          (await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase())
        )
        const name = uniqueName(base, ext, (n) => names.has(n.toLowerCase()))
        const target = join(dir, name)
        await moveFile(f.to, target)
        if (target !== f.from) renamed.push(target)
        newPaths.set(f.from, target)
        await removeIfEmpty(dirname(f.to))
      }
      const ordered = [...item.entries].sort(
        (a, b) => Number(b.kind === 'project') - Number(a.kind === 'project')
      )
      for (const e of ordered) {
        if (e.kind === 'project') db.projects.put(e.record as Project)
        else if (e.kind === 'session') {
          const s = e.record as Session
          // Its project may be gone (still in the Trash, or deleted): it comes back on its own.
          db.sessions.put(
            s.projectId && !db.projects.get(s.projectId) ? { ...s, projectId: null } : s
          )
        } else {
          const a = e.record as Asset
          db.assets.put({ ...a, path: newPaths.get(a.path) ?? a.path })
        }
      }
      restored++
    }
    this.store.update((d) => {
      d.items = d.items.filter((i) => !wanted.has(i.id))
    })
    await this.store.flush()
    return { restored, renamed }
  }

  /** Step one of deleting for good: what would go, and the token that confirms it. */
  async prepareDelete(ids: string[] | 'all'): Promise<DeletePreview> {
    const all = this.store.value.items
    const chosen = ids === 'all' ? all : all.filter((i) => ids.includes(i.id))
    let bytes = 0
    let files = 0
    for (const i of chosen)
      for (const f of i.files) {
        files++
        bytes += f.bytes
      }
    const token = randomBytes(16).toString('hex')
    const expiresAt = this.now() + DELETE_TOKEN_MS
    // Older tokens that expired are forgotten.
    for (const [t, p] of this.pending) if (p.expiresAt < this.now()) this.pending.delete(t)
    this.pending.set(token, { ids: chosen.map((i) => i.id), expiresAt })
    return { token, items: chosen.length, files, bytes, expiresAt }
  }

  /** Step two: delete for good, only with a token from prepareDelete. */
  async deleteForever(token: string): Promise<{ deleted: number }> {
    const p = typeof token === 'string' ? this.pending.get(token) : undefined
    if (!p) throw new Error('Deleting for good needs a fresh confirmation.')
    this.pending.delete(token)
    if (p.expiresAt < this.now()) throw new Error('That confirmation expired. Try again.')
    return this.remove(p.ids)
  }

  /** Items in the Trash for longer than `days` (only when you turned on automatic emptying). */
  async purgeOlderThan(days: number): Promise<{ deleted: number }> {
    if (!(days > 0)) return { deleted: 0 }
    const cutoff = this.now() - days * 86_400_000
    const old = this.store.value.items.filter((i) => i.trashedAt < cutoff).map((i) => i.id)
    if (!old.length) return { deleted: 0 }
    log.info(`Emptying ${old.length} Trash item(s) older than ${days} days (setting is on)`)
    return this.remove(old)
  }

  private async remove(ids: string[]): Promise<{ deleted: number }> {
    const wanted = new Set(ids)
    const items = this.store.value.items.filter((i) => wanted.has(i.id))
    const done = new Set<string>()
    for (const item of items) {
      try {
        for (const f of item.files) {
          const root = item.trashRoot ?? dirname(dirname(f.to))
          // Only files the Trash moved, inside a .trash folder.
          if (basename(root) !== TRASH_DIR || !isInside(f.to, root))
            throw new Error(`Not a Trash file: ${f.to}`)
          await assertRealInside(f.to, [root])
          await unlink(f.to).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') throw err
          })
          await removeIfEmpty(dirname(f.to))
        }
        done.add(item.id)
      } catch (err) {
        log.warn(`Couldn't delete Trash item ${item.id}: ${(err as Error).message}`)
      }
    }
    this.store.update((d) => {
      d.items = d.items.filter((i) => !done.has(i.id))
    })
    await this.store.flush()
    return { deleted: done.size }
  }

  /** Bytes the Trash's files take. */
  bytes(): number {
    return this.store.value.items.reduce((n, i) => n + i.files.reduce((m, f) => m + f.bytes, 0), 0)
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}
