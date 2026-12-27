// Conversions (Phase 7): an animation (GIF, WebP, APNG, MP4, WebM) or 2–60
// stills → GIF, animated WebP, MP4 or WebM, on this PC with ffmpeg. Free:
// nothing is sent anywhere, and no budget or cap is involved.
//
// Safe by construction: the recipe is checked (shared/recipe.ts) and built
// into a fixed argument list (media/recipe-args.ts); inputs are only the
// app's own assets (ImageStore.fileOf: inside its folders); ffmpeg writes
// a new file in a fresh folder of the app's own (convert-tmp\<job>), which
// is checked (its type from its bytes, its size) and only then saved through
// the library's never-overwrite path as a NEW image, lineage "convert". A
// crash or Cancel in the middle leaves nothing in the library; convert-tmp
// is the app's own and is emptied at start. Your images are never changed.

import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { Asset, RecipePreset } from '@shared/entities'
import { audioProblem, canEncode, hasFilter } from '@shared/ffmpeg'
import {
  audioNeedOf,
  checkRecipe,
  kindOf,
  LIMITS,
  OUTPUTS,
  RecipeError,
  type ConvertJob,
  type OutputSpec,
  type Recipe
} from '@shared/recipe'
import {
  filtersNeeded,
  nextTry,
  planInputOf,
  planOf,
  previewRecipe,
  type Plan,
  type PlanInput
} from '@shared/recipe-plan'
import { isSvgMime, sanitizeSvg, svgSize, toRender } from './svg-safe'
import {
  frameTimes,
  MAX_SVG_PIXELS,
  SVG_FRAME_PATTERN,
  type CaptionRenderer,
  type SvgFrameRenderer
} from './svg-tiles'
import { writeFileAtomic } from '../core/json-store'
import { firstReusable, oneCopyAtATime, saveCopy } from '../edits/save-copy'
import { displayName, UPLOADS_DIR } from '../edits/uploads'
import {
  AUDIO_EXTS,
  audioInfoArgs,
  parseAudioInfo,
  sniffAudio,
  type SniffedAudio
} from './audio-file'
import { log } from '../core/logger'
import { UnsafeWriteError } from '../core/safe-paths'
import { readPickedFile } from '../core/picked-file'
import { imageSize, type ImageStore } from '../chat/image-store'
import type { Database } from '../services/db'
import type { FfmpegTool } from './ffmpeg-tool'
import { runFfmpeg, type FfmpegExe } from './ffmpeg-run'
import { parseVideoInfo, videoInfoArgs, videoRecord, type VideoInfo } from './video-info'
import {
  buildArgs,
  CAPTION_IMAGE,
  captionJob,
  FRAME_PATTERN,
  looksLike,
  posterArgs,
  sniffInput,
  type InputFile,
  type SniffedInput
} from './recipe-args'

export const CONVERT_TMP = 'convert-tmp'
export const POSTERS_DIR = 'posters'
/** A conversion's working folder: its job id (randomUUID). */
const JOB_DIR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_OUTPUT = 500 * 1024 * 1024

export interface ConvertDeps {
  dataDir: string
  db: Database
  images: ImageStore
  ffmpeg: FfmpegTool
  /** Default 5 minutes. */
  timeoutMs?: number
  /** Draws SVGs (the hidden window); without it SVGs can't be converted. */
  svg?: SvgFrameRenderer
  /** Draws captions (the same window); without it captions can't be made. */
  caption?: CaptionRenderer
  now?: () => number
}

/** At most this many conversions (and previews) run at once; the rest wait. */
export const MAX_RUNNING = 2

export interface Preview {
  bytes: Uint8Array
  mime: string
}

/** An SVG's own exact shape, in CSS pixels (toRender's box; not whole numbers). */
type SvgShape = ReturnType<typeof toRender>['box']

export class ConvertService {
  private jobs = new Map<string, { job: ConvertJob; stop: AbortController }>()
  /** Older videos being read (ensureVideoFacts), so two asks read once. */
  private reading = new Map<string, Promise<void>>()
  /** Ends those reads when the app quits (close). */
  private readStop = new AbortController()
  private listeners = new Set<(j: ConvertJob) => void>()
  /** Previews: never shown as conversions, never saved. */
  private previews = new Map<string, AbortController>()
  private quiet = new Set<string>()
  private running = 0
  private waiting: (() => void)[] = []
  private runs = new Set<Promise<unknown>>()
  private closing = false

  constructor(private readonly d: ConvertDeps) {}

  private get tmp(): string {
    return join(this.d.dataDir, CONVERT_TMP)
  }

  onChange(fn: (j: ConvertJob) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(j: ConvertJob): void {
    if (this.quiet.has(j.id)) return
    for (const l of this.listeners) l({ ...j })
  }

  /** A place to run (at most MAX_RUNNING at once); the job waits, queued, until there is one. */
  private async slot(job: ConvertJob, signal: AbortSignal): Promise<() => void> {
    if (this.running >= MAX_RUNNING) {
      job.queued = true
      this.emit(job)
      await new Promise<void>((resolve, reject) => {
        const go = (): void => {
          signal.removeEventListener('abort', stop)
          resolve()
        }
        const stop = (): void => {
          this.waiting = this.waiting.filter((w) => w !== go)
          reject(new Error('Stopped.'))
        }
        this.waiting.push(go)
        signal.addEventListener('abort', stop, { once: true })
      })
      delete job.queued
      this.emit(job)
    }
    this.running++
    let done = false
    return () => {
      if (done) return
      done = true
      this.running--
      this.waiting.shift()?.()
    }
  }

  /**
   * Quitting: no new conversions; those running (and waiting) are stopped
   * (ffmpeg is killed), and their working folders removed, within `ms`. A
   * library save already under way finishes (the write guard); nothing
   * half-made is ever kept.
   */
  async close(ms = 2_000): Promise<void> {
    this.closing = true
    this.readStop.abort()
    for (const { stop } of this.jobs.values()) stop.abort()
    for (const stop of this.previews.values()) stop.abort()
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.allSettled([...this.runs]),
      new Promise((r) => (timer = setTimeout(r, ms)))
    ])
    clearTimeout(timer)
  }

  /** Track a run until it settles (quitting waits for it). */
  private track<T>(p: Promise<T>): Promise<T> {
    this.runs.add(p)
    void p.finally(() => this.runs.delete(p)).catch(() => undefined)
    return p
  }

  /**
   * convert-tmp, checked to be the app's own folder: a real folder (not a
   * link or junction), at <data folder>\convert-tmp once links above it are
   * resolved. Made first when `make`; null when it isn't there. Throws when
   * it's anything else: nothing is written or removed through it.
   */
  private async ownTmp(make: boolean): Promise<string | null> {
    if (make) await mkdir(this.tmp, { recursive: true })
    const st = await lstat(this.tmp).catch(() => null)
    if (!st) return null
    const refuse = (): never => {
      throw new UnsafeWriteError(
        `${CONVERT_TMP} in the app’s data folder isn’t the app’s own folder (it’s a link, a junction or a file), so conversions don’t use it. Remove it, and the app makes a new one.`
      )
    }
    if (st.isSymbolicLink() || !st.isDirectory()) refuse()
    const [real, data] = await Promise.all([realpath(this.tmp), realpath(this.d.dataDir)])
    if (real.toLowerCase() !== join(data, CONVERT_TMP).toLowerCase()) refuse()
    return this.tmp
  }

  /**
   * At start: what a crash left in the app's own working folder, and nothing
   * else: only real folders named like a conversion job (its id), inside a
   * convert-tmp that is the app's own (never through a link or junction).
   */
  async sweep(): Promise<number> {
    let tmp: string | null
    try {
      tmp = await this.ownTmp(false)
    } catch (err) {
      log.warn((err as Error).message)
      return 0
    }
    if (!tmp) return 0
    const entries = await readdir(tmp, { withFileTypes: true }).catch(() => [])
    let n = 0
    for (const e of entries) {
      // A link or junction is never followed (Dirent: neither a directory).
      if (!JOB_DIR.test(e.name) || !e.isDirectory() || e.isSymbolicLink()) continue
      await rm(join(tmp, e.name), { recursive: true, force: true })
      n++
    }
    if (n) log.info(`Removed ${n} unfinished conversion(s) from ${CONVERT_TMP}`)
    return n
  }

  list(): ConvertJob[] {
    return [...this.jobs.values()].map((x) => ({ ...x.job }))
  }

  cancel(id: string): void {
    this.jobs.get(id)?.stop.abort()
  }

  /** The caption step's picture for this plan, written in `dir` (none without a caption). */
  private async captionInput(
    r: Recipe,
    plan: Plan,
    dir: string,
    signal: AbortSignal
  ): Promise<InputFile | undefined> {
    const step = r.steps.find((s) => s.op === 'caption')
    if (step?.op !== 'caption') return undefined
    if (!this.d.caption) throw new Error('Captions can’t be drawn right now.')
    const job = captionJob(step, plan)
    const png = await this.d.caption.caption(job, signal)
    if (signal.aborted) throw new Error('Stopped.')
    if (sniffInput(png)?.demuxer !== 'png_pipe') throw new Error('The caption couldn’t be drawn.')
    const path = join(dir, CAPTION_IMAGE)
    await writeFile(path, png, { flag: 'wx' })
    const size = imageSize(png)
    return {
      path,
      demuxer: 'png_pipe',
      width: size?.width ?? job.frameWidth,
      height: size?.height ?? 1,
      moving: false
    }
  }

  /**
   * Videos saved without their size or length (before 0.7.1) are read with
   * ffmpeg and their records filled in, before anything is planned: the plan
   * took such a video as 1 s and 1024 × 1024, so a trim past its first
   * second was refused before the real length was ever read (review of
   * PR #20). The panel asks for this when it opens (convertPrepare).
   */
  async ensureVideoFacts(ids: readonly string[], signal?: AbortSignal): Promise<void> {
    const need = [...new Set(ids)].filter((id) => {
      const a = this.d.db.assets.get(id)
      return !!a && a.media === 'video' && !(a.width && a.height && a.durationMs)
    })
    // Never once the app is closing, or the caller has stopped (review 6 of PR #20).
    const stopped = (): boolean => this.closing || !!signal?.aborted
    if (!need.length || stopped() || this.d.ffmpeg.status().state !== 'ready') return
    const exe = await this.d.ffmpeg.exe()
    for (const id of need) {
      if (!exe || stopped()) return
      let reading = this.reading.get(id)
      if (!reading) {
        // Tracked like a conversion (quitting waits for it) and ended by quitting
        // (readStop kills its ffmpeg). Shared by every caller waiting on it.
        reading = this.track(this.readVideoFacts(exe, id)).finally(() => this.reading.delete(id))
        this.reading.set(id, reading)
      }
      // A caller's Stop ends its wait at once (the read ends on its own, or at quit).
      await (signal ? Promise.race([reading, aborted(signal)]) : reading)
    }
  }

  /**
   * The panel's images, an older video's size and length read first, and an
   * SVG's size from its file, as start() plans it (so its checks are right).
   */
  async prepareAssets(ids: readonly string[]): Promise<Asset[]> {
    await this.ensureVideoFacts(ids)
    const list = ids.map((id) => this.d.db.assets.get(id)).filter((a): a is Asset => !!a)
    return Promise.all(
      list.map(async (a) => {
        const size = svgSize((await this.svgText(a)) ?? '')
        return size ? { ...a, ...size } : a
      })
    )
  }

  /** An SVG's cleaned text, from its file (undefined: not an SVG, or it can't be read). */
  private async svgText(a: Asset | undefined): Promise<string | undefined> {
    if (!a || !isSvgMime(a.mime)) return undefined
    const file = await this.d.images.bytesOf(a.id).catch(() => null)
    return (file && sanitizeSvg(file.bytes))?.svg
  }

  /**
   * The exact shape run() draws an SVG recipe's SVG in (1.14.0), so it's
   * planned and refused at its real size: its record may have none (one saved
   * before sizes were read), or an older one, without its inches.
   */
  private async svgShape(r: Recipe): Promise<SvgShape | undefined> {
    if (kindOf(r) !== 'svg') return undefined
    const svg = await this.svgText(this.d.db.assets.get(r.inputs[0]))
    return svg === undefined ? undefined : toRender(svg).box
  }

  private async readVideoFacts(exe: FfmpegExe, id: string): Promise<void> {
    const a = this.d.db.assets.get(id)
    const f = a ? await this.d.images.fileOf(id) : null
    if (!f) return
    const sniffed = await sniffFile(f.path).catch(() => null)
    if (sniffed?.demuxer !== 'mov' && sniffed?.demuxer !== 'matroska') return
    // ffmpeg writes nothing here (-f null): the data folder is only its working folder.
    const info = await this.videoInfo(
      exe,
      f.path,
      sniffed.demuxer,
      this.d.dataDir,
      this.readStop.signal
    )
    const now = info ? this.d.db.assets.get(id) : undefined
    if (info && now) this.d.db.assets.put({ ...now, ...videoRecord(info) })
  }

  /** A video's size, length, rate and frames (null when ffmpeg can't say). */
  private async videoInfo(
    exe: FfmpegExe,
    path: string,
    demuxer: 'mov' | 'matroska',
    cwd: string,
    signal: AbortSignal
  ): Promise<VideoInfo | null> {
    const r = await runFfmpeg(exe, videoInfoArgs(path, demuxer), {
      cwd,
      timeoutMs: 60_000,
      signal
    }).catch(() => null)
    return r && r.code === 0 ? parseVideoInfo(r.stdout, r.stderr) : null
  }

  /**
   * A video a provider made (Phase 9b), once it's saved: its size, length,
   * rate and sound read with the app's ffmpeg, and a poster frame for its
   * thumbnail. Without ffmpeg nothing happens (a plain video tile). Never
   * throws.
   */
  async describeVideo(id: string): Promise<void> {
    try {
      await this.ensureVideoFacts([id])
      if (this.closing || this.d.ffmpeg.status().state !== 'ready') return
      if (await this.posterOf(id)) return
      const exe = await this.d.ffmpeg.exe()
      const f = await this.d.images.fileOf(id)
      if (!exe || !f) return
      const sniffed = await sniffFile(f.path).catch(() => null)
      if (sniffed?.demuxer !== 'mov' && sniffed?.demuxer !== 'matroska') return
      const work = join(this.tmp, `poster-${randomUUID()}`)
      await mkdir(work, { recursive: true })
      try {
        const png = join(work, 'poster.png')
        const p = await this.track(
          runFfmpeg(exe, posterArgs(f.path, png, sniffed.demuxer === 'mov' ? 'mp4' : 'webm-vp9'), {
            cwd: work,
            timeoutMs: 60_000,
            signal: this.readStop.signal
          })
        ).catch(() => null)
        const bytes = p?.code === 0 ? await readFile(png).catch(() => null) : null
        if (bytes?.byteLength) {
          await mkdir(join(this.d.dataDir, POSTERS_DIR), { recursive: true })
          await writeFileAtomic(join(this.d.dataDir, POSTERS_DIR, `${id}.png`), bytes, [
            this.d.dataDir
          ])
        }
      } finally {
        await rm(work, { recursive: true, force: true }).catch(() => undefined)
      }
    } catch (err) {
      log.warn(`Couldn’t describe video ${id}: ${(err as Error).message}`)
    }
  }

  /** A video's poster frame (its thumbnail), when the app made one. */
  async posterOf(id: string): Promise<string | null> {
    const p = join(this.d.dataDir, POSTERS_DIR, `${id}.png`)
    return (await stat(p).catch(() => null))?.isFile() ? p : null
  }

  /**
   * Check a recipe and start it; returns the job (its progress and result
   * come as changes). A recipe that can't run is refused here, with why.
   */
  async start(raw: unknown, o: { signal?: AbortSignal } = {}): Promise<ConvertJob> {
    // An older video's real size and length first: the plan checks against them.
    // Stopped meanwhile (the signal): nothing starts (review 6 of PR #20).
    const checked = checkRecipe(raw)
    await this.ensureVideoFacts(checked.inputs, o.signal)
    const shape = await this.svgShape(checked)
    if (o.signal?.aborted) throw new RecipeError('Stopped.')
    const { recipe, list, spec, plan } = this.prepare(raw, shape)
    const job: ConvertJob = {
      id: randomUUID(),
      state: 'running',
      progress: 0,
      label: spec.label,
      inputs: recipe.inputs,
      startedAt: (this.d.now ?? Date.now)(),
      // A clip's sound that won't be in the result, said up front.
      ...(plan.soundNote ? { note: plan.soundNote } : {})
    }
    const stop = new AbortController()
    this.jobs.set(job.id, { job, stop })
    this.emit(job)
    void this.track(this.run(job, recipe, list, stop.signal)).then(
      (r) => {
        const assets = r.assets ?? []
        job.state = 'done'
        job.progress = 1
        job.assetId = assets[0].id
        if (assets.length > 1) job.assetIds = assets.map((a) => a.id)
        this.emit(job)
      },
      (err: unknown) => {
        job.state = stop.signal.aborted ? 'cancelled' : 'failed'
        if (!stop.signal.aborted) job.error = (err as Error).message
        this.emit(job)
      }
    )
    return { ...job }
  }

  /**
   * A quick, small version (previewRecipe: ≤ 320 px, the first 3 s, ≤ 12 fps),
   * made like the real one but never saved: its bytes, for the window to
   * show. `id`: the window's own, to stop it (cancelPreview).
   */
  async preview(raw: unknown, id: string): Promise<Preview> {
    const checked = checkRecipe(raw)
    // Its Stop (cancelPreview, or quitting) covers reading an older video first too.
    this.previews.get(id)?.abort()
    const stop = new AbortController()
    this.previews.set(id, stop)
    let job: ConvertJob | undefined
    try {
      await this.ensureVideoFacts(checked.inputs, stop.signal)
      const shape = await this.svgShape(checked)
      if (stop.signal.aborted) throw new RecipeError('Stopped.')
      const { recipe, list, plan } = this.prepare(raw, shape)
      const p = previewRecipe(recipe, plan)
      const small = checkRecipe(p.recipe)
      job = {
        id: randomUUID(),
        state: 'running',
        progress: 0,
        label: 'Preview',
        inputs: small.inputs,
        startedAt: (this.d.now ?? Date.now)()
      }
      this.quiet.add(job.id)
      const r = await this.track(
        this.run(job, small, list, stop.signal, { limitMs: p.limitMs, preview: true })
      )
      return { bytes: r.preview!, mime: OUTPUTS[small.output.format].mime }
    } finally {
      if (job) this.quiet.delete(job.id)
      if (this.previews.get(id) === stop) this.previews.delete(id)
    }
  }

  cancelPreview(id: string): void {
    this.previews.get(id)?.abort()
  }

  /** Saved conversions (global), by name. */
  presets(): RecipePreset[] {
    return [...this.d.db.recipePresets.list()].sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * Save a conversion as a preset (no id: a new one): its recipe checked like
   * any other, kept without its images and without a trim (that belongs to
   * one clip). Deleting one moves it to the Trash (trash.ts).
   */
  savePreset(input: { id?: unknown; name?: unknown; recipe?: unknown }): RecipePreset {
    const name = (typeof input.name === 'string' ? input.name : '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80)
    if (!name) throw new RecipeError('A preset needs a name.')
    const raw = (input.recipe ?? {}) as Record<string, unknown>
    // Checked with stand-in images, as many as its kind needs.
    const n =
      raw.kind === 'join' || raw.kind === 'stack'
        ? raw.layout === 'grid'
          ? 3
          : 2
        : raw.frameMs !== undefined
          ? 2
          : 1
    const checked = checkRecipe({ ...raw, inputs: Array.from({ length: n }, (_, i) => `p-${i}`) })
    const { inputs: _inputs, ...recipe } = checked
    recipe.steps = recipe.steps.filter((x) => x.op !== 'trim')
    const old = typeof input.id === 'string' ? this.d.db.recipePresets.get(input.id) : undefined
    if (input.id !== undefined && !old) throw new RecipeError('That preset no longer exists.')
    const t = (this.d.now ?? Date.now)()
    const p: RecipePreset = {
      id: old?.id ?? randomUUID(),
      name,
      recipe,
      createdAt: old?.createdAt ?? t,
      updatedAt: t
    }
    this.d.db.recipePresets.put(p)
    return p
  }

  /**
   * What a recipe does with sound (the chat's card says it before it runs):
   * why a clip's sound is dropped, or null. A RecipeError when it can't be made.
   */
  async soundNote(raw: unknown, signal?: AbortSignal): Promise<string | null> {
    // An older video's real facts first (sound included), as start() does;
    // Stop (the chat's signal) ends that wait at once.
    const checked = checkRecipe(raw)
    await this.ensureVideoFacts(checked.inputs, signal)
    const shape = await this.svgShape(checked)
    if (signal?.aborted) throw new RecipeError('Stopped.')
    return this.prepare(raw, shape).plan.soundNote ?? null
  }

  /**
   * A recipe checked against what it's made from, this ffmpeg and the app's
   * state. `shape`: an SVG recipe's, from its file (svgShape).
   */
  private prepare(
    raw: unknown,
    shape?: SvgShape
  ): {
    recipe: Recipe
    list: Asset[]
    spec: OutputSpec
    plan: Plan
  } {
    if (this.closing) throw new RecipeError('The app is closing.')
    const recipe = checkRecipe(raw)
    const sources = recipe.inputs.map((id) => this.d.db.assets.get(id))
    if (sources.some((a) => !a)) throw new RecipeError('One of those images isn’t there any more.')
    const list = sources as Asset[]
    if (kindOf(recipe) === 'frames') {
      // Frames are stills: only an animation's first frame would be used.
      const moving = list.find((a) => a.media === 'video' || a.animated)
      if (moving)
        throw new RecipeError(
          `Frames must be still images: “${moving.name}” moves (only its first frame would be used). Convert it on its own, or leave it out.`
        )
    }
    if (kindOf(recipe) === 'svg') {
      if (!isSvgMime(list[0].mime)) throw new RecipeError('Pick an SVG.')
      if (!this.d.svg) throw new RecipeError('Drawing SVGs isn’t available here.')
    }
    // A watermark is a still of the app's own.
    const mark = watermarkOf(recipe)
    if (mark) {
      const w = this.d.db.assets.get(mark)
      if (!w) throw new RecipeError('The watermark’s image isn’t there any more.')
      if (w.media === 'video' || w.media === 'audio' || w.animated)
        throw new RecipeError('A watermark must be a still image.')
    }
    // An audio track is an audio file you added (the app's own copy).
    const track = audioTrackOf(recipe)
    if (track && this.d.db.assets.get(track)?.media !== 'audio')
      throw new RecipeError('That audio file isn’t there any more: add it again.')
    if (list.some((a) => a.media === 'audio'))
      throw new RecipeError('An audio file can only be a video’s sound (Sound → Audio file).')
    // What it makes, from the records (an SVG: from its file): refuses what can't
    // be made (an animation step on a still, a clip too long to reverse…).
    const plan = planOf(
      recipe,
      list.map((a) => ({ ...planInput(a), ...shape }))
    )
    if (kindOf(recipe) === 'svg' && plan.width * plan.height > MAX_SVG_PIXELS)
      throw new RecipeError(tooBig())
    const spec = OUTPUTS[recipe.output.format]
    const status = this.d.ffmpeg.status()
    // An SVG to PNG or JPEG as it is needs no ffmpeg.
    if (!svgDirect(recipe) && status.state !== 'ready')
      throw new RecipeError('Set up ffmpeg first (Settings → Video & animation).')
    if (!svgDirect(recipe) && !canEncode(status.encoders, spec.needs))
      throw new RecipeError(
        spec.needs === 'h264'
          ? 'MP4 needs Windows’ H.264 encoder (Media Foundation), which this PC doesn’t have. On Windows “N” editions, install Microsoft’s Media Feature Pack, or pick WebM.'
          : `This ffmpeg can’t make ${spec.label}.`
      )
    // The filters it needs (a build without one can't run it).
    const missing = filtersNeeded(recipe).find((f) => !hasFilter(status.filters, f))
    if (missing && !svgDirect(recipe))
      throw new RecipeError(`This ffmpeg can’t do that: it has no “${missing}” filter.`)
    // Sound: MP4 needs ffmpeg's own AAC, WebM libopus (from its -encoders).
    const noSound = audioProblem(
      status.encoders,
      plan.sound === 'none' ? null : audioNeedOf(recipe.output.format)
    )
    if (noSound) throw new RecipeError(noSound)
    return { recipe, list, spec, plan }
  }

  /**
   * "Add audio file…" (Phase 9b): a file you picked, COPIED into the app's
   * uploads as an audio upload (your file is only read). Checked first: its
   * name's extension, its size (at most 100 MB), what its bytes are (MP3,
   * WAV, M4A / AAC, Ogg / Opus, FLAC), then read with ffmpeg from a copy in
   * the app's own working folder: it must have sound, no moving picture, and
   * last at most 10 minutes. The same file added again is the copy the app has.
   */
  async addAudio(path: string): Promise<Asset> {
    if (this.closing) throw new RecipeError('The app is closing.')
    // Read with the pickers' shared helper (core/picked-file.ts): the real
    // place looked up once, the app's data folder refused there, one handle.
    const { bytes } = await readPickedFile(path, {
      dataDir: this.d.dataDir,
      fail: (m) => new RecipeError(m),
      refused: 'That file can’t be added.',
      check: (real) => {
        const ext = extname(real).slice(1).toLowerCase()
        if (!(AUDIO_EXTS as readonly string[]).includes(ext))
          throw new RecipeError('Pick an MP3, WAV, M4A, AAC, Ogg, Opus or FLAC file.')
      },
      maxBytes: () => LIMITS.audioBytes,
      tooLarge: (n, max) =>
        `The file is too large (${Math.round(n / 1e6)} MB; at most ${max / 1024 / 1024} MB).`
    })
    const sniffed = sniffAudio(bytes.subarray(0, 64 * 1024))
    if (!sniffed)
      throw new RecipeError(
        'That isn’t an audio file the app can use (MP3, WAV, M4A, AAC, Ogg, Opus or FLAC).'
      )
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    // The copy the app has, when its file is there (otherwise a new upload:
    // nothing is ever written over a file). Its record may still wait to be
    // saved (edits/save-copy.ts): used only once it is.
    const existing = (): Promise<Asset | undefined> =>
      firstReusable(
        this.d.db,
        this.d.db.assets
          .list()
          .filter((a) => a.media === 'audio' && a.source === 'upload' && a.sha256 === sha256),
        (m) => new RecipeError(m)
      )
    const had = await oneCopyAtATime(this.d.db, existing)
    if (had) return had
    if (this.d.ffmpeg.status().state !== 'ready')
      throw new RecipeError('Set up ffmpeg first (Settings → Video & animation).')
    const exe = await this.d.ffmpeg.exe()
    if (!exe)
      throw new RecipeError('ffmpeg isn’t set up, or doesn’t run (Settings → Video & animation).')
    // Read with ffmpeg from the app's own copy, in a working folder of its own.
    const work = join((await this.ownTmp(true))!, randomUUID())
    await mkdir(work)
    let durationMs: number
    try {
      const copy = join(work, `audio.${sniffed.ext}`)
      await writeFile(copy, bytes, { flag: 'wx' })
      const r = await this.track(
        runFfmpeg(exe, audioInfoArgs(copy, sniffed.demuxer), {
          cwd: work,
          timeoutMs: 60_000,
          signal: this.readStop.signal
        })
      ).catch(() => null)
      const info = r && r.code === 0 ? parseAudioInfo(r.stdout, r.stderr) : null
      if (!info) throw new RecipeError('The app couldn’t read any sound in that file.')
      if (info.video)
        throw new RecipeError('That’s a video, not an audio file: convert the video instead.')
      if (!info.durationMs) throw new RecipeError('The sound’s length couldn’t be read.')
      if (info.durationMs > LIMITS.audioMs)
        throw new RecipeError(`The sound is too long (at most ${LIMITS.audioMs / 60_000} minutes).`)
      durationMs = info.durationMs
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => undefined)
    }
    const id = randomUUID()
    const to = join(this.d.dataDir, UPLOADS_DIR, `${id}.${sniffed.ext}`)
    const name = displayName(path)
    const stem = name.slice(0, name.length - extname(name).length) || 'audio'
    const asset: Asset = {
      id,
      path: to,
      name: stem.slice(0, 80),
      bytes: bytes.byteLength,
      format: sniffed.ext,
      mime: sniffed.mime,
      createdAt: (this.d.now ?? Date.now)(),
      source: 'upload',
      originalName: name,
      sha256,
      media: 'audio',
      durationMs
    }
    return oneCopyAtATime(this.d.db, async () => {
      // Added twice at once: the copy the other one saved while ffmpeg read this one.
      const other = await existing()
      if (other) return other
      await saveCopy(this.d.db, this.d.dataDir, asset, bytes, (m) => new RecipeError(m))
      log.info(`Added an audio file (${sniffed.ext}, ${Math.round(durationMs / 1000)} s)`)
      return asset
    })
  }

  /** An audio file you added, by name, or the newest ("latest"): for the chat's tool. */
  findAudio(name: string): Asset | undefined {
    const all = this.d.db.assets
      .list()
      .filter((a) => a.media === 'audio' && a.source === 'upload')
      .sort((a, b) => b.createdAt - a.createdAt)
    const want = name.trim().toLowerCase()
    if (!want || want === 'latest') return all[0]
    return (
      all.find((a) => a.name.toLowerCase() === want) ??
      all.find((a) => (a.originalName ?? '').toLowerCase() === want)
    )
  }

  /** Run one and wait for it (tests, and later the chat's tool). */
  async convert(raw: unknown): Promise<ConvertJob> {
    const j = await this.start(raw)
    return new Promise((resolve) => {
      const off = this.onChange((x) => {
        if (x.id !== j.id || x.state === 'running') return
        off()
        resolve(x)
      })
    })
  }

  private async run(
    job: ConvertJob,
    recipe: Recipe,
    sources: Asset[],
    signal: AbortSignal,
    opts: { limitMs?: number; preview?: boolean } = {}
  ): Promise<{ assets?: Asset[]; preview?: Uint8Array }> {
    const spec = OUTPUTS[recipe.output.format]
    const kind = kindOf(recipe)
    const release = await this.slot(job, signal)
    // Only in the app's own convert-tmp (never through a link or junction).
    const work = join(
      (await this.ownTmp(true).catch((e: unknown) => {
        release()
        throw e
      }))!,
      job.id
    )
    await mkdir(work)
    try {
      const direct = svgDirect(recipe)
      const exe = direct ? null : await this.d.ffmpeg.exe()
      if (!direct && !exe)
        throw new Error('ffmpeg isn’t set up, or doesn’t run (Settings → Video & animation).')
      const inputs: InputFile[] = []
      /** SVG → PNG / JPEG as it is: the picture the window drew. */
      let drawn: Uint8Array | null = null
      if (kind === 'svg') {
        const a = sources[0]
        const file = await this.d.images.bytesOf(a.id)
        if (!file)
          throw new Error(`“${a.name}” isn’t in the app’s folders (or its drive isn’t connected).`)
        // Drawn only from the cleaned SVG (whatever was saved before cleaning).
        const safe = sanitizeSvg(file.bytes)
        if (!safe) throw new Error(`“${a.name}” isn’t an SVG the app can read.`)
        // Its own exact shape, as Save for print has it.
        const { svg, box } = toRender(safe.svg)
        const s = recipe.svg!
        const W = s.width
        const H = Math.max(1, Math.round((W * box.height) / box.width))
        if (W * H > MAX_SVG_PIXELS) throw new Error(tooBig())
        // The frames' budget again, with the SVG's real size (its record may have
        // none, or an old one): checked before anything is drawn (review 4 of PR #20).
        if (frameTimes(s.durationMs, s.fps).length * W * H > LIMITS.svgFramePixels && s.durationMs)
          throw new Error(
            `That many frames at ${W} × ${H} is too much to draw: make it smaller, shorter or fewer frames per second.`
          )
        const dir = join(work, 'svg')
        await mkdir(dir)
        const paths = await this.d.svg!.frames(
          svg,
          W,
          H,
          frameTimes(s.durationMs, s.fps),
          dir,
          signal,
          // Formats without transparency get a white background (else black).
          OPAQUE.has(recipe.output.format) ? '#ffffff' : undefined
        )
        if (signal.aborted) throw new Error('Stopped.')
        job.progress = direct ? 0.9 : 0.5
        this.emit(job)
        if (direct) {
          const png = new Uint8Array(await readFile(paths[0]))
          drawn =
            recipe.output.format === 'jpeg'
              ? this.d.svg!.jpeg(png, recipe.output.quality ?? 85)
              : png
          if (!looksLike(recipe.output.format, drawn))
            throw new Error(`The drawn SVG isn’t a ${spec.label} file, so it wasn’t kept.`)
        }
        inputs.push({
          path: s.durationMs ? join(dir, SVG_FRAME_PATTERN) : paths[0],
          demuxer: s.durationMs ? 'image2' : 'png_pipe',
          width: W,
          height: H,
          moving: s.durationMs > 0,
          ...(s.durationMs ? { durationMs: s.durationMs, fps: s.fps } : {})
        })
      }
      for (const a of kind === 'svg' ? [] : sources) {
        const f = await this.d.images.fileOf(a.id)
        if (!f)
          throw new Error(`“${a.name}” isn’t in the app’s folders (or its drive isn’t connected).`)
        // Read as what its bytes are (never ffmpeg's guess): a file that isn't
        // a GIF, PNG, JPEG, WebP, MP4 or WebM is refused.
        const sniffed = await sniffFile(f.path)
        if (!sniffed)
          throw new Error(
            `“${a.name}” isn’t a GIF, PNG, JPEG, WebP, MP4 or WebM file, so it wasn’t converted.`
          )
        // A GIF's frames may lie past the bytes read: its record (from the
        // whole file when it was saved) counts too.
        const moving = sniffed.moving || (sniffed.demuxer === 'gif' && !!a.animated)
        if (kind === 'frames' && moving)
          throw new Error(`Frames must be still images: “${a.name}” moves.`)
        if (kind === 'convert' && !moving && !spec.still)
          throw new Error(`“${a.name}” doesn’t move: pick an animation, or two or more stills.`)
        const p = planInput(a)
        inputs.push({
          path: f.path,
          demuxer: sniffed.demuxer,
          width: p.width,
          height: p.height,
          moving,
          ...(p.durationMs ? { durationMs: p.durationMs } : {}),
          ...(p.fps ? { fps: p.fps } : {}),
          ...(p.audio ? { audio: true } : {})
        })
      }
      const planIns: PlanInput[] = inputs.map((f) => ({
        width: f.width,
        height: f.height,
        moving: !!f.moving,
        ...(f.durationMs ? { durationMs: f.durationMs } : {}),
        ...(f.fps ? { fps: f.fps } : {}),
        ...(f.audio ? { audio: true } : {})
      }))
      // Sound: the encoder checked again with this run's ffmpeg (its facts are
      // read once per start, so older saved ones are up to date by now).
      if (exe) {
        const noSound = audioProblem(
          this.d.ffmpeg.status().encoders,
          planOf(recipe, planIns).sound === 'none' ? null : audioNeedOf(recipe.output.format)
        )
        if (noSound) throw new Error(noSound)
      }
      // The audio track: an audio file of the app's own, read as what its bytes are.
      let audioTrack: { path: string; demuxer: SniffedAudio['demuxer'] } | undefined
      const trackId = audioTrackOf(recipe)
      if (trackId) {
        const f = await this.d.images.fileOf(trackId)
        if (this.d.db.assets.get(trackId)?.media !== 'audio' || !f)
          throw new Error('The audio file isn’t in the app’s folders any more.')
        const sniffed = sniffAudio(await readHead(f.path))
        if (!sniffed) throw new Error('The audio file isn’t one the app can read.')
        audioTrack = { path: f.path, demuxer: sniffed.demuxer }
      }
      // The watermark (a still of the app's own, read as what its bytes are).
      let watermark: InputFile | undefined
      const mark = watermarkOf(recipe)
      if (mark) {
        const a = this.d.db.assets.get(mark)
        const f = a ? await this.d.images.fileOf(a.id) : null
        if (!a || !f) throw new Error('The watermark’s image isn’t in the app’s folders.')
        const sniffed = await sniffFile(f.path)
        if (!sniffed || sniffed.moving) throw new Error('A watermark must be a still image.')
        watermark = {
          path: f.path,
          demuxer: sniffed.demuxer,
          width: a.width ?? 256,
          height: a.height ?? 256
        }
      }
      const av1 = this.d.ffmpeg.status().encoders?.av1Encoder
      // "Fit under N MB": a few tries, each a recipe of its own (less
      // quality, fewer colours, then smaller).
      const tries = recipe.output.maxMb ? FIT_TRIES : 1
      let r = recipe
      let made: { bytes: Uint8Array[]; expectedMs: number; out?: string } = {
        bytes: drawn ? [drawn] : [],
        expectedMs: 0
      }
      for (let t = 1; !drawn; t++) {
        const dir = join(work, `try-${t}`)
        await mkdir(dir)
        const plan = planOf(r, planIns)
        const many = plan.files > 1
        const out = join(dir, `${many ? FRAME_PATTERN : 'out'}.${spec.ext}`)
        // A caption: drawn by the app as a PNG for this try's frame size
        // (wrapped and fitted, emoji included), in this job's own folder.
        const caption = await this.captionInput(r, plan, dir, signal)
        const built = buildArgs(r, {
          inputs,
          outPath: out,
          ...(av1 ? { av1Encoder: av1 } : {}),
          ...(watermark ? { watermark } : {}),
          ...(caption ? { caption } : {}),
          ...(audioTrack ? { audioTrack } : {}),
          ...(opts.limitMs ? { limitMs: opts.limitMs } : {})
        })
        const res = await runFfmpeg(exe!, built.args, {
          cwd: work,
          timeoutMs: this.d.timeoutMs ?? 5 * 60_000,
          signal,
          onProgress: (ms) => {
            const part = built.expectedMs > 0 ? Math.min(1, ms / built.expectedMs) : 0
            const done = Math.min(0.99, (t - 1 + part) / tries)
            // An SVG's frames were the first half.
            job.progress = kind === 'svg' ? 0.5 + done / 2 : done
            this.emit(job)
          }
        })
        if (res.cancelled) throw new Error('Stopped.')
        if (res.timedOut)
          throw new Error('ffmpeg took too long, so it was stopped. Nothing was kept.')
        if (res.code !== 0)
          throw new Error(
            `ffmpeg couldn’t convert it: ${lastLine(res.stderr) || `exit ${res.code}`}.`
          )
        const bytes = await readOutputs(out, built.plan.files, recipe.output.format, spec.label)
        made = { bytes, expectedMs: built.expectedMs, out }
        const total = bytes.reduce((n, b) => n + b.byteLength, 0)
        const target = (r.output.maxMb ?? 0) * 1024 * 1024
        if (!target || total <= target) break
        const next = t < tries ? nextTry(r, built.plan, total) : null
        if (!next)
          throw new Error(
            `It didn’t fit under ${r.output.maxMb} MB (the smallest try was ${(total / 1024 / 1024).toFixed(1)} MB), so nothing was kept: try a smaller size, a lower quality or fewer colours.`
          )
        r = next
      }
      if (opts.preview) return { preview: made.bytes[0] }
      // A video's first frame, for its thumbnail.
      let poster: Uint8Array | null = null
      if (spec.media === 'video' && exe && made.out) {
        const png = join(work, 'poster.png')
        const p = await runFfmpeg(exe, posterArgs(made.out, png, recipe.output.format), {
          cwd: work,
          timeoutMs: 60_000,
          signal
        })
        if (p.code === 0) poster = new Uint8Array(await readFile(png).catch(() => Buffer.alloc(0)))
      }
      // A video's size, length, rate and frames, read back from what was made.
      const video =
        spec.media === 'video' && exe && made.out
          ? await this.videoInfo(
              exe,
              made.out,
              recipe.output.format === 'mp4' ? 'mov' : 'matroska',
              work,
              signal
            )
          : null
      if (signal.aborted) throw new Error('Stopped.')
      const first = sources[0]
      const assets: Asset[] = []
      for (const [i, bytes] of made.bytes.entries()) {
        const asset = await this.d.images.save({
          bytes,
          mime: spec.mime,
          sessionId: first.sessionId ?? null,
          messageId: first.messageId ?? null,
          n: i + 1,
          name: convertedName(first.name, recipe.output.format, made.bytes.length > 1 ? i + 1 : 0),
          ...(first.prompt ? { prompt: first.prompt } : {}),
          parentId: first.id,
          lineage: {
            kind: 'convert',
            parentId: first.id,
            inputIds: [...recipe.inputs, ...(mark ? [mark] : []), ...(trackId ? [trackId] : [])]
          },
          // The recipe that made it (after a fit-under try: the one that fitted).
          options: { convert: r },
          ...(spec.media === 'video' ? { durationMs: made.expectedMs } : {}),
          ...(video ? { video } : {})
        })
        assets.push(asset)
      }
      if (poster?.byteLength) {
        const to = join(this.d.dataDir, POSTERS_DIR, `${assets[0].id}.png`)
        await mkdir(join(this.d.dataDir, POSTERS_DIR), { recursive: true })
        await writeFileAtomic(to, poster, [this.d.dataDir]).catch(() => undefined)
      }
      log.info(`Converted ${recipe.inputs.length} image(s) to ${spec.label}`)
      return { assets }
    } finally {
      // Only this job's own working folder.
      await rm(work, { recursive: true, force: true }).catch(() => undefined)
      release()
    }
  }
}

/** Settles when the signal aborts (a wait that Stop ends). */
function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

/** Formats without transparency: an SVG is drawn on white for them. */
const OPAQUE = new Set<string>(['jpeg', 'mp4', 'webm-vp9', 'webm-av1', 'avif'])

/** An SVG to PNG or JPEG as it is: the window's picture, no ffmpeg. */
export function svgDirect(r: Recipe): boolean {
  return (
    kindOf(r) === 'svg' &&
    (r.output.format === 'png' || r.output.format === 'jpeg') &&
    !r.steps.length &&
    !r.output.maxMb &&
    !r.svg?.durationMs
  )
}

const tooBig = (): string =>
  `That’s too large to draw (at most ${MAX_SVG_PIXELS / 1_000_000} megapixels): pick a smaller width.`

/** The audio step's file, if there is one. */
function audioTrackOf(r: Recipe): string | undefined {
  const s = r.steps.find((x) => x.op === 'audio')
  return s?.op === 'audio' ? s.assetId : undefined
}

/** A file's first 64 KB (what it is). */
async function readHead(path: string): Promise<Uint8Array> {
  const fh = await open(path, 'r')
  try {
    const head = new Uint8Array(64 * 1024)
    const { bytesRead } = await fh.read(head, 0, head.length, 0)
    return head.subarray(0, bytesRead)
  } finally {
    await fh.close()
  }
}

/** The watermark step's image, if there is one. */
function watermarkOf(r: Recipe): string | undefined {
  const s = r.steps.find((x) => x.op === 'watermark')
  return s?.op === 'watermark' ? s.assetId : undefined
}

/** "Fit under N MB": at most this many runs. */
export const FIT_TRIES = 3

/** An asset as the plan sees it (its record). */
export const planInput = (a: Asset): PlanInput => planInputOf(a)

/**
 * What ffmpeg made: one file, or extracted frames (frame_001… in order),
 * each checked by its bytes and size before anything is kept.
 */
async function readOutputs(
  out: string,
  files: number,
  format: Recipe['output']['format'],
  label: string
): Promise<Uint8Array[]> {
  const paths =
    files > 1
      ? Array.from({ length: files }, (_, i) => out.replace('%03d', String(i + 1).padStart(3, '0')))
      : [out]
  const all: Uint8Array[] = []
  let total = 0
  for (const p of paths) {
    const st = await stat(p).catch(() => null)
    if (!st?.isFile() || st.size === 0) {
      // Extracted frames: a short clip can give fewer than asked.
      if (files > 1 && all.length) break
      throw new Error('ffmpeg didn’t make a file.')
    }
    total += st.size
    if (total > MAX_OUTPUT) throw new Error('The result is too large to keep (over 500 MB).')
    const bytes = new Uint8Array(await readFile(p))
    if (!looksLike(format, bytes))
      throw new Error(`What ffmpeg made isn’t a ${label} file, so it wasn’t kept.`)
    all.push(bytes)
  }
  return all
}

/**
 * A conversion's name: the source's (shortened) and a short tag, e.g.
 * "A red paper kite bobbing gently (MP4)". Short enough that the default
 * file name pattern ({date}_{title}_{n}, 60 characters) keeps the tag: a
 * label with its own brackets once came out as "… (MP4 (H.26.mp4".
 */
export function convertedName(
  source: string,
  format: Recipe['output']['format'],
  /** Extracted frames: which one (1, 2…). */
  n = 0
): string {
  const tag = n ? `${CONVERTED_TAG[format]} ${n}` : CONVERTED_TAG[format]
  const base = source.trim().replace(/\s+/g, ' ')
  const cut =
    base.length > 32 ? base.slice(0, 32).replace(/\s+\S*$/, '') || base.slice(0, 32) : base
  return `${cut || 'image'} (${tag})`
}

const CONVERTED_TAG: Record<Recipe['output']['format'], string> = {
  gif: 'GIF',
  webp: 'WebP',
  mp4: 'MP4',
  'webm-vp9': 'WebM VP9',
  'webm-av1': 'WebM AV1',
  apng: 'APNG',
  png: 'PNG',
  jpeg: 'JPEG',
  'webp-still': 'WebP',
  avif: 'AVIF'
}

/**
 * What a file is, from its bytes (sniffInput on its first 64 KB). A PNG's
 * chunks are then read through the file to its animation header (acTL) or
 * its first image data (IDAT), however much metadata comes first: an APNG
 * with large metadata was once taken for a still (fourth review).
 */
export async function sniffFile(path: string): Promise<SniffedInput | null> {
  const fh = await open(path, 'r')
  try {
    const head = new Uint8Array(64 * 1024)
    const { bytesRead } = await fh.read(head, 0, head.length, 0)
    const sniffed = sniffInput(head.subarray(0, bytesRead))
    if (sniffed?.demuxer !== 'png_pipe') return sniffed
    // Chunk headers only (8 bytes each), at most 100,000 of them.
    const h = new Uint8Array(8)
    let at = 8
    for (let n = 0; n < 100_000; n++) {
      const r = await fh.read(h, 0, 8, at)
      if (r.bytesRead < 8) break
      const len = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0
      const type = Buffer.from(h.subarray(4, 8)).toString('latin1')
      if (type === 'acTL') return { demuxer: 'apng', moving: true }
      if (type === 'IDAT' || type === 'IEND') break
      at += 12 + len
    }
    return sniffed
  } finally {
    await fh.close()
  }
}

function lastLine(s: string): string {
  const lines = s.split(/\r?\n/).filter((l) => l.trim())
  return (lines.at(-1) ?? '').trim().slice(0, 300)
}
