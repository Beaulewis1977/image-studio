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

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Asset } from '@shared/entities'
import { checkRecipe, OUTPUTS, RecipeError, type ConvertJob, type Recipe } from '@shared/recipe'
import { writeFileAtomic } from '../core/json-store'
import { log } from '../core/logger'
import type { ImageStore } from '../chat/image-store'
import type { Database } from '../services/db'
import type { FfmpegTool } from './ffmpeg-tool'
import { runFfmpeg } from './ffmpeg-run'
import { buildArgs, looksLike, posterArgs, type InputFile } from './recipe-args'

export const CONVERT_TMP = 'convert-tmp'
export const POSTERS_DIR = 'posters'
const MAX_OUTPUT = 500 * 1024 * 1024

export interface ConvertDeps {
  dataDir: string
  db: Database
  images: ImageStore
  ffmpeg: FfmpegTool
  /** Default 5 minutes. */
  timeoutMs?: number
  now?: () => number
}

export class ConvertService {
  private jobs = new Map<string, { job: ConvertJob; stop: AbortController }>()
  private listeners = new Set<(j: ConvertJob) => void>()

  constructor(private readonly d: ConvertDeps) {}

  private get tmp(): string {
    return join(this.d.dataDir, CONVERT_TMP)
  }

  onChange(fn: (j: ConvertJob) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(j: ConvertJob): void {
    for (const l of this.listeners) l({ ...j })
  }

  /** At start: what a crash left in the app's own working folder (never anything else). */
  async sweep(): Promise<number> {
    const names = await readdir(this.tmp).catch(() => [] as string[])
    for (const n of names) await rm(join(this.tmp, n), { recursive: true, force: true })
    if (names.length)
      log.info(`Removed ${names.length} unfinished conversion(s) from ${CONVERT_TMP}`)
    return names.length
  }

  list(): ConvertJob[] {
    return [...this.jobs.values()].map((x) => ({ ...x.job }))
  }

  cancel(id: string): void {
    this.jobs.get(id)?.stop.abort()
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
  async start(raw: unknown): Promise<ConvertJob> {
    const recipe = checkRecipe(raw)
    const sources = recipe.inputs.map((id) => this.d.db.assets.get(id))
    if (sources.some((a) => !a)) throw new RecipeError('One of those images isn’t there any more.')
    const list = sources as Asset[]
    if (list.length === 1) {
      const a = list[0]
      if (!a.animated && a.media !== 'video')
        throw new RecipeError('That image doesn’t move: pick an animation, or two or more stills.')
    } else if (list.some((a) => a.media === 'video'))
      throw new RecipeError('Frames must be still images.')
    const spec = OUTPUTS[recipe.output.format]
    const status = this.d.ffmpeg.status()
    if (status.state !== 'ready')
      throw new RecipeError('Set up ffmpeg first (Settings → Video & animation).')
    if (status.encoders && !status.encoders[spec.needs])
      throw new RecipeError(
        spec.needs === 'h264'
          ? 'MP4 needs Windows’ H.264 encoder (Media Foundation), which this PC doesn’t have. On Windows “N” editions, install Microsoft’s Media Feature Pack, or pick WebM.'
          : `This ffmpeg can’t make ${spec.label}.`
      )
    const job: ConvertJob = {
      id: randomUUID(),
      state: 'running',
      progress: 0,
      label: spec.label,
      inputs: recipe.inputs,
      startedAt: (this.d.now ?? Date.now)()
    }
    const stop = new AbortController()
    this.jobs.set(job.id, { job, stop })
    this.emit(job)
    void this.run(job, recipe, list, stop.signal).then(
      (asset) => {
        job.state = 'done'
        job.progress = 1
        job.assetId = asset.id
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
    signal: AbortSignal
  ): Promise<Asset> {
    const spec = OUTPUTS[recipe.output.format]
    const work = join(this.tmp, job.id)
    await mkdir(work, { recursive: true })
    try {
      const exe = await this.d.ffmpeg.exe()
      if (!exe)
        throw new Error('ffmpeg isn’t set up, or doesn’t run (Settings → Video & animation).')
      const inputs: InputFile[] = []
      for (const a of sources) {
        const f = await this.d.images.fileOf(a.id)
        if (!f)
          throw new Error(`“${a.name}” isn’t in the app’s folders (or its drive isn’t connected).`)
        inputs.push({
          path: f.path,
          width: a.width ?? 1024,
          height: a.height ?? 1024,
          ...(a.durationMs ? { durationMs: a.durationMs } : {})
        })
      }
      const out = join(work, `out.${spec.ext}`)
      const built = buildArgs(recipe, {
        inputs,
        outPath: out,
        ...(this.d.ffmpeg.status().encoders?.av1Encoder
          ? { av1Encoder: this.d.ffmpeg.status().encoders!.av1Encoder }
          : {})
      })
      const r = await runFfmpeg(exe, built.args, {
        cwd: work,
        timeoutMs: this.d.timeoutMs ?? 5 * 60_000,
        signal,
        onProgress: (ms) => {
          job.progress = Math.min(0.99, built.expectedMs > 0 ? ms / built.expectedMs : 0)
          this.emit(job)
        }
      })
      if (r.cancelled) throw new Error('Stopped.')
      if (r.timedOut) throw new Error('ffmpeg took too long, so it was stopped. Nothing was kept.')
      if (r.code !== 0)
        throw new Error(`ffmpeg couldn’t convert it: ${lastLine(r.stderr) || `exit ${r.code}`}.`)
      const st = await stat(out).catch(() => null)
      if (!st?.isFile() || st.size === 0) throw new Error('ffmpeg didn’t make a file.')
      if (st.size > MAX_OUTPUT) throw new Error('The result is too large to keep (over 500 MB).')
      const bytes = new Uint8Array(await readFile(out))
      if (!looksLike(recipe.output.format, bytes))
        throw new Error(`What ffmpeg made isn’t a ${spec.label} file, so it wasn’t kept.`)
      // A video's first frame, for its thumbnail.
      let poster: Uint8Array | null = null
      if (spec.media === 'video') {
        const png = join(work, 'poster.png')
        const p = await runFfmpeg(exe, posterArgs(out, png), {
          cwd: work,
          timeoutMs: 60_000,
          signal
        })
        if (p.code === 0) poster = new Uint8Array(await readFile(png).catch(() => Buffer.alloc(0)))
      }
      if (signal.aborted) throw new Error('Stopped.')
      const first = sources[0]
      const asset = await this.d.images.save({
        bytes,
        mime: spec.mime,
        sessionId: first.sessionId ?? null,
        messageId: first.messageId ?? null,
        n: 1,
        name: convertedName(first.name, recipe.output.format),
        ...(first.prompt ? { prompt: first.prompt } : {}),
        parentId: first.id,
        lineage: { kind: 'convert', parentId: first.id, inputIds: recipe.inputs },
        options: { convert: recipe },
        ...(spec.media === 'video' ? { durationMs: built.expectedMs } : {})
      })
      if (poster?.byteLength) {
        const to = join(this.d.dataDir, POSTERS_DIR, `${asset.id}.png`)
        await mkdir(join(this.d.dataDir, POSTERS_DIR), { recursive: true })
        await writeFileAtomic(to, poster, [this.d.dataDir]).catch(() => undefined)
      }
      log.info(`Converted ${recipe.inputs.length} image(s) to ${spec.label}`)
      return asset
    } finally {
      // Only this job's own working folder.
      await rm(work, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/**
 * A conversion's name: the source's (shortened) and a short tag, e.g.
 * "A red paper kite bobbing gently (MP4)". Short enough that the default
 * file name pattern ({date}_{title}_{n}, 60 characters) keeps the tag: a
 * label with its own brackets once came out as "… (MP4 (H.26.mp4".
 */
export function convertedName(source: string, format: Recipe['output']['format']): string {
  const tag = CONVERTED_TAG[format]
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
  'webm-av1': 'WebM AV1'
}

function lastLine(s: string): string {
  const lines = s.split(/\r?\n/).filter((l) => l.trim())
  return (lines.at(-1) ?? '').trim().slice(0, 300)
}
