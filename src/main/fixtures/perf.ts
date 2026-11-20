// A big sample library for measuring the gallery (Phase 4):
// `npm run dev -- --fixtures --fixture-images=5000` (or STUDIO_FIXTURE_IMAGES).
// Fake data only, in its own fixtures folder (.fixtures-perf/ unless
// STUDIO_FIXTURES_DIR says otherwise), never the real data folder.
//
// About 120 different PNGs are drawn once and copied under every name, so
// thousands of files are made in seconds. The records are spread like a real
// library: projects and chats, several models, tags, favorites and ratings,
// edits (lineage), a few uploads, and a few files that are missing.

import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Asset, Session } from '@shared/entities'
import { localDate, safeSegment } from '@shared/naming'
import { encodePng } from './png'

/** How many images `--fixture-images=N` asked for (0: none; at most 50,000). */
export function fixtureImageCount(argv: readonly string[], env: NodeJS.ProcessEnv): number {
  const arg = argv.find((a) => a.startsWith('--fixture-images='))?.split('=')[1]
  const n = Number(arg ?? env.STUDIO_FIXTURE_IMAGES ?? 0)
  return Number.isFinite(n) && n > 0 ? Math.min(50_000, Math.floor(n)) : 0
}

const WORDS = [
  'red fox', 'harbor at dusk', 'neon city', 'product shot', 'pixel castle', 'mascot wave',
  'forest path', 'night sky', 'robot barista', 'paper lantern', 'mountain lake', 'retro poster',
  'isometric block', 'watercolor cat', 'brand logo', 'cozy nook', 'desert road', 'koi pond'
]
const TAGS = ['brand', 'draft', 'final', 'poster', 'social', 'print', 'hero', 'mood']
const MODELS = [
  { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
  { provider: 'openai', model: 'gpt-image-2.6-flare' },
  { provider: 'openai', model: 'gpt-image-2.5' }
]
const SIZES: [number, number][] = [
  [1024, 1024],
  [1024, 1024],
  [1024, 1536],
  [1536, 1024],
  [768, 768]
]
const DISTINCT = 120

/** Draw the distinct images (a gradient, a sun and hills, like the other samples). */
function draw(i: number, scale = 1): { bytes: Buffer; w: number; h: number } {
  const [w, h] = SIZES[i % SIZES.length].map((v) => Math.max(8, Math.round(v * scale)))
  const hue = (i * 47) % 360
  const c = (d: number): number => Math.round(127 + 100 * Math.sin(((hue + d) * Math.PI) / 180))
  const top = [c(0), c(120), c(240)]
  const bottom = [c(60), c(180), c(300)]
  const sx = w * (0.3 + ((i * 13) % 40) / 100)
  const sy = h * 0.4
  const r2 = (Math.min(w, h) * 0.12) ** 2
  const bytes = encodePng(w, h, (x, y) => {
    const t = y / h
    let px = [0, 1, 2].map((k) => top[k] * (1 - t) + bottom[k] * t)
    const d = (x - sx) ** 2 + (y - sy) ** 2
    if (d < r2 * 2.5) px = px.map((v) => v + (255 - v) * Math.max(0, 1 - d / (r2 * 2.5)))
    if (y > h * (0.72 + 0.05 * Math.sin(x / (w / 6) + i))) px = px.map((v) => v * 0.55)
    return [px[0] | 0, px[1] | 0, px[2] | 0, 255]
  })
  return { bytes, w, h }
}

export interface PerfLibrary {
  assets: Asset[]
  sessions: Session[]
}

/** Make `count` images and their records (files copied in parallel; nothing overwritten). */
export async function perfLibrary(
  dataDir: string,
  libraryDir: string,
  projects: { id: string; name: string }[],
  count: number,
  now: number,
  /** Tests: fewer, smaller distinct pictures (drawing them is the slow part). */
  o: { distinct?: number; scale?: number } = {}
): Promise<PerfLibrary> {
  const distinct = o.distinct ?? DISTINCT
  const sources: { path: string; w: number; h: number; bytes: number }[] = []
  const srcDir = join(dataDir, 'perf-sources')
  await mkdir(srcDir, { recursive: true })
  for (let i = 0; i < distinct; i++) {
    const d = draw(i, o.scale)
    const path = join(srcDir, `${i}.png`)
    await writeFile(path, d.bytes, { flag: 'wx' }).catch(() => undefined)
    sources.push({ path, w: d.w, h: d.h, bytes: d.bytes.byteLength })
  }
  const sessions: Session[] = Array.from({ length: 40 }, (_, i) => ({
    id: `perf-s${i}`,
    title: `${WORDS[i % WORDS.length]} ideas ${i + 1}`,
    projectId: i % 5 === 4 ? null : projects[i % projects.length]?.id ?? null,
    createdAt: now - (i + 1) * 86_400_000,
    updatedAt: now - i * 3_600_000,
    messageCount: 4
  }))
  const assets: Asset[] = []
  const jobs: (() => Promise<void>)[] = []
  const H = 3_600_000
  for (let i = 0; i < count; i++) {
    const src = sources[i % distinct]
    const s = sessions[i % sessions.length]
    const project = projects.find((p) => p.id === s.projectId)?.name ?? 'No project'
    const createdAt = now - i * (H / 4)
    const word = WORDS[(i * 7) % WORDS.length]
    const id = randomUUID()
    const upload = i % 50 === 49
    const missing = i % 97 === 96
    const folder = upload ? join(dataDir, 'uploads') : join(libraryDir, safeSegment(project))
    const file = upload
      ? `${id}.png`
      : `${localDate(new Date(createdAt))}_${safeSegment(word)}_${i + 1}.png`
    const path = join(folder, file)
    const ref = MODELS[i % MODELS.length]
    const prev = assets[assets.length - 1]
    const edit = !upload && prev && prev.source !== 'upload' && i % 7 === 3
    const a: Asset = {
      id,
      path,
      name: `${word} ${i + 1}`,
      width: src.w,
      height: src.h,
      bytes: src.bytes,
      format: 'png',
      mime: 'image/png',
      ...(upload
        ? { source: 'upload' as const, originalName: `IMG_${1000 + i}.png` }
        : {
            prompt: `${word}, ${['soft light', 'dramatic', 'flat colors', 'film grain'][i % 4]}, detailed`,
            revisedPrompt: `A detailed image of a ${word}, carefully lit, rich color, high detail`,
            imageModel: ref.model,
            imageRef: ref,
            chatRef: { provider: 'openai', model: 'gpt-6.2-sol' },
            options: { size: `${src.w}x${src.h}`, quality: ['low', 'medium', 'high'][i % 3] },
            cost: { lines: [], usd: 0.01 + (i % 5) * 0.04, unknown: false },
            costUsd: 0.01 + (i % 5) * 0.04,
            sessionId: s.id,
            messageId: `perf-m${i}`,
            libraryRoot: libraryDir
          }),
      ...(i % 9 === 0 ? { favorite: true } : {}),
      ...(i % 11 === 0 ? { rating: 1 + (i % 5) } : {}),
      ...(i % 3 === 0 ? { tags: [TAGS[i % TAGS.length], TAGS[(i + 3) % TAGS.length]] } : {}),
      ...(edit
        ? {
            parentId: prev.id,
            lineage: { kind: 'edit' as const, parentId: prev.id, inputIds: [prev.id] }
          }
        : {}),
      createdAt
    }
    assets.push(a)
    if (!missing)
      jobs.push(async () => {
        await mkdir(folder, { recursive: true })
        // Never over a file (the folder is new, but the rule holds everywhere).
        await copyFile(src.path, path, constants.COPYFILE_EXCL).catch(() => undefined)
      })
  }
  // 16 copies at a time.
  let next = 0
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      while (next < jobs.length) await jobs[next++]()
    })
  )
  return { assets, sessions }
}
