// The gallery's file operations (Phase 4): rename (the file too), Locate…
// (a file moved or deleted outside the app), and Import from library folder.
// Export is in export.ts. Rules (CLAUDE.md hard rule 1 and the Phase 4 plan):
//
// - Only the app's own operations you ask for change anything. Nothing here
//   ever deletes, overwrites or "repairs" a file of yours by itself.
// - Rename: only files inside a library folder (the current one, or the one
//   the image was saved to), in the same folder, never over another file (a
//   taken name gets a suffix). The new name is made with a hard link (or, on
//   drives without them, an exclusive copy) and only then is the old name
//   removed. If the old name can't be removed (the file is open in another
//   app), the new one is taken away again: nothing is half-renamed. Where it's
//   going is saved on the record first, so if the app closes in the middle the
//   record and the file are put in step at the next start.
// - Locate…: a file inside a library folder is linked as it is; one outside
//   is copied in (your original is only read). It's checked first (same
//   bytes, or at least the same type and size), and a different-looking file
//   is used only after you say so.
// - Import: files in the library folder the app doesn't know are added where
//   they are (records only); the app's own sidecar .json next to one gives
//   back its prompt and model. No file is moved or changed.

import { createHash, randomUUID } from 'node:crypto'
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink
} from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path'
import type { Asset } from '@shared/entities'
import type {
  ImportScan,
  LocateCheck,
  LocateResult,
  RenameEffect,
  RenameResult
} from '@shared/gallery'
import { safeSegment, uniqueName } from '@shared/naming'
import type { ModelRef } from '@shared/providers/types'
import {
  isRecordedFile,
  moveNoOverwrite,
  reachability,
  sameFile,
  WontOverwriteError,
  type CopyMark
} from '../core/file-moves'
import { log } from '../core/logger'
import { IMAGE_EXTS, isOurSidecar, ownSidecar, sidecarOf } from '../core/sidecar'
import { assertRealInside, isInside } from '../core/safe-paths'
import { mayDelete, removeFile, Uses } from '../core/delete-check'
import { imageSize } from '../chat/image-store'
import { inspectImage } from '../edits/inspect'
import { animFields } from '../media/anim-info'
import type { Database } from '../services/db'
import { TRASH_DIR } from '../services/trash'

/** Image types Locate… and Import take. */
export { IMAGE_EXTS }

export class FileOpError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FileOpError'
  }
}

/** Why only the app's name changed (the file keeps its own). */
const RENAME_NOTE: Record<Exclude<RenameEffect, 'file' | 'missing'>, string> = {
  pending:
    'Renamed in the app. When it moves into the library folder, its file is named by your file name pattern (with this name if the pattern uses {title}).',
  outside: 'Renamed in the app (this file isn’t in your library folder, so its own name stays).',
  trash: 'Renamed in the app. The file keeps its name: an image in the Trash uses it too.'
}

/** The file is open in another app (Windows won't let its name go). */
export class FileBusyError extends FileOpError {
  constructor(name: string) {
    super(`“${name}” is open in another app. Close it there and try again. Nothing was renamed.`)
    this.name = 'FileBusyError'
  }
}

const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES'])

async function exists(p: string): Promise<boolean> {
  return lstat(p).then(
    () => true,
    () => false
  )
}

export { isOurSidecar }

interface Picked {
  path: string
  assetId?: string
  expires: number
}

export interface FileOpsDeps {
  dataDir: string
  libraryDir: () => string
  db: Database
  /** Paths the image records in the Trash use (a shared file keeps its name while one does). */
  trashedPaths?: () => string[]
  now?: () => number
}

export class FileOps {
  /** Paths the main process chose (dialogs, scans), by one-time token. */
  private picked = new Map<string, Picked>()
  private scans = new Map<string, { paths: Map<string, string>; expires: number }>()

  constructor(private readonly d: FileOpsDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now()
  }

  /** The library folder an image's file is in (the current one, or the one it was saved to). */
  libraryRootOf(a: Pick<Asset, 'path' | 'libraryRoot'>): string | null {
    const current = this.d.libraryDir()
    if (isInside(a.path, current)) return current
    if (a.libraryRoot && isInside(a.path, a.libraryRoot)) return a.libraryRoot
    return null
  }

  // ─── Rename ───────────────────────────────────────────────────────────

  /** What renaming this image would do (shown before you rename it; rename() does the same checks). */
  async renameEffect(id: string): Promise<RenameEffect> {
    const a = this.d.db.assets.get(id)
    if (!a) throw new FileOpError('That image isn’t there any more.')
    return this.effectOf(a)
  }

  private async effectOf(a: Asset): Promise<RenameEffect> {
    if (a.pending) return 'pending'
    // Uploads and files outside a library folder: the app's name only.
    const root = this.libraryRootOf(a)
    if (!root) return 'outside'
    await assertRealInside(a.path, [root])
    if (!(await exists(a.path))) return 'missing'
    const key = a.path.toLowerCase()
    if ((this.d.trashedPaths?.() ?? []).some((p) => p.toLowerCase() === key)) return 'trash'
    return 'file'
  }

  /** Images being renamed right now (a second rename of one waits for nothing: it's refused). */
  private readonly renamingNow = new Set<string>()

  async rename(id: string, newName: string): Promise<RenameResult> {
    // Checked and taken before any await, so two renames of one image can't race.
    if (this.renamingNow.has(id))
      throw new FileOpError('This image is still being renamed. Try again in a moment.')
    this.renamingNow.add(id)
    try {
      return await this.renameOne(id, newName)
    } finally {
      this.renamingNow.delete(id)
    }
  }

  private async renameOne(id: string, newName: string): Promise<RenameResult> {
    const { db } = this.d
    const a = db.assets.get(id)
    if (!a) throw new FileOpError('That image isn’t there any more.')
    if (a.renaming)
      throw new FileOpError('This image is still being renamed. Try again in a moment.')
    const name = newName.replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!name) throw new FileOpError('A name can’t be empty.')
    const effect = await this.effectOf(a)
    if (effect === 'missing')
      throw new FileOpError(
        'The file isn’t where it was saved, so it can’t be renamed. Use Locate… first.'
      )
    if (effect !== 'file') {
      db.assets.put({ ...a, name })
      await db.assets.flush()
      return { asset: db.assets.get(id)!, note: RENAME_NOTE[effect] }
    }
    // 'file': it's in this library folder (checked through links), and there.
    const root = this.libraryRootOf(a)!
    const key = a.path.toLowerCase()
    // Other images of the same file follow it to its new name.
    const sharers = (to: string): Asset[] =>
      db.assets
        .list()
        .filter((o) => o.id !== id && o.path.toLowerCase() === key)
        .map((o) => ({ ...o, path: to }))
    const dir = dirname(a.path)
    const ext = extname(a.path)
    const base = safeSegment(name, 'image', 100)
    // Only its own sidecar (not fox.json of a fox.jpg next to this fox.png).
    const fromSidecar = sidecarOf(a.path)
    const hasSidecar = (await ownSidecar(a.path, a)) !== null

    // The same name, maybe in other letter case: the same file, renamed in place.
    const same = join(dir, `${base}${ext}`)
    if (same === a.path || (await sameFile(a.path, same))) {
      if (same !== a.path) await rename(a.path, same)
      db.assets.putMany([{ ...a, name, path: same }, ...sharers(same)])
      await db.assets.flush()
      return { asset: db.assets.get(id)!, fileName: basename(same) }
    }

    for (let attempt = 0; attempt < 20; attempt++) {
      const names = new Set(
        (await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase())
      )
      const fileName = uniqueName(base, ext, (n) => {
        const lower = n.toLowerCase()
        if (names.has(lower)) return true
        // Its sidecar needs a free name too.
        return hasSidecar && names.has(sidecarOf(lower))
      })
      const to = join(dir, fileName)
      await assertRealInside(to, [root])
      const toSidecar = sidecarOf(to)
      const renaming = {
        from: a.path,
        to,
        name,
        ...(hasSidecar ? { sidecar: { from: fromSidecar, to: toSidecar } } : {})
      }
      // Where it's going is saved first (put right at the next start if the app stops now).
      db.assets.put({ ...a, renaming })
      await db.assets.flush()
      try {
        await this.moveOne(a.id, a.path, to, a.name)
      } catch (err) {
        db.assets.put({ ...a })
        await db.assets.flush()
        if (err instanceof WontOverwriteError) continue // someone took that name just now
        throw err
      }
      if (hasSidecar) {
        try {
          await this.moveOne(a.id, fromSidecar, toSidecar, basename(fromSidecar))
        } catch (err) {
          // The image's name goes back too: never half-renamed.
          await moveNoOverwrite(to, a.path).catch((e: unknown) =>
            log.error(`Couldn’t put a rename back; fixed at the next start`, e as Error)
          )
          if (await exists(a.path)) {
            db.assets.put({ ...a })
            await db.assets.flush()
          }
          throw err instanceof WontOverwriteError
            ? new FileOpError('Its sidecar .json couldn’t get the new name. Nothing was renamed.')
            : err
        }
      }
      const done: Asset = { ...a, name, path: to }
      delete (done as Partial<Asset>).renaming
      db.assets.putMany([done, ...sharers(to)])
      await db.assets.flush()
      log.info(`Renamed image ${a.id}`)
      return { asset: done, fileName }
    }
    throw new FileOpError('No free file name was found. Try another name.')
  }

  /**
   * One name to another, never over a file. When the old name can't be
   * removed (open in another app), the new name is taken away again (only if
   * it's provably the same file or the app's own copy) and FileBusyError says why.
   */
  private async moveOne(id: string, from: string, to: string, label: string): Promise<void> {
    let mark: CopyMark | null = null
    try {
      await moveNoOverwrite(from, to, async (m) => {
        mark = m
        const cur = this.d.db.assets.get(id)
        if (cur?.renaming) {
          this.d.db.assets.put({ ...cur, renaming: { ...cur.renaming, copy: m ?? undefined } })
          await this.d.db.assets.flush()
        }
      })
    } catch (err) {
      if (err instanceof WontOverwriteError) throw err
      const code = (err as NodeJS.ErrnoException).code ?? ''
      if ((await exists(from)) && (await exists(to))) {
        const ours =
          (await sameFile(from, to)) || (mark !== null && (await isRecordedFile(to, mark)))
        if (ours) await unlink(to).catch(() => undefined)
      }
      if (BUSY.has(code)) throw new FileBusyError(basename(label))
      throw err
    }
  }

  /**
   * Renames the app stopped in the middle of (at start): put the record and
   * the file in step. Only names the app made are ever taken away.
   */
  async recoverRenames(): Promise<number> {
    const { db } = this.d
    let n = 0
    for (const a of db.assets.list()) {
      const r = a.renaming
      if (!r) continue
      if ((await reachability(dirname(r.from))) === 'unreachable') continue // check again later
      const fromHere = await exists(r.from)
      const toHere = await exists(r.to)
      let path = a.path
      let name = a.name
      if (fromHere && toHere) {
        // Both: the link was made but the old name never went. Undo (the new name only if it's ours).
        const ours =
          (await sameFile(r.from, r.to)) || (!!r.copy && (await isRecordedFile(r.to, r.copy)))
        if (ours) await unlink(r.to).catch(() => undefined)
        path = r.from
      } else if (!fromHere && toHere) {
        // The image has its new name: the record follows; the sidecar too, if it's still behind.
        path = r.to
        name = r.name ?? a.name
        // Other images of the file follow it.
        db.assets.putMany(
          db.assets
            .list()
            .filter((o) => o.id !== a.id && o.path.toLowerCase() === r.from.toLowerCase())
            .map((o) => ({ ...o, path: r.to }))
        )
        if (r.sidecar && (await exists(r.sidecar.from)) && !(await exists(r.sidecar.to)))
          await moveNoOverwrite(r.sidecar.from, r.sidecar.to).catch(() => undefined)
      } else if (fromHere && !toHere) {
        path = r.from
        // A sidecar that moved without its image goes back.
        if (r.sidecar && (await exists(r.sidecar.to)) && !(await exists(r.sidecar.from)))
          await moveNoOverwrite(r.sidecar.to, r.sidecar.from).catch(() => undefined)
      }
      const fixed: Asset = { ...a, path, name }
      delete (fixed as Partial<Asset>).renaming
      db.assets.put(fixed)
      n++
    }
    if (n) await db.assets.flush()
    return n
  }

  // ─── Locate… ──────────────────────────────────────────────────────────

  /** Keep a path the main process picked (a dialog), for one action, under a token. */
  private remember(path: string, assetId?: string): string {
    for (const [t, p] of this.picked) if (p.expires < this.now()) this.picked.delete(t)
    const token = randomUUID()
    this.picked.set(token, { path, assetId, expires: this.now() + 10 * 60_000 })
    return token
  }

  private take(token: string, assetId: string): string {
    const p = this.picked.get(token)
    if (!p || p.expires < this.now() || (p.assetId && p.assetId !== assetId))
      throw new FileOpError('That choice expired. Choose the file again.')
    this.picked.delete(token)
    return p.path
  }

  /**
   * Is this a file Locate… may use (an image, not in the app's own data folder
   * or a library's Trash folder, even through a link or junction)? A live
   * image linked into the Trash could otherwise be deleted with it (1.7.2).
   */
  private async checkPicked(
    path: string,
    libraryRoot?: string
  ): Promise<{ bytes: Uint8Array; ext: string }> {
    if (!isAbsolute(path)) throw new FileOpError('That file can’t be used.')
    const banned = [
      this.d.dataDir,
      join(this.d.libraryDir(), TRASH_DIR),
      ...(libraryRoot ? [join(libraryRoot, TRASH_DIR)] : [])
    ]
    const real = await realpath(path).catch(() => path)
    for (const b of banned) {
      const realB = await realpath(b).catch(() => b)
      if (isInside(path, b) || isInside(real, realB))
        throw new FileOpError('Pick the image from its own folder, not the Trash.')
    }
    const ext = extname(path).slice(1).toLowerCase()
    if (!IMAGE_EXTS.includes(ext)) throw new FileOpError('Choose a PNG, JPEG, WebP or GIF image.')
    const st = await lstat(path)
    if (!st.isFile() || st.isSymbolicLink()) throw new FileOpError('Choose the image file itself.')
    if (st.size > 256 * 1024 * 1024) throw new FileOpError('That file is too big.')
    return { bytes: new Uint8Array(await readFile(path)), ext }
  }

  /** What a picked file is, next to what was recorded (nothing is changed). */
  async checkLocate(id: string, path: string): Promise<LocateCheck> {
    const a = this.d.db.assets.get(id)
    if (!a) throw new FileOpError('That image isn’t there any more.')
    const { bytes, ext } = await this.checkPicked(path, a.libraryRoot)
    const size = imageSize(bytes)
    const format = ext === 'jpeg' ? 'jpg' : ext
    const hash = createHash('sha256').update(bytes).digest('hex')
    const sameType = format === (a.format === 'jpeg' ? 'jpg' : a.format)
    const sameSize = !a.width || !size || (size.width === a.width && size.height === a.height)
    const match: LocateCheck['match'] =
      a.sha256 && a.sha256 === hash
        ? 'same'
        : !a.sha256 && sameType && sameSize
          ? 'similar'
          : 'different'
    const root = this.libraryRootOf({ path, libraryRoot: a.libraryRoot })
    return {
      token: this.remember(path, id),
      match,
      found: { format, ...(size ?? {}), bytes: bytes.byteLength },
      inside: !!root,
      name: basename(path)
    }
  }

  /**
   * Use a picked file for a missing image: inside a library folder it's
   * linked where it is; outside, it's copied into the library folder (never
   * over a file) and your original is only read.
   */
  async locate(id: string, token: string): Promise<LocateResult> {
    const { db } = this.d
    const path = this.take(token, id)
    const a = db.assets.get(id)
    if (!a) throw new FileOpError('That image isn’t there any more.')
    const { bytes } = await this.checkPicked(path, a.libraryRoot)
    let target = path
    let root = this.libraryRootOf({ path, libraryRoot: a.libraryRoot })
    let copied = false
    if (!root) {
      root = this.d.libraryDir()
      target = await this.copyIn(path, bytes, root, 'Located')
      copied = true
    }
    await assertRealInside(target, [root])
    const size = imageSize(bytes)
    // The file you picked may be another type than the one saved (a JPEG for a
    // PNG): the record takes its real type, so it's shown and exported as what it is.
    const facts = ((): { mime: string; animated?: boolean } => {
      try {
        return inspectImage(bytes)
      } catch {
        return { mime: '' }
      }
    })()
    const next: Asset = {
      ...a,
      path: target,
      libraryRoot: root,
      bytes: bytes.byteLength,
      ...(size ? { width: size.width, height: size.height } : {}),
      format: formatOf(facts.mime, target),
      mime: facts.mime || `image/${formatOf('', target) === 'jpg' ? 'jpeg' : formatOf('', target)}`,
      sha256: createHash('sha256').update(bytes).digest('hex')
    }
    for (const k of ['animated', 'frames', 'durationMs', 'plays'] as const)
      delete (next as Partial<Asset>)[k]
    Object.assign(next, animFields(bytes))
    delete (next as Partial<Asset>).pending
    db.assets.put(next)
    await db.assets.flush()
    log.info(`Located image ${id}${copied ? ' (copied into the library)' : ''}`)
    return { asset: next, copied, others: await this.othersIn(dirname(path), id) }
  }

  /** Missing images whose file name is in `folder` (each offered with its own token). */
  private async othersIn(folder: string, except: string): Promise<LocateResult['others']> {
    const names = new Map(
      (await readdir(folder).catch(() => [] as string[])).map((n) => [n.toLowerCase(), n])
    )
    const out: LocateResult['others'] = []
    for (const a of this.d.db.assets.list()) {
      if (a.id === except || a.source === 'mask' || a.source === 'markup' || a.derivedFrom) continue
      const n = names.get(basename(a.path).toLowerCase())
      if (!n || (await exists(a.path))) continue
      out.push({ id: a.id, name: a.name, token: this.remember(join(folder, n), a.id) })
      if (out.length >= 500) break
    }
    return out
  }

  /** Copy a file into the library (staged in the app's data folder first; never over a file). */
  private async copyIn(
    src: string,
    bytes: Uint8Array,
    root: string,
    folder: string
  ): Promise<string> {
    const stageDir = join(this.d.dataDir, 'staging')
    await mkdir(stageDir, { recursive: true })
    const staged = join(stageDir, `${randomUUID()}${extname(src).toLowerCase()}`)
    await copyFile(src, staged)
    try {
      const got = await readFile(staged)
      if (
        createHash('sha256').update(got).digest('hex') !==
        createHash('sha256').update(bytes).digest('hex')
      )
        throw new FileOpError('The copy didn’t match the file. Nothing was changed.')
      const dir = join(root, folder)
      await assertRealInside(join(dir, 'x'), [root])
      await mkdir(dir, { recursive: true })
      const ext = extname(src)
      for (let i = 0; i < 20; i++) {
        const names = new Set(
          (await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase())
        )
        const to = join(
          dir,
          uniqueName(basename(src, ext), ext, (n) => names.has(n.toLowerCase()))
        )
        try {
          await moveNoOverwrite(staged, to)
          return to
        } catch (err) {
          if (!(err instanceof WontOverwriteError)) throw err
        }
      }
      throw new FileOpError('No free file name in the library folder.')
    } finally {
      // The app's own staging copy (in its data folder) if it's still there.
      await unlink(staged).catch(() => undefined)
    }
  }

  // ─── Import from library folder ───────────────────────────────────────

  /** Image files in the library folder that no record knows (nothing is changed). */
  async scanLibrary(limit = 5000): Promise<ImportScan> {
    const root = this.d.libraryDir()
    const known = new Set<string>()
    for (const a of this.d.db.assets.list()) {
      known.add(a.path.toLowerCase())
      if (a.renaming) known.add(a.renaming.to.toLowerCase())
      if (a.placingTo) known.add(a.placingTo.toLowerCase())
    }
    const found: (ImportScan['files'][number] & { path: string })[] = []
    let more = 0
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 12) return
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const e of entries) {
        const p = join(dir, e.name)
        // Never through a link or junction, never the Trash.
        if (e.isSymbolicLink()) continue
        if (e.isDirectory()) {
          if (depth === 0 && e.name === TRASH_DIR) continue
          await walk(p, depth + 1)
          continue
        }
        if (!e.isFile()) continue
        const ext = extname(e.name).slice(1).toLowerCase()
        if (!IMAGE_EXTS.includes(ext) || known.has(p.toLowerCase())) continue
        if (found.length >= limit) {
          more++
          continue
        }
        const st = await stat(p).catch(() => null)
        if (!st) continue
        found.push({
          id: String(found.length + 1),
          path: p,
          name: relative(root, p),
          bytes: st.size,
          sidecar: (await ownSidecar(p)) !== null
        })
      }
    }
    await walk(root, 0)
    for (const [t, s] of this.scans) if (s.expires < this.now()) this.scans.delete(t)
    const token = randomUUID()
    this.scans.set(token, {
      paths: new Map(found.map((f) => [f.id, f.path])),
      expires: this.now() + 30 * 60_000
    })
    return { token, files: found.map(({ path: _p, ...f }) => f), more }
  }

  /** Add the scanned files you chose (by their scan ids), where they are (records only). */
  async importFiles(token: string, ids: string[]): Promise<number> {
    const scan = this.scans.get(token)
    if (!scan || scan.expires < this.now()) throw new FileOpError('That scan expired. Look again.')
    const root = this.d.libraryDir()
    const known = new Set(this.d.db.assets.list().map((a) => a.path.toLowerCase()))
    const added: Asset[] = []
    for (const id of ids) {
      // Only files the scan found (the window never names a path).
      const p = scan.paths.get(id)
      if (!p || known.has(p.toLowerCase())) continue
      try {
        await assertRealInside(p, [root])
        const st = await lstat(p)
        if (!st.isFile() || st.isSymbolicLink()) continue
        const bytes = new Uint8Array(await readFile(p))
        const size = imageSize(bytes)
        const ext = extname(p).slice(1).toLowerCase()
        const own = await ownSidecar(p)
        const meta = own ? await readSidecar(own) : {}
        const imageRef: ModelRef | undefined =
          meta.provider && meta.model ? { provider: meta.provider, model: meta.model } : undefined
        added.push({
          id: randomUUID(),
          path: p,
          name: basename(p, extname(p)).slice(0, 120) || 'image',
          ...(size ? { width: size.width, height: size.height } : {}),
          bytes: bytes.byteLength,
          format: ext === 'jpeg' ? 'jpg' : ext,
          mime: `image/${ext === 'jpg' ? 'jpeg' : ext}`,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          ...animFields(bytes),
          ...(meta.prompt ? { prompt: meta.prompt } : {}),
          ...(meta.revisedPrompt ? { revisedPrompt: meta.revisedPrompt } : {}),
          ...(imageRef ? { imageRef, imageModel: imageRef.model } : {}),
          ...(meta.options ? { options: meta.options } : {}),
          source: 'imported',
          libraryRoot: root,
          sessionId: null,
          createdAt: meta.createdAt ?? Math.round(st.mtimeMs)
        })
        known.add(p.toLowerCase())
      } catch (err) {
        log.warn(`Import skipped a file: ${(err as Error).message}`)
      }
    }
    this.d.db.assets.putMany(added)
    await this.d.db.assets.flush()
    if (added.length) log.info(`Imported ${added.length} image(s) from the library folder`)
    return added.length
  }
}

/** What the app's own sidecar says (only that; anything else is ignored). */
async function readSidecar(path: string): Promise<{
  prompt?: string
  revisedPrompt?: string
  provider?: string
  model?: string
  options?: Record<string, unknown>
  createdAt?: number
}> {
  if (!(await isOurSidecar(path))) return {}
  try {
    const j = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    const s = (v: unknown, max = 32_000): string | undefined =>
      typeof v === 'string' && v.trim() ? v.slice(0, max) : undefined
    const created = s(j.createdAt, 40)
    const t = created ? Date.parse(created) : NaN
    return {
      prompt: s(j.prompt),
      revisedPrompt: s(j.revisedPrompt),
      provider: s(j.provider, 64),
      model: s(j.model, 200),
      ...(j.options && typeof j.options === 'object' && !Array.isArray(j.options)
        ? { options: j.options as Record<string, unknown> }
        : {}),
      ...(Number.isFinite(t) ? { createdAt: t } : {})
    }
  } catch {
    return {}
  }
}

/**
 * After you emptied the Trash (confirmed): an upload's or a waiting image's
 * file is the app's own copy in its data folder (uploads\ or pending\), so it
 * goes too, unless something else uses it (`used`: lower-cased paths). Nothing
 * outside those two folders is ever removed here, and only a file whose bytes
 * match its record's SHA-256 (core/delete-check); anything else stays and is
 * counted in `left`.
 */
export async function removeAppCopies(
  dataDir: string,
  copies: readonly { path: string; sha256?: string }[],
  used: Iterable<string>
): Promise<{ removed: number; left: number }> {
  const own = [join(dataDir, 'uploads'), join(dataDir, 'pending')]
  const uses = new Uses(used)
  let removed = 0
  let left = 0
  const seen = new Set<string>()
  for (const c of copies) {
    const key = c.path.toLowerCase()
    const root = own.find((d) => isInside(c.path, d))
    if (!root || seen.has(key)) continue
    seen.add(key)
    try {
      // The folder's real path must be inside the data folder's (a junction
      // for uploads can't lead a delete elsewhere).
      const check = await mayDelete(c.path, root, [dataDir], c.sha256, uses)
      if (check === 'no') left++
      if (check !== 'yes') continue
      // One that can't be deleted (open in another app) stays, counted.
      if (await removeFile(c.path)) removed++
      else {
        left++
        log.warn(`Couldn’t remove an app copy: ${c.path}`)
      }
    } catch (err) {
      left++
      log.warn(`Couldn’t remove an app copy: ${(err as Error).message}`)
    }
  }
  return { removed, left }
}

/** The record's format for a file's real type (its extension when the type isn't known). */
export function formatOf(mime: string, path: string): string {
  const m = mime.toLowerCase()
  if (m === 'image/jpeg') return 'jpg'
  if (m === 'image/png') return 'png'
  if (m === 'image/webp') return 'webp'
  if (m === 'image/gif') return 'gif'
  const ext = extname(path).slice(1).toLowerCase()
  return ext === 'jpeg' ? 'jpg' : ext || 'png'
}
