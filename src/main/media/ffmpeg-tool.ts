// ffmpeg for conversions (Phase 7): the app's pinned LGPL build, downloaded
// once when you agree (Settings → Video & animation → Get ffmpeg…), or an
// ffmpeg.exe you already have ("Use my own ffmpeg.exe…"). Nothing is ever
// downloaded by itself or again without asking.
//
// The download: only the pinned URL on github.com and the signed address it
// redirects to on release-assets.githubusercontent.com (the network guard
// allows exactly those, only while this install runs); no key or cookie; the
// size and SHA-256 are checked before anything is unpacked; only ffmpeg.exe,
// its DLLs and the license are unpacked (by their file names, so nothing in
// the zip can choose where a file goes); then the build is run once
// (`-version`, `-encoders`) to check it's the pinned LGPL one. It goes in
// %APPDATA%\ImageStudio\tools\ffmpeg\<version>\. Removing it (after you
// confirm) deletes only that folder; "your own" ffmpeg.exe is only forgotten,
// never touched.

import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { unzip } from 'fflate'
import { TOOLKIT_FILTERS, type FfmpegStatus } from '@shared/ffmpeg'
import { JsonStore } from '../core/json-store'
import { log } from '../core/logger'
import { FFMPEG_PIN, type FfmpegPin } from '@shared/ffmpeg-pin'
import { parseFacts, parseFilters, runFfmpeg, type FfmpegExe, type FfmpegFacts } from './ffmpeg-run'

interface Saved {
  source?: 'download' | 'own'
  /** For 'own': the exe you picked. For 'download': inside the tools folder. */
  path?: string
  /** For 'download': its folder (tools\ffmpeg\<pinned version>), the only thing Remove deletes. */
  home?: string
  version?: string
  license?: string
  encoders?: FfmpegFacts['encoders']
  filters?: string[]
  /** The filter names `filters` was checked for (a list from an older app is not used). */
  filtersFor?: string
  checkedAt?: number
}

const FILTERS_FOR = TOOLKIT_FILTERS.join(',')

/** The filters to keep, with the names they were checked for. */
const keptFilters = (f: FfmpegFacts): Pick<Saved, 'filters' | 'filtersFor'> =>
  f.filters ? { filters: f.filters, filtersFor: FILTERS_FOR } : {}

/** While an install runs: the one URL (and redirect hosts) the network guard lets through. */
export interface ToolDownload {
  url: string
  redirectHosts: readonly string[]
}

export interface FfmpegToolDeps {
  dataDir: string
  /** Allow the pinned download for this install only (returns the undo). */
  allowDownload: (d: ToolDownload) => () => void
  /** Tests: another fetch (the app's is the guarded global one). */
  fetchFn?: typeof fetch
  now?: () => number
  /** Tests: another pin (a local fake server, a small zip). */
  pin?: FfmpegPin
  /** Tests: how to run an ffmpeg.exe found at a path (the fake script). Default: the file itself. */
  runAs?: (path: string) => FfmpegExe
  /** Fixtures mode and tests: the fake ffmpeg, never a download. */
  fixtures?: { exe: FfmpegExe; path: string }
}

export class FfmpegError extends Error {}

const ZIP_ENTRY = /^[^/\\]+\/(bin\/[\w.+-]+\.(?:exe|dll)|LICENSE\.txt)$/i

export class FfmpegTool {
  private readonly store: JsonStore<Saved>
  private readonly pin: FfmpegPin
  private installing: AbortController | null = null
  private progress: FfmpegStatus['progress']
  private problem: string | undefined
  private checked: Promise<void> | null = null
  private listeners = new Set<() => void>()

  constructor(private readonly d: FfmpegToolDeps) {
    this.pin = d.pin ?? FFMPEG_PIN
    this.store = new JsonStore<Saved>(join(this.dir, 'ffmpeg.json'), [d.dataDir], () => ({}))
  }

  private runAs(path: string): FfmpegExe {
    return this.d.runAs ? this.d.runAs(path) : { file: path }
  }

  private get dir(): string {
    return join(this.d.dataDir, 'tools')
  }

  private now(): number {
    return (this.d.now ?? Date.now)()
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private changed(): void {
    for (const l of this.listeners) l()
  }

  async load(): Promise<void> {
    await this.store.load()
  }

  status(): FfmpegStatus {
    const s = this.store.value
    const pinned = {
      version: this.pin.version,
      bytes: this.pin.bytes,
      sha256: this.pin.sha256,
      host: new URL(this.pin.url).host,
      redirectHost: this.pin.redirectHosts[0] ?? '',
      license: this.pin.license,
      sourceUrl: this.pin.sourceUrl,
      buildUrl: this.pin.buildUrl,
      licenseUrl: this.pin.licenseUrl
    }
    if (this.d.fixtures)
      return {
        state: 'ready',
        source: 'fixtures',
        path: this.d.fixtures.path,
        version: this.pin.version,
        license: 'LGPL-3.0',
        encoders: {
          gif: true,
          webp: true,
          h264: true,
          vp9: true,
          av1: true,
          aac: true,
          opus: true
        },
        pinned
      }
    if (this.installing)
      return { state: 'installing', ...(this.progress ? { progress: this.progress } : {}), pinned }
    if (!s.source || !s.path)
      return { state: 'none', ...(this.problem ? { problem: this.problem } : {}), pinned }
    return {
      state: this.problem ? 'broken' : 'ready',
      source: s.source,
      path: s.path,
      ...(s.version ? { version: s.version } : {}),
      ...(s.license ? { license: s.license } : {}),
      ...(s.encoders ? { encoders: s.encoders } : {}),
      // A list checked by an older app (fewer filter names) isn't known: every step is tried.
      ...(s.filters && s.filtersFor === FILTERS_FOR ? { filters: s.filters } : {}),
      ...(s.checkedAt ? { checkedAt: s.checkedAt } : {}),
      ...(this.problem ? { problem: this.problem } : {}),
      pinned
    }
  }

  /** How to run it, or null when there's none that works. Checks it once per start. */
  async exe(): Promise<FfmpegExe | null> {
    if (this.d.fixtures) return this.d.fixtures.exe
    const s = this.store.value
    if (!s.path || !s.source) return null
    this.checked ??= this.check().then(() => undefined)
    await this.checked
    return this.problem ? null : this.runAs(s.path)
  }

  /** Run it once (-version, -encoders) and keep what it says. */
  async check(): Promise<FfmpegStatus> {
    const s = this.store.value
    if (this.d.fixtures || !s.path) return this.status()
    try {
      const facts = await this.facts(this.runAs(s.path))
      if (s.source === 'download' && !facts.version.startsWith(this.pin.version))
        throw new FfmpegError(
          `It reports version ${facts.version}, not the app’s ${this.pin.version}.`
        )
      this.store.set({
        ...s,
        version: facts.version,
        license: facts.license,
        encoders: facts.encoders,
        ...keptFilters(facts),
        checkedAt: this.now()
      })
      await this.store.flush()
      this.problem = undefined
    } catch (err) {
      this.problem = `ffmpeg didn’t run: ${(err as Error).message}${
        s.source === 'download' ? '' : ' Pick it again, or use the app’s download.'
      }`
    }
    this.changed()
    return this.status()
  }

  /** Its version and encoders (two short runs). `signal`: Stop ends them at once. */
  private async facts(exe: FfmpegExe, signal?: AbortSignal): Promise<FfmpegFacts> {
    const cwd = this.dir
    await mkdir(cwd, { recursive: true })
    const run = async (args: string[]) => {
      const r = await runFfmpeg(exe, args, {
        cwd,
        timeoutMs: 20_000,
        ...(signal ? { signal } : {})
      })
      if (r.cancelled || signal?.aborted) throw new FfmpegError('Stopped.')
      return r
    }
    const v = await run(['-hide_banner', '-version'])
    if (v.code !== 0) throw new FfmpegError(firstLine(v.stderr) || 'it exited with an error.')
    const e = await run(['-hide_banner', '-encoders'])
    const facts = parseFacts(v.stdout, e.stdout)
    if (!facts) throw new FfmpegError('it isn’t ffmpeg (its version line is missing).')
    // The toolkit's filters (Phase 7b): a build without one hides that step.
    // No answer: not known, so every step is tried.
    const f = await run(['-hide_banner', '-filters']).catch(() => null)
    if (f?.code === 0) facts.filters = parseFilters(f.stdout)
    return facts
  }

  /** "Use my own ffmpeg.exe…": an exe you picked (run once to check it; never changed or moved). */
  async useOwn(path: string): Promise<FfmpegStatus> {
    if (this.d.fixtures) return this.status()
    if (!isAbsolute(path) || !/\.exe$/i.test(path)) throw new FfmpegError('Pick ffmpeg.exe.')
    const st = await stat(path).catch(() => null)
    if (!st?.isFile()) throw new FfmpegError('That file isn’t there.')
    const facts = await this.facts(this.runAs(path))
    this.problem = undefined
    this.store.set({
      source: 'own',
      path,
      version: facts.version,
      license: facts.license,
      encoders: facts.encoders,
      ...keptFilters(facts),
      checkedAt: this.now()
    })
    await this.store.flush()
    this.checked = Promise.resolve()
    this.changed()
    return this.status()
  }

  /**
   * Forget it: the app's download is deleted (only its own folder under
   * tools\ffmpeg; the window asks first); your own ffmpeg.exe is never touched.
   */
  async remove(): Promise<FfmpegStatus> {
    if (this.d.fixtures) return this.status()
    const s = this.store.value
    const tools = join(this.dir, 'ffmpeg')
    if (s.source === 'download' && s.home && dirname(s.home) === tools) {
      await rm(s.home, { recursive: true, force: true })
      log.info(`Removed the app’s ffmpeg (${s.version ?? ''})`)
    }
    this.store.set({})
    await this.store.flush()
    this.problem = undefined
    this.checked = null
    this.changed()
    return this.status()
  }

  cancel(): void {
    this.installing?.abort()
  }

  /** Download, check and unpack the pinned build (after you agreed in the window). */
  async install(): Promise<FfmpegStatus> {
    if (this.d.fixtures) return this.status()
    if (this.installing) throw new FfmpegError('ffmpeg is already being set up.')
    const abort = new AbortController()
    this.installing = abort
    this.problem = undefined
    const work = join(this.dir, 'ffmpeg', `.install-${randomUUID()}`)
    const final = join(this.dir, 'ffmpeg', safeVersion(this.pin.version))
    const undo = this.d.allowDownload({ url: this.pin.url, redirectHosts: this.pin.redirectHosts })
    const step = (s: NonNullable<FfmpegStatus['progress']>['step'], received = 0): void => {
      this.progress = { step: s, received, total: this.pin.bytes }
      this.changed()
    }
    // Stop works through every step, not only the download: before the new
    // ffmpeg is run to check it, and before it's put in place and recorded.
    const stopped = (): void => {
      if (abort.signal.aborted) throw new FfmpegError('Stopped.')
    }
    try {
      await mkdir(join(work, 'bin'), { recursive: true })
      step('download')
      const zip = join(work, 'download.zip')
      await this.download(zip, abort.signal, (n) => step('download', n))
      undo()
      step('verify', this.pin.bytes)
      // (Checked as it downloaded: the size and SHA-256 both match.)
      stopped()
      step('unpack', this.pin.bytes)
      await unpack(zip, work, abort.signal)
      await rm(zip, { force: true })
      stopped()
      step('check', this.pin.bytes)
      const exe = join(work, 'bin', 'ffmpeg.exe')
      // Stop ends these runs at once (not only after their time limit).
      const facts = await this.facts(this.runAs(exe), abort.signal)
      stopped()
      if (!facts.version.startsWith(this.pin.version))
        throw new FfmpegError(`The build reports ${facts.version}, not ${this.pin.version}.`)
      if (!facts.license.startsWith('LGPL'))
        throw new FfmpegError('The build isn’t the LGPL one, so it wasn’t kept.')
      stopped()
      if (existsSync(final)) await rm(final, { recursive: true, force: true })
      await rename(work, final)
      this.store.set({
        source: 'download',
        path: join(final, 'bin', 'ffmpeg.exe'),
        home: final,
        version: facts.version,
        license: facts.license,
        encoders: facts.encoders,
        ...keptFilters(facts),
        checkedAt: this.now()
      })
      await this.store.flush()
      this.checked = Promise.resolve()
      log.info(`ffmpeg ${facts.version} set up (${facts.license})`)
    } catch (err) {
      this.problem = abort.signal.aborted
        ? 'The download was stopped. Nothing was kept.'
        : `ffmpeg wasn’t set up: ${(err as Error).message} Nothing was kept.`
      throw new FfmpegError(this.problem)
    } finally {
      undo()
      // Only the app's own install folder: nothing else is removed.
      await rm(work, { recursive: true, force: true }).catch(() => undefined)
      this.installing = null
      this.progress = undefined
      this.changed()
    }
    return this.status()
  }

  /** The pinned URL → its one allowed redirect → the file, hashed and size-checked as it comes. */
  private async download(
    to: string,
    signal: AbortSignal,
    onBytes: (n: number) => void
  ): Promise<void> {
    const f = this.d.fetchFn ?? ((...a: Parameters<typeof fetch>) => globalThis.fetch(...a))
    let url = this.pin.url
    let res: Response | null = null
    for (let hop = 0; hop < 3; hop++) {
      res = await f(url, {
        method: 'GET',
        headers: { Accept: 'application/octet-stream', 'User-Agent': 'ImageStudio' },
        credentials: 'omit',
        redirect: 'manual',
        signal
      })
      if (res.status < 300 || res.status >= 400) break
      const next = res.headers.get('location')
      await res.body?.cancel().catch(() => undefined)
      if (!next) throw new FfmpegError('GitHub redirected without saying where.')
      const u = new URL(next, url)
      const pinned = new URL(this.pin.url)
      const sameFile = u.href === pinned.href
      const allowedHost =
        (u.protocol === 'https:' || isLoopback(pinned)) &&
        !u.username &&
        !u.password &&
        this.pin.redirectHosts.includes(u.host)
      if (!sameFile && !allowedHost)
        throw new FfmpegError(`The download redirected to ${u.host}, which the app doesn’t allow.`)
      url = u.href
      res = null
    }
    if (!res || !res.ok || !res.body)
      throw new FfmpegError(`The download failed (${res ? res.status : 'too many redirects'}).`)
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > 0 && declared !== this.pin.bytes) {
      await res.body.cancel().catch(() => undefined)
      throw new FfmpegError('The file isn’t the expected size.')
    }
    const { size, sha256 } = await saveDownload(res.body, to, this.pin.bytes, onBytes)
    if (size !== this.pin.bytes) throw new FfmpegError('The file is smaller than expected.')
    if (sha256 !== this.pin.sha256)
      throw new FfmpegError('The file’s SHA-256 doesn’t match the pinned build.')
  }
}

/**
 * Write a download to a NEW file, hashing it as it comes and stopping at
 * `maxBytes`. A write error (disk full, no permission) fails the download
 * instead of becoming an unhandled error in the app.
 */
export async function saveDownload(
  body: ReadableStream<Uint8Array>,
  to: string,
  maxBytes: number,
  onBytes: (n: number) => void = () => undefined
): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256')
  const out = createWriteStream(to, { flags: 'wx' })
  let failed: Error | null = null
  const broke = new Promise<never>((_, reject) =>
    out.once('error', (e: Error) => {
      failed = e
      reject(e)
    })
  )
  broke.catch(() => undefined)
  const saving = (): FfmpegError =>
    new FfmpegError(`The download couldn’t be saved: ${failed?.message ?? 'write error'}.`)
  const reader = body.getReader()
  let size = 0
  try {
    for (;;) {
      if (failed) throw saving()
      const { done, value } = await Promise.race([reader.read(), broke])
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new FfmpegError('The file is larger than expected.')
      hash.update(value)
      if (!out.write(value)) await Promise.race([new Promise((r) => out.once('drain', r)), broke])
      onBytes(size)
    }
    await Promise.race([new Promise<void>((r) => out.end(r)), broke])
  } catch (err) {
    await reader.cancel().catch(() => undefined)
    out.destroy()
    throw failed ? saving() : err
  }
  if (failed) throw saving()
  return { size, sha256: hash.digest('hex') }
}

function isLoopback(u: URL): boolean {
  return u.hostname === '127.0.0.1' || u.hostname === 'localhost'
}

function firstLine(s: string): string {
  return (
    s
      .split(/\r?\n/)
      .find((l) => l.trim())
      ?.trim()
      .slice(0, 200) ?? ''
  )
}

/** A version as a folder name (nothing but safe characters). */
function safeVersion(v: string): string {
  return v.replace(/[^\w.+-]/g, '_').slice(0, 80) || 'ffmpeg'
}

/** Only bin\ffmpeg.exe, bin\*.dll and LICENSE.txt, each written by its own file name. */
async function unpack(zipPath: string, work: string, signal?: AbortSignal): Promise<void> {
  const data = new Uint8Array(await readFile(zipPath))
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) =>
    unzip(
      data,
      {
        filter: (f) => {
          const m = ZIP_ENTRY.exec(f.name)
          if (!m) return false
          const name = basename(m[1]).toLowerCase()
          // ffprobe and ffplay aren't needed.
          return name === 'ffmpeg.exe' || name.endsWith('.dll') || name === 'license.txt'
        }
      },
      (err, out) => (err ? reject(err) : resolve(out))
    )
  )
  let exe = false
  for (const [name, bytes] of Object.entries(files)) {
    if (signal?.aborted) throw new FfmpegError('Stopped.')
    const m = ZIP_ENTRY.exec(name)!
    const file = basename(m[1])
    if (!/^[\w.+-]+$/.test(file)) continue
    const isLicense = /^license\.txt$/i.test(file)
    const to = isLicense ? join(work, 'LICENSE.txt') : join(work, 'bin', file)
    await writeFile(to, bytes, { flag: 'wx' })
    if (file.toLowerCase() === 'ffmpeg.exe') exe = true
  }
  if (!exe) throw new FfmpegError('The zip has no ffmpeg.exe.')
}
