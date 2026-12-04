// Back up and import the app's data (Settings → Data, Phase 8).
//
// A backup is one .zip with a manifest.json: the app's records (an allow-list
// below), and your library's images only if you ask for them. Never in it:
// keys (secrets.json), phone pairings and the phone's push secret
// (phone.json), logs, caches, thumbnails, Chromium's data, ffmpeg.
//
// Import never deletes anything. It unpacks the backup into a staging folder
// beside the data folder, writes a note, and restarts the app. At the next
// start, before anything is opened, the current records move into a dated
// "…-before-import-…" folder beside the data folder, the backup's records
// move in, and (if the backup has them) library images are written into the
// current library folder, never over a file that's there (a different file
// with the same name gets " (restored)"). Your key, phone pairings, caches
// and ffmpeg stay as they are.
//
// fflate's streaming zip has no ZIP64, so a backup is kept under ~3.9 GB
// (a bigger library: copy its folder yourself).

import { createHash } from 'node:crypto'
import { createReadStream, type Stats } from 'node:fs'
import {
  appendFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { Unzip, UnzipInflate, UnzipPassThrough, Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { assertRealInside, isInside, UnsafeWriteError } from '../core/safe-paths'
import { isOurSidecar } from '../core/sidecar'
import { SETTINGS_VERSION } from '@shared/types'
import { moveNoOverwrite, sameContent, WontOverwriteError, writeFully } from '../core/file-moves'

/** What a backup holds from the data folder (top-level names). Anything else stays out. */
export const BACKUP_ITEMS = [
  'db',
  'settings.json',
  'trash.json',
  'uploads',
  'pending',
  'posters',
  'layers',
  // Not read or written since 1.6.1 (a learned estimate rate); yours is kept and backed up as it is.
  'input-tokens.json',
  'openai-options.json',
  'openai-efforts.json',
  'openai-tool-models.json',
  // Phase 10a: your custom endpoints (their keys stay in secrets.json, never backed up).
  'endpoints.json',
  // Phase 14a: your skills (SKILL.md text) and the texts "What was sent" points to (no keys).
  'skills',
  'texts',
  // Phase 15: batch jobs' records (jobs.json, and each job's recipes.ndjson and
  // log.ndjson: which recipes were sent and paid), never their tmp\ or refs\.
  'batch'
] as const
/** Inside those, never: caches that are made again. */
const SKIP_INSIDE = new Set(['db/costs-cache.json'])
/** Known names that are never backed up (kept for a test that every name is classified). */
export const NEVER_BACKED_UP = [
  'secrets.json',
  'phone.json',
  'chromium',
  'logs',
  'thumbs',
  'tools',
  'staging',
  'convert-tmp',
  'perf-sources',
  'models-cache.json',
  // Phase 9a: the Gemini models list (read again with the key in use).
  'gemini-models-cache.json'
] as const

const SETTINGS = 'settings.json'
export const BACKUP_FORMAT = 1
export const MANIFEST = 'manifest.json'
export const LIBRARY_PREFIX = 'library/'
/** Where library files went during an import (in the staging folder, one line each). */
const MOVES = 'library-moves.ndjson'
/** The note the next start reads (in the data folder). */
export const IMPORT_NOTE = 'import-pending.json'
/** fflate writes no ZIP64: stay under 4 GiB with room for the headers. */
export const MAX_BACKUP_BYTES = 3_900 * 1024 * 1024
/** The list of files with their sizes and SHA-256 (the backup's last entry). */
export const CONTENTS = 'contents.json'
export const MAX_CONTENTS_BYTES = 32 * 1024 * 1024
interface ContentsEntry {
  name: string
  bytes: number
  sha256: string
}
/** A manifest is a few hundred bytes; anything bigger isn't one. */
export const MAX_MANIFEST_BYTES = 64 * 1024

export interface BackupManifest {
  app: 'Image Studio'
  format: number
  appVersion: string
  createdAt: number
  /** The library folder the images came from (to point restored records at the new place). */
  libraryRoot: string | null
  files: number
  bytes: number
  libraryFiles: number
  libraryBytes: number
}

interface FileItem {
  /** The path inside the zip (forward slashes). */
  name: string
  path: string
  size: number
  /** When it was last written (the records only: to tell a change during a backup). */
  mtime?: number
}

/**
 * Every file under `dir`. A folder that can't be read stops the backup (a
 * backup that left it out would look complete and lose it on import).
 * `skipDir`: folders never entered; `keep`: which files to take.
 */
async function walk(
  dir: string,
  prefix: string,
  out: FileItem[],
  o: {
    skipDir?: (path: string) => boolean
    keep?: (name: string, siblings: Set<string>, path: string) => boolean | Promise<boolean>
  } = {}
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true })
  const siblings = new Set(entries.filter((e) => e.isFile()).map((e) => e.name.toLowerCase()))
  for (const e of entries) {
    const path = join(dir, e.name)
    const name = `${prefix}${e.name}`
    if (e.isDirectory()) {
      if (!o.skipDir?.(path)) await walk(path, `${name}/`, out, o)
    } else if (
      e.isFile() &&
      !SKIP_INSIDE.has(name) &&
      !/\.(partial|tmp)$/i.test(e.name) &&
      (!o.keep || (await o.keep(e.name, siblings, path)))
    ) {
      const st = await stat(path)
      out.push({ name, path, size: st.size, mtime: st.mtimeMs })
    }
  }
}

/** A path's stat, or null only when it doesn't exist (any other error stops the backup). */
async function statOrNull(p: string): Promise<Stats | null> {
  try {
    return await stat(p)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** What a library holds: images and videos, and the app's sidecar (`<stem>.json`) beside one. */
const LIBRARY_MEDIA = /\.(png|jpe?g|webp|gif|avif|svg|apng|mp4|webm)$/i
async function libraryFile(name: string, siblings: Set<string>, path: string): Promise<boolean> {
  if (LIBRARY_MEDIA.test(name)) return true
  if (!/\.json$/i.test(name)) return false
  const stem = name.slice(0, -5).toLowerCase()
  const beside = [...siblings].some(
    (s) => s !== name.toLowerCase() && s.startsWith(`${stem}.`) && LIBRARY_MEDIA.test(s)
  )
  // Only a sidecar the app wrote (never someone's config.json beside a config.png).
  return beside && (await isOurSidecar(path))
}

/**
 * Your skills and the sent texts (Phase 14a): only real files named
 * skills/<name>/SKILL.md and texts/<sha256>.txt. A link or junction (the
 * folder itself or anything in it) is never followed, and nothing else in
 * those folders is taken.
 */
const SKILL_ENTRY = /^skills\/[a-z0-9]+(?:-[a-z0-9]+)*\/SKILL\.md$/
const TEXT_ENTRY = /^texts\/[0-9a-f]{64}\.txt$/
const BATCH_ENTRY = /^batch\/(?:jobs\.json|[0-9a-f-]{36}\/(?:recipes|log)\.ndjson)$/

/** Batch jobs' records only (Phase 15): jobs.json, then each job's recipes.ndjson and log.ndjson. */
async function batchFiles(dataDir: string, out: FileItem[]): Promise<void> {
  const top = join(dataDir, 'batch')
  const st = await lstat(top).catch(() => null)
  if (!st?.isDirectory() || st.isSymbolicLink()) return
  const add = async (name: string, path: string): Promise<void> => {
    const f = await lstat(path).catch(() => null)
    if (BATCH_ENTRY.test(name) && f?.isFile() && !f.isSymbolicLink())
      out.push({ name, path, size: f.size, mtime: f.mtimeMs })
  }
  await add('batch/jobs.json', join(top, 'jobs.json'))
  for (const e of await readdir(top, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    for (const f of ['recipes.ndjson', 'log.ndjson'])
      await add(`batch/${e.name}/${f}`, join(top, e.name, f))
  }
}

async function skillAndTextFiles(
  dataDir: string,
  item: 'skills' | 'texts',
  out: FileItem[]
): Promise<void> {
  const top = join(dataDir, item)
  const st = await lstat(top).catch(() => null)
  if (!st?.isDirectory() || st.isSymbolicLink()) return
  for (const e of await readdir(top, { withFileTypes: true })) {
    if (item === 'texts') {
      const name = `texts/${e.name}`
      if (!e.isFile() || !TEXT_ENTRY.test(name)) continue
      const path = join(top, e.name)
      const f = await lstat(path)
      out.push({ name, path, size: f.size, mtime: f.mtimeMs })
      continue
    }
    if (!e.isDirectory()) continue
    const name = `skills/${e.name}/SKILL.md`
    if (!SKILL_ENTRY.test(name)) continue
    const path = join(top, e.name, 'SKILL.md')
    const f = await lstat(path).catch(() => null)
    if (f?.isFile() && !f.isSymbolicLink()) out.push({ name, path, size: f.size, mtime: f.mtimeMs })
  }
}

/** The data folder's files a backup holds. */
export async function dataFiles(dataDir: string): Promise<FileItem[]> {
  const out: FileItem[] = []
  for (const item of BACKUP_ITEMS) {
    if (item === 'skills' || item === 'texts') {
      await skillAndTextFiles(dataDir, item, out)
      continue
    }
    if (item === 'batch') {
      await batchFiles(dataDir, out)
      continue
    }
    const path = join(dataDir, item)
    const s = await statOrNull(path)
    if (!s) continue
    if (s.isDirectory()) await walk(path, `${item}/`, out)
    else if (s.isFile()) out.push({ name: item, path, size: s.size, mtime: s.mtimeMs })
  }
  return out
}

/**
 * The library folder's images, videos and their sidecars (the Trash folder in
 * it too). Never the app's data folder or anything in it, wherever the
 * library is (a library chosen above the data folder would reach it).
 */
export async function libraryFiles(libraryDir: string, dataDir: string): Promise<FileItem[]> {
  const out: FileItem[] = []
  const data = resolve(dataDir).toLowerCase()
  const inData = (p: string): boolean => {
    const r = resolve(p).toLowerCase()
    return r === data || r.startsWith(data + sep)
  }
  // No library folder yet: nothing to take.
  if (inData(libraryDir) || !(await statOrNull(libraryDir))) return out
  await walk(libraryDir, LIBRARY_PREFIX, out, { skipDir: inData, keep: libraryFile })
  return out
}

export interface BackupSize {
  files: number
  bytes: number
  libraryFiles: number
  libraryBytes: number
  /** With the library, over what one backup can hold. */
  libraryTooBig: boolean
}

export async function backupSize(dataDir: string, libraryDir: string): Promise<BackupSize> {
  const data = await dataFiles(dataDir)
  const lib = await libraryFiles(libraryDir, dataDir)
  const sum = (l: FileItem[]): number => l.reduce((t, f) => t + f.size, 0)
  return {
    files: data.length,
    bytes: sum(data),
    libraryFiles: lib.length,
    libraryBytes: sum(lib),
    libraryTooBig: sum(data) + sum(lib) > MAX_BACKUP_BYTES
  }
}

/** Already-compressed files are stored as they are; the records are compressed. */
const STORED = /\.(png|jpe?g|webp|gif|avif|mp4|webm|apng|heic|zip)$/i

/** A name for a new file that isn't taken (`x.zip`, `x (2).zip`…). */
async function freeName(path: string): Promise<string> {
  const dot = path.lastIndexOf('.')
  const stem = dot > path.lastIndexOf(sep) ? path.slice(0, dot) : path
  const ext = dot > path.lastIndexOf(sep) ? path.slice(dot) : ''
  for (let n = 1; n < 1000; n++) {
    const p = n === 1 ? path : `${stem} (${n})${ext}`
    if (!(await stat(p).catch(() => null))) return p
  }
  throw new Error('No free name for the backup file')
}

/**
 * Write a backup to `target` (a new file: if the name is taken, a number is
 * added; written as .partial first, so a half-written backup never has the
 * real name). Returns the file written.
 */
export async function createBackup(o: {
  dataDir: string
  libraryDir: string
  includeLibrary: boolean
  target: string
  appVersion: string
  now?: number
  signal?: AbortSignal
}): Promise<{ file: string; manifest: BackupManifest }> {
  const data = await dataFiles(o.dataDir)
  const lib = o.includeLibrary ? await libraryFiles(o.libraryDir, o.dataDir) : []
  const sum = (l: FileItem[]): number => l.reduce((t, f) => t + f.size, 0)
  if (sum(data) + sum(lib) > MAX_BACKUP_BYTES)
    throw new Error(
      'That’s more than one backup file can hold (about 3.9 GB). Back up without the library, and copy the library folder yourself.'
    )
  const manifest: BackupManifest = {
    app: 'Image Studio',
    format: BACKUP_FORMAT,
    appVersion: o.appVersion,
    createdAt: o.now ?? Date.now(),
    libraryRoot: o.includeLibrary ? o.libraryDir : null,
    files: data.length,
    bytes: sum(data),
    libraryFiles: lib.length,
    libraryBytes: sum(lib)
  }
  const file = await freeName(o.target)
  const partial = `${file}.partial`
  // The settings as they are now, whole (read once: a write to them while
  // the backup is made changes nothing in it).
  const settingsItem = data.find((f) => f.name === SETTINGS)
  const settings = settingsItem ? await readFile(settingsItem.path) : null
  if (settingsItem && settings) {
    manifest.bytes += settings.length - settingsItem.size
    settingsItem.size = settings.length
  }
  const out = await open(partial, 'wx')
  let queue: Promise<unknown> = Promise.resolve()
  let failed: Error | null = null
  let written = 0
  const zip = new Zip((err, chunk) => {
    if (err) failed = err
    else {
      const at = written
      written += chunk.length
      // Every byte, however many writes it takes (a write may take fewer than asked).
      queue = queue.then(() => writeFully(out, Buffer.from(chunk), chunk.length, at))
    }
  })
  const settle = async (): Promise<void> => {
    await queue
    if (failed) throw failed
  }
  try {
    /** What each file held as it went in (from the bytes written, not an earlier look). */
    const contents: ContentsEntry[] = []
    const add = async (
      name: string,
      read: () => AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
      o2: { stored?: boolean; listed?: boolean } = {}
    ): Promise<void> => {
      if (o.signal?.aborted) throw new Error('Stopped')
      const entry =
        o2.stored || STORED.test(name)
          ? new ZipPassThrough(name)
          : new ZipDeflate(name, { level: 6 })
      zip.add(entry)
      const hash = createHash('sha256')
      let bytes = 0
      let last: Uint8Array | null = null
      for await (const chunk of read()) {
        hash.update(chunk)
        bytes += chunk.length
        if (last) {
          entry.push(last)
          await settle()
        }
        last = chunk
      }
      entry.push(last ?? new Uint8Array(0), true)
      await settle()
      if (o2.listed !== false) contents.push({ name, bytes, sha256: hash.digest('hex') })
    }
    const enc = new TextEncoder()
    await add(
      MANIFEST,
      async function* () {
        yield enc.encode(JSON.stringify(manifest, null, 2))
      },
      // Listed like every file: a changed byte in it (its library folder,
      // say) is caught on import too.
      { stored: true }
    )
    for (const f of [...data, ...lib])
      await add(f.name, () =>
        f.name === SETTINGS && settings
          ? [settings]
          : createReadStream(f.path, { highWaterMark: 1 << 20 })
      )
    // Last: every file's size and SHA-256, checked one by one on import.
    await add(
      CONTENTS,
      async function* () {
        yield enc.encode(JSON.stringify({ files: contents }))
      },
      { stored: true, listed: false }
    )
    zip.end()
    await settle()
    await out.sync()
    // The records as they were when it started, or no backup: anything the
    // app changes (an image imported, renamed or trashed, a chat edited)
    // writes a record, so records and library files in a backup belong together.
    // (Not the settings: they were read once at the start, and the app
    // writes them for small things like the window's place.)
    const mark = (l: FileItem[]): string =>
      l
        .filter((f) => f.name !== SETTINGS)
        .map((f) => `${f.name}|${f.size}|${f.mtime}`)
        .sort()
        .join('\n')
    if (mark(await dataFiles(o.dataDir)) !== mark(data))
      throw new BackupError(
        'Something in the app changed while the backup was being made, so it wasn’t kept. Try again (and leave the app alone until it’s done).'
      )
  } catch (err) {
    zip.terminate()
    await out.close().catch(() => undefined)
    // Our own half-written file: never anyone else's.
    const { unlink } = await import('node:fs/promises')
    await unlink(partial).catch(() => undefined)
    throw err
  }
  await out.close()
  // Published without ever replacing a file: one made under that name in the
  // meantime keeps it, and the backup takes the next free name.
  let published = file
  for (let tries = 0; ; tries++) {
    try {
      await moveNoOverwrite(partial, published)
      break
    } catch (err) {
      if (!(err instanceof WontOverwriteError) || tries > 20) throw err
      published = await freeName(file)
    }
  }
  return { file: published, manifest }
}

// ─── Import ─────────────────────────────────────────────────────────────

export class BackupError extends Error {}

/** Which of the backed-up items are single files (the rest are folders). */
const isFileItem = (item: string): boolean => item.endsWith('.json')

/** A safe path inside the zip: one of the backed-up items or the library, nothing else. */
export function allowedEntry(name: string): boolean {
  if (!name || name.length > 1000 || name.includes('\\') || name.includes('\0')) return false
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return false
  const parts = name.split('/')
  if (parts.some((p) => p === '..' || p === '.' || p === '')) return false
  if (name === MANIFEST || name === CONTENTS) return true
  if (name.startsWith(LIBRARY_PREFIX)) return parts.length > 1
  const top = parts[0]
  if (!(BACKUP_ITEMS as readonly string[]).includes(top)) return false
  // Your skills and the sent texts: only their own files (Phase 14a).
  if (top === 'skills') return SKILL_ENTRY.test(name)
  if (top === 'texts') return TEXT_ENTRY.test(name)
  if (top === 'batch') return BATCH_ENTRY.test(name)
  // A file is exactly its name; a folder has something in it (never
  // "settings.json/x", a folder where the settings file belongs).
  if (isFileItem(top) ? parts.length !== 1 : parts.length < 2) return false
  return !SKIP_INSIDE.has(name)
}

/**
 * Unpack a backup into `staging` (a new folder). Every entry is checked
 * (allowed name, inside the folder); a backup without a valid manifest is
 * refused. Returns its manifest.
 */
export async function unpackBackup(
  zipPath: string,
  staging: string,
  o: { manifestOnly?: boolean; made?: boolean } = {}
): Promise<BackupManifest> {
  // `made`: the caller created the (empty) folder itself.
  if (!o.manifestOnly && !o.made) await mkdir(staging, { recursive: false })
  let manifest: BackupManifest | null = null
  let failed: Error | null = null
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = (fn: () => Promise<unknown>): void => {
    queue = queue.then(fn).catch((e: unknown) => {
      failed ??= e as Error
    })
  }
  let total = 0
  /** Files started and finished (a truncated backup leaves some unfinished). */
  let started = 0
  let finished = 0
  /** What each unpacked file held (checked against contents.json at the end). */
  const got = new Map<string, { bytes: number; sha256: string }>()
  let listed: ContentsEntry[] | null = null
  const unzip = new Unzip((file) => {
    const name = file.name
    if (name.endsWith('/')) return // a folder entry
    if (!allowedEntry(name)) {
      failed ??= new BackupError(
        `This backup has a file the app doesn’t restore: ${name.slice(0, 80)}`
      )
      return
    }
    const isManifest = name === MANIFEST
    const isContents = name === CONTENTS
    // Read whole into memory: only these two small lists, never compressed
    // (so they can't expand inside the decompressor).
    const buffered = isManifest || isContents
    if (o.manifestOnly && !isManifest) return
    if (buffered && file.compression !== 0) {
      failed ??= new BackupError('This backup is incomplete or damaged, so nothing was changed.')
      return
    }
    const target = resolve(staging, ...name.split('/'))
    if (!buffered && !isInside(target, staging)) {
      failed ??= new BackupError('This backup has a file outside its own folders')
      return
    }
    // Sizes checked before anything is kept: a manifest is small, and no
    // file is bigger than a whole backup may be.
    const limit = isManifest
      ? MAX_MANIFEST_BYTES
      : isContents
        ? MAX_CONTENTS_BYTES
        : MAX_BACKUP_BYTES
    if (file.originalSize !== undefined && file.originalSize > limit) {
      failed ??= new BackupError('This backup has a file bigger than the app expects')
      return
    }
    let fileBytes = 0
    let at = 0
    if (!buffered) started++
    const hash = createHash('sha256')
    const chunks: Uint8Array[] = []
    let handle: Awaited<ReturnType<typeof open>> | null = null
    if (!buffered)
      enqueue(async () => {
        await mkdir(dirname(target), { recursive: true })
        handle = await open(target, 'wx')
      })
    file.ondata = (err, data, final) => {
      if (err) {
        failed ??= err
        return
      }
      total += data.length
      fileBytes += data.length
      if (total > MAX_BACKUP_BYTES * 2 || fileBytes > limit) {
        failed ??= new BackupError('This backup unpacks to more than the app expects')
        return
      }
      if (!buffered) {
        hash.update(data)
        if (final) {
          finished++
          got.set(name, { bytes: fileBytes, sha256: hash.digest('hex') })
        }
      }
      if (buffered) {
        chunks.push(data)
        if (final) {
          try {
            const whole = Buffer.concat(chunks)
            const text = whole.toString('utf8')
            if (isManifest) {
              manifest = parseManifest(text)
              got.set(name, {
                bytes: whole.length,
                sha256: createHash('sha256').update(whole).digest('hex')
              })
            } else listed = parseContents(text)
          } catch (e) {
            failed ??= e as Error
          }
        }
        return
      }
      const pos = at
      at += data.length
      enqueue(async () => {
        // Every byte reaches the staged file (a write may take fewer than
        // asked), so the size and SHA-256 checked below are the file's own.
        if (data.length) await writeFully(handle!, Buffer.from(data), data.length, pos)
        if (final) await handle!.close()
      })
    }
    file.start()
  })
  unzip.register(UnzipInflate)
  unzip.register(UnzipPassThrough)
  const damaged = (): BackupError =>
    new BackupError('This backup is incomplete or damaged, so nothing was changed.')
  for await (const chunk of createReadStream(zipPath, { highWaterMark: 64 * 1024 })) {
    try {
      unzip.push(chunk as Uint8Array)
    } catch {
      failed ??= damaged()
    }
    await queue
    if (failed) break
    if (o.manifestOnly && manifest) break
  }
  if (!failed && !o.manifestOnly)
    try {
      unzip.push(new Uint8Array(0), true)
    } catch {
      failed ??= damaged()
    }
  await queue
  if (failed) throw failed
  if (!manifest) throw new BackupError('This isn’t an Image Studio backup (it has no manifest).')
  if (!o.manifestOnly) {
    // Whole and unchanged, or refused: every file finished, and each one is
    // exactly the size and SHA-256 the backup listed when it was made (a
    // damaged or cut-short backup would otherwise replace your records).
    const list = listed as ContentsEntry[] | null
    const incomplete = (): BackupError =>
      new BackupError('This backup is incomplete or damaged, so nothing was changed.')
    if (finished !== started || !list || list.length !== got.size || !got.has(MANIFEST))
      throw incomplete()
    // One to one: no name listed twice (which would let another go unchecked).
    if (new Set(list.map((e) => e.name)).size !== list.length) throw incomplete()
    for (const e of list) {
      const g = got.get(e.name)
      if (!g || g.bytes !== e.bytes || g.sha256 !== e.sha256) throw incomplete()
    }
  }
  return manifest
}

export function parseContents(text: string): ContentsEntry[] {
  let v: { files?: unknown }
  try {
    v = JSON.parse(text) as { files?: unknown }
  } catch {
    throw new BackupError('This backup is incomplete or damaged, so nothing was changed.')
  }
  if (!Array.isArray(v.files))
    throw new BackupError('This backup is incomplete or damaged, so nothing was changed.')
  return v.files.filter(
    (f): f is ContentsEntry =>
      !!f &&
      typeof (f as ContentsEntry).name === 'string' &&
      typeof (f as ContentsEntry).bytes === 'number' &&
      /^[0-9a-f]{64}$/.test(String((f as ContentsEntry).sha256))
  )
}

export function parseManifest(text: string): BackupManifest {
  let m: Partial<BackupManifest>
  try {
    m = JSON.parse(text) as Partial<BackupManifest>
  } catch {
    throw new BackupError('This backup’s manifest can’t be read.')
  }
  if (m.app !== 'Image Studio') throw new BackupError('This isn’t an Image Studio backup.')
  if (m.format !== BACKUP_FORMAT)
    throw new BackupError('This backup was made by a newer version of the app. Update first.')
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0
  return {
    app: 'Image Studio',
    format: BACKUP_FORMAT,
    appVersion: typeof m.appVersion === 'string' ? m.appVersion.slice(0, 40) : 'unknown',
    createdAt: num(m.createdAt),
    libraryRoot: typeof m.libraryRoot === 'string' ? m.libraryRoot : null,
    files: num(m.files),
    bytes: num(m.bytes),
    libraryFiles: num(m.libraryFiles),
    libraryBytes: num(m.libraryBytes)
  }
}

export interface ImportNote {
  staging: string
  /** Where the current records go (a new folder beside the data folder). */
  keepAs: string
  manifest: BackupManifest
  /** Steps finished (a start cut short goes on from the next one). */
  done?: ('aside' | 'in' | 'library')[]
  /** This PC's library folder, chosen before anything moved (a start cut short keeps it). */
  libraryDir?: string
  /** The backup's settings had phone access on (it was turned off). */
  phoneWasOn?: boolean
  /** Library images already moved (path in the backup → where it went), saved as each one goes. */
  libraryMoves?: Record<string, string>
}

/** A file written whole or not at all (a temp name, then renamed over). */
async function writeWhole(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, text)
  await rename(tmp, path)
}

/** A free name for a restored file whose sidecar name (`<stem>.json`) is free too. */
async function freePair(stem: string, ext: string): Promise<string> {
  const taken = async (p: string): Promise<boolean> => !!(await stat(p).catch(() => null))
  for (let n = 1; n < 1000; n++) {
    const s = n === 1 ? stem : `${stem} (${n})`
    if (await taken(s + ext)) continue
    if (ext.toLowerCase() !== '.json' && (await taken(`${s}.json`))) continue
    return s + ext
  }
  throw new Error('No free name for a restored file')
}

/** A dated folder name beside the data folder that isn't taken. */
export async function freeFolder(base: string): Promise<string> {
  for (let n = 1; n < 1000; n++) {
    const p = n === 1 ? base : `${base} (${n})`
    if (!(await stat(p).catch(() => null))) return p
  }
  throw new Error('No free folder name')
}

/** Step 1 (the app running): unpack into staging and leave the note; the app then restarts. */
export async function prepareImport(o: {
  zipPath: string
  dataDir: string
  /** This PC's library folder now (where any library images go). */
  libraryDir?: string
  now?: number
}): Promise<ImportNote> {
  const stamp = new Date(o.now ?? Date.now()).toISOString().slice(0, 10)
  const staging = await freeFolder(`${o.dataDir}-import-staging`)
  // Created here, new (it fails if anything took the name in the meantime):
  // only a folder this call made is ever cleaned up.
  await mkdir(staging, { recursive: false })
  let manifest: BackupManifest
  try {
    manifest = await unpackBackup(o.zipPath, staging, { made: true })
    await checkStaged(staging)
  } catch (err) {
    await removeOwnFolder(staging)
    throw err
  }
  const keepAs = await freeFolder(`${o.dataDir}-before-import-${stamp}`)
  const note: ImportNote = {
    staging,
    keepAs,
    manifest,
    ...(o.libraryDir ? { libraryDir: o.libraryDir } : {})
  }
  await writeFile(join(o.dataDir, IMPORT_NOTE), JSON.stringify(note, null, 2), { flag: 'wx' })
  return note
}

/**
 * The backup's records, checked while they're still in staging (nothing of
 * yours has moved yet): its settings must be a version this app knows, and
 * every JSON record file must read.
 */
async function checkStaged(staging: string): Promise<void> {
  const unreadable = (rel: string): BackupError =>
    new BackupError(
      `This backup’s ${rel.split(sep).join('/')} can’t be read, so nothing was changed.`
    )
  // Each item is what the app expects there: a file, or a folder (links never).
  for (const item of BACKUP_ITEMS) {
    const st = await lstat(join(staging, item)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null
      throw unreadable(item)
    })
    if (st && !(isFileItem(item) ? st.isFile() : st.isDirectory())) throw unreadable(item)
  }
  // Not there: undefined. There but unreadable (or not JSON): refused.
  const read = async (rel: string): Promise<unknown> => {
    let raw: string
    try {
      raw = await readFile(join(staging, rel), 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw unreadable(rel)
    }
    try {
      return JSON.parse(raw)
    } catch {
      throw unreadable(rel)
    }
  }
  const settings = (await read('settings.json')) as { schemaVersion?: unknown } | undefined
  if (settings !== undefined) {
    const v = settings && typeof settings === 'object' ? settings.schemaVersion : undefined
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1)
      throw new BackupError('This backup’s settings can’t be read, so nothing was changed.')
    if (v > SETTINGS_VERSION)
      throw new BackupError(
        'This backup was made by a newer version of the app (its settings are newer). Update first.'
      )
  }
  const db = await readdir(join(staging, 'db'), { withFileTypes: true }).catch(
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return []
      throw unreadable('db')
    }
  )
  for (const e of db) {
    const rel = join('db', e.name)
    if (/[.](json|ndjson)$/i.test(e.name) && !e.isFile()) throw unreadable(rel)
    if (e.name.endsWith('.json')) await read(rel)
  }
  await read('trash.json')
}

/** A folder the app made itself, removed (staging only: its own files, then the folder). */
async function removeOwnFolder(dir: string): Promise<void> {
  const { rm } = await import('node:fs/promises')
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}

/**
 * Step 2 (the next start, before anything is opened): the current records
 * move into `keepAs`, the backup's move in, library images are written into
 * the library folder (never over a file), and the restored records are
 * pointed at them. Returns what it did, or null when there's no import.
 */
export async function applyPendingImport(
  dataDir: string,
  fallbackLibraryDir: string,
  log: (m: string) => void
): Promise<{
  keptAs: string
  libraryRestored: number
  libraryRenamed: number
  /** Left in staging: their place in the library is a link leading out of it. */
  libraryLeft: number
  /** Phone access was on in the backup's settings, and is off now. */
  phoneTurnedOff: boolean
} | null> {
  const notePath = join(dataDir, IMPORT_NOTE)
  const raw = await readFile(notePath, 'utf8').catch(() => null)
  if (raw === null) return null
  const note = JSON.parse(raw) as ImportNote
  // The library folder chosen when you confirmed (not the restored settings').
  const libraryDir = note.libraryDir ?? fallbackLibraryDir
  // Only the app's own folders beside the data folder.
  const parent = dirname(dataDir)
  const ok = (p: string): boolean =>
    dirname(p) === parent && basename(p).startsWith(`${basename(dataDir)}-`)
  if (!ok(note.staging) || !ok(note.keepAs)) {
    log('An import note pointed outside the app’s folders; it was ignored')
    await rename(notePath, `${notePath}.ignored`).catch(() => undefined)
    return null
  }
  const done = new Set(note.done ?? [])
  const moved = new Map<string, string>(Object.entries(note.libraryMoves ?? {}))
  // Where each library file went: one line added per file (never the whole
  // list written again, which for a big library would be gigabytes).
  const movesPath = join(note.staging, MOVES)
  // Not there: nothing moved yet. There but unreadable: the import stops
  // here (tried again at the next start), never going on without it.
  const movesText = await readFile(movesPath, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return ''
    throw err
  })
  for (const line of movesText.split('\n')) {
    try {
      const m = JSON.parse(line) as { k?: unknown; to?: unknown }
      if (typeof m.k === 'string' && typeof m.to === 'string') moved.set(m.k, m.to)
    } catch {
      // empty, or a line cut short
    }
  }
  // A last line cut short is ended, so the next one added stays its own line.
  if (movesText && !movesText.endsWith('\n')) await appendFile(movesPath, '\n')
  // Each line is on the disk (synced) before its file moves: after a power
  // cut, a moved file's new place is always known.
  const noteMove = async (key: string, dest: string): Promise<void> => {
    const h = await open(movesPath, 'a')
    try {
      await h.appendFile(JSON.stringify({ k: key, to: dest }) + '\n')
      await h.sync()
    } finally {
      await h.close()
    }
  }
  const save = (): Promise<void> =>
    writeWhole(notePath, JSON.stringify({ ...note, done: [...done] }, null, 2))
  const step = async (name: 'aside' | 'in' | 'library'): Promise<void> => {
    done.add(name)
    await save()
  }
  // 1. The current records move aside (nothing deleted).
  if (!done.has('aside')) {
    await mkdir(note.keepAs, { recursive: true })
    for (const item of BACKUP_ITEMS) {
      const from = join(dataDir, item)
      const to = join(note.keepAs, item)
      if ((await stat(from).catch(() => null)) && !(await stat(to).catch(() => null)))
        await rename(from, to)
    }
    await step('aside')
  }
  // 2. The backup's records move in.
  if (!done.has('in')) {
    for (const item of BACKUP_ITEMS) {
      const from = join(note.staging, item)
      const to = join(dataDir, item)
      if ((await stat(from).catch(() => null)) && !(await stat(to).catch(() => null)))
        await rename(from, to)
    }
    // What this PC spent, and its paid jobs still open, stay counted: an
    // older backup's records never make the daily cap or a budget forget them.
    // Phone access starts off after an import, whatever the backup's
    // settings say (you turn it on again yourself, on this PC).
    if (await phoneOff(join(dataDir, SETTINGS))) note.phoneWasOn = true
    await keepRows(
      join(note.keepAs, 'db', 'spend.ndjson'),
      join(dataDir, 'db', 'spend.ndjson'),
      false
    )
    await keepRows(join(note.keepAs, 'db', 'jobs.ndjson'), join(dataDir, 'db', 'jobs.ndjson'), true)
    await step('in')
  }
  // 3. Library images: into the current library folder, never over a file.
  let libraryRestored = 0
  let libraryRenamed = 0
  let libraryLeft = 0
  const libStaging = join(note.staging, 'library')
  if (!done.has('library') && (await stat(libStaging).catch(() => null))) {
    const files: FileItem[] = []
    await walk(libStaging, '', files)
    // Images first: a sidecar then follows its image's new name (never
    // "fox (restored).png" with its sidecar left as fox.json by another image).
    const isJson = (n: string): boolean => /\.json$/i.test(n)
    files.sort((a, b) => Number(isJson(a.name)) - Number(isJson(b.name)))
    const noExt = (p: string): string => p.slice(0, p.length - extname(p).length)
    const stemKey = (p: string): string => noExt(p).toLowerCase()
    // Where each image went, by its place in the backup without the
    // extension. Built from the note, so a start cut short between an image
    // and its sidecar still gives the sidecar its image's name.
    const imageWent = new Map<string, string>()
    const went = async (key: string, dest: string): Promise<void> => {
      moved.set(key, dest)
      if (!isJson(key)) imageWent.set(stemKey(key), noExt(dest))
      await noteMove(key, dest)
    }
    for (const [k, dest] of moved) if (!isJson(k)) imageWent.set(stemKey(k), noExt(dest))
    // Inside the library for real: a subfolder that's a link (a junction) to
    // somewhere else is never written through. Such a file stays in staging.
    const inLibrary = async (dest: string): Promise<boolean> => {
      try {
        await assertRealInside(dest, [libraryDir])
        return true
      } catch (err) {
        if (!(err instanceof UnsafeWriteError)) throw err
        libraryLeft++
        return false
      }
    }
    for (const f of files) {
      const rel = f.name.split('/')
      const key = rel.join(sep)
      // Noted before a start was cut short: still here means not moved yet,
      // so it goes to the place noted (unless something is there already).
      const noted = moved.get(key)
      if (noted) {
        if (!(await inLibrary(noted))) continue
        const there = await stat(noted).catch(() => null)
        // Moved whole before the cut (the staged copy is the app's own): done.
        if (there && (await sameContent(f.path, noted))) continue
        // A partial copy or someone else's file there: never used (and left
        // as it is); the staged image goes to a new name, noted first.
        let dest = noted
        if (there) {
          dest = await freePair(noExt(noted), extname(noted))
          await went(key, dest)
        }
        await mkdir(dirname(dest), { recursive: true })
        await moveNoOverwrite(f.path, dest)
        libraryRestored++
        continue
      }
      // A sidecar goes beside its image, under the name the image got.
      const pair = isJson(key) ? imageWent.get(stemKey(key)) : undefined
      let to = pair ? `${pair}.json` : join(libraryDir, ...rel)
      if (!(await inLibrary(to))) continue
      const there = await stat(to).catch(() => null)
      if (there && there.size === f.size && (await sameContent(f.path, to))) {
        await went(key, to) // the same file is already there
        continue
      }
      if (there) {
        // A name free for the image and for its sidecar, so the two stay a pair.
        to = await freePair(`${noExt(to)} (restored)`, extname(to))
        libraryRenamed++
      }
      await mkdir(dirname(to), { recursive: true })
      // Its new place is noted before the move: a start cut short in between
      // finds it at one place or the other, never with a lost "(restored)" name.
      await went(key, to)
      await moveNoOverwrite(f.path, to)
      libraryRestored++
    }
  }
  // Uploads (images and audio files you added) point at the data folder they
  // were backed up from: at this one now (another Windows profile, say). Only
  // upload records (by their type), only the app's own uploads\<id>.<ext>
  // names, and a path already here is left; library images never change here.
  await remapUploads(dataDir)
  // 4. The restored records point at the restored images (and the current
  //    library folder stays the one in Settings).
  if (note.manifest.libraryRoot) {
    const oldRoot = note.manifest.libraryRoot
    const remap = (v: string): string => {
      if (!isInside(v, oldRoot) && resolve(v).toLowerCase() !== resolve(oldRoot).toLowerCase())
        return v
      const rel = relative(oldRoot, v)
      return moved.get(rel) ?? join(libraryDir, rel)
    }
    for (const f of [join('db', 'assets.json'), 'trash.json'])
      await rewriteStrings(join(dataDir, f), remap)
    await keepLibraryFolder(join(dataDir, 'settings.json'), libraryDir)
  }
  // The library step counts as done only once the records point at it.
  if (!done.has('library')) await step('library')
  // 5. Done: the note goes with the earlier data, and the staging folder
  //    (the app's own unpacked copy: only files already in the library are
  //    left in it) is removed.
  await rename(notePath, join(note.keepAs, IMPORT_NOTE))
  if (libraryLeft)
    log(
      `${libraryLeft} restored library file(s) would have gone through a link out of the library folder; they were left in ${basename(note.staging)} beside the data folder`
    )
  else await removeOwnFolder(note.staging)
  log(
    `Imported a backup from ${new Date(note.manifest.createdAt).toISOString()}; the earlier data is kept beside the data folder`
  )
  return {
    keptAs: note.keepAs,
    libraryRestored,
    libraryRenamed,
    libraryLeft,
    phoneTurnedOff: !!note.phoneWasOn
  }
}

/**
 * The spending record and the paid-jobs journal: this PC's rows are added to
 * the backup's (a row both have is there once). Spend is counted once per
 * request; the journal keeps each job's most recently updated row.
 */
async function keepRows(current: string, restored: string, jobs: boolean): Promise<void> {
  const lines = async (p: string): Promise<string[]> => {
    try {
      return (await readFile(p, 'utf8')).split('\n').filter((l) => l.trim())
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
  }
  const mine = await lines(current)
  if (!mine.length) return
  const theirs = await lines(restored)
  const have = new Set(theirs)
  const add = mine.filter((l) => !have.has(l))
  if (!add.length) return
  let out = [...theirs, ...add]
  if (jobs) {
    // One row per job: the one updated last, whichever side has it (the
    // journal reads a job's last row, so order alone could bring back an
    // older state). A tie goes to the later row, with each journal's own
    // order kept: every row of this PC's is looked at, after the backup's.
    out = [...theirs, ...mine]
    const newest = new Map<string, { line: string; at: number }>()
    const other: string[] = []
    for (const line of out) {
      let j: { id?: unknown; updatedAt?: unknown } | undefined
      try {
        j = (JSON.parse(line) as { j?: { id?: unknown; updatedAt?: unknown } }).j
      } catch {
        continue // a torn line
      }
      if (typeof j?.id !== 'string') {
        other.push(line)
        continue
      }
      const at = typeof j.updatedAt === 'number' ? j.updatedAt : 0
      const had = newest.get(j.id)
      if (!had || at >= had.at) newest.set(j.id, { line, at })
    }
    out = [...other, ...[...newest.values()].map((v) => v.line)]
  }
  await mkdir(dirname(restored), { recursive: true })
  await writeWhole(restored, out.join('\n') + '\n')
}

/**
 * Upload records (`source: 'upload'`) in the restored records and the Trash
 * pointed at this data folder's uploads (a trashed one's file too).
 */
async function remapUploads(dataDir: string): Promise<void> {
  const here = (p: unknown): string | null => {
    if (typeof p !== 'string') return null
    const m = /[\\/]uploads[\\/]([0-9a-f-]{36}\.[a-z0-9]{2,5})$/i.exec(p)
    return m && !isInside(p, dataDir) ? join(dataDir, 'uploads', m[1]) : null
  }
  type Rec = { source?: unknown; path?: unknown }
  const upload = (r: unknown): r is Rec =>
    !!r && typeof r === 'object' && (r as Rec).source === 'upload'
  const edit = async (file: string, fix: (j: { items?: unknown[] }) => void): Promise<void> => {
    const raw = await readFile(file, 'utf8').catch(() => null)
    if (raw === null) return
    const j = JSON.parse(raw) as { items?: unknown[] }
    fix(j)
    await writeWhole(file, JSON.stringify(j, null, 2))
  }
  await edit(join(dataDir, 'db', 'assets.json'), (j) => {
    for (const a of j.items ?? []) {
      if (!upload(a)) continue
      const p = here(a.path)
      if (p) a.path = p
    }
  })
  await edit(join(dataDir, 'trash.json'), (j) => {
    for (const raw of j.items ?? []) {
      const it = raw as {
        entries?: { kind?: string; record?: unknown }[]
        files?: { from?: string }[]
      }
      const moved = new Map<string, string>()
      for (const e of it.entries ?? []) {
        const r = e.record
        const p = e.kind === 'image' && upload(r) ? here(r.path) : null
        if (p && upload(r)) {
          moved.set(r.path as string, p)
          r.path = p
        }
      }
      for (const f of it.files ?? []) {
        const p = f.from ? moved.get(f.from) : undefined
        if (p) f.from = p
      }
    }
  })
}

/** Every string value in a JSON file that is a path, passed through `remap`. */
async function rewriteStrings(path: string, remap: (v: string) => string): Promise<void> {
  const raw = await readFile(path, 'utf8').catch(() => null)
  if (raw === null) return
  const walkJson = (v: unknown): unknown => {
    if (typeof v === 'string') return /^[A-Za-z]:[\\/]|^\\\\/.test(v) ? remap(v) : v
    if (Array.isArray(v)) return v.map(walkJson)
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walkJson(x)]))
    return v
  }
  await writeWhole(path, JSON.stringify(walkJson(JSON.parse(raw)), null, 2))
}

/** The restored settings have phone access off. True when the backup's had it on. */
async function phoneOff(path: string): Promise<boolean> {
  const raw = await readFile(path, 'utf8').catch(() => null)
  if (raw === null) return false
  const s = JSON.parse(raw) as { phone?: { enabled?: boolean } }
  if (!s.phone?.enabled) return false
  s.phone.enabled = false
  await writeWhole(path, JSON.stringify(s, null, 2))
  return true
}

/** The restored settings keep the library folder this PC uses. */
async function keepLibraryFolder(path: string, libraryDir: string): Promise<void> {
  const raw = await readFile(path, 'utf8').catch(() => null)
  if (raw === null) return
  const s = JSON.parse(raw) as { library?: { folder?: string | null } }
  if (s.library) s.library.folder = libraryDir
  await writeWhole(path, JSON.stringify(s, null, 2))
}
