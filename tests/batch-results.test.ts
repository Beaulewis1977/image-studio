// Batch from spreadsheet (Phase 15): a finished chunk's results. Images saved
// byte-exact as masters\<id>.jpg, failures, clashes (never over a file), Redo
// into replaced\, a crash mid-save, results.csv, WebP copies and the final
// check. Fake OpenAI server, fake ffmpeg and temp folders only.

import { mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REPORT_BUSY, runCheck } from '../src/main/batch/check'
import { readJobFile, removeTemp as removeTempFile } from '../src/main/batch/folder'
import { headerOf, type ChunkRecord } from '../src/main/batch/log'
import { BatchResults, CSV_BUSY, readLines, webpArgs } from '../src/main/batch/results'
import { BatchService, holdKey, NOT_FOUND_AFTER_MS } from '../src/main/batch/service'
import { BatchStore } from '../src/main/batch/store'
import { SpendLedger } from '../src/main/chat/spend'
import { checkApiBase } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { createOpenAIBatchOps } from '../src/main/providers/openai/batch'
import { OpenAIClient } from '../src/main/providers/openai/client'
import type { ImageBatchOps } from '../src/main/providers/types'
import type { BatchJob, BatchKey, ColumnMap } from '../src/shared/batch'
import { monthRange } from '../src/shared/billing'
import { DEFAULT_SETTINGS, type SpendingSettings } from '../src/shared/types'
import { fakeBatchImage, finishBatch, type FinishOptions } from '../tools/fake-openai/batches'
import { solidJpeg } from '../tools/fake-openai/jpeg'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'
import { FAKE_FFMPEG } from './convert-harness'
import { makeTemp, removeTemp } from './helpers'

/**
 * results.csv open in Excel: renaming onto it (or moving it) fails with
 * EBUSY; with `unreadable`, reading it fails too. Off unless a test turns it on.
 */
const lock = vi.hoisted(() => ({
  on: false,
  unreadable: false,
  csvWrites: 0,
  /** Looking up a file whose name ends with `lstatFile` fails with this code (EACCES, EPERM). */
  lstatErr: '',
  lstatFile: 'results.csv'
}))
const isCsv = (p: unknown): boolean => String(p).toLowerCase().endsWith('results.csv')
const busy = (): Error =>
  Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (isCsv(to)) {
        if (lock.on) throw busy()
        lock.csvWrites++
      }
      return real.rename(from, to)
    },
    link: async (from: string, to: string) => {
      if (lock.on && isCsv(from)) throw busy()
      return real.link(from, to)
    },
    lstat: (async (path: string, o?: unknown) => {
      if (lock.lstatErr && String(path).toLowerCase().endsWith(lock.lstatFile))
        throw Object.assign(new Error(`${lock.lstatErr}: operation not permitted`), {
          code: lock.lstatErr
        })
      return real.lstat(path, o as never)
    }) as typeof real.lstat
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  return {
    ...real,
    createReadStream: ((path: string, o?: unknown) =>
      lock.on && lock.unreadable && isCsv(path)
        ? new Readable({
            read() {
              this.destroy(busy())
            }
          })
        : real.createReadStream(path, o as never)) as typeof real.createReadStream
  }
})

const COLS: ColumnMap = {
  recipe_id: 'recipe_id',
  title: 'title',
  visual_description: 'visual_description',
  ingredient_names: 'ingredient_names'
}
const IDS = ['RS-000001', 'RS-000002', 'RS-000003', 'RS-000004']

let fake: FakeOpenAI
let dir = ''
let data = ''
let main = ''
let store: BatchStore
let spend: SpendLedger
let spending: SpendingSettings
let ops: ImageBatchOps
let svc: BatchService
let results: BatchResults
let job: BatchJob
let now = Date.now()
let ffmpegOn = true
const KEY: BatchKey = { id: 'k1', fp: 'fp-k1', name: 'Personal' }
/** The job's key as results saving sees it (a test can remove it mid-save). */
let keyGone = false

async function restart(): Promise<void> {
  store = new BatchStore(data, () => main)
  await store.load()
  spend = new SpendLedger(
    SpendLedger.pathIn(data),
    () => [data],
    () => now,
    () => spending
  )
  await spend.load()
  results = new BatchResults({
    store,
    spend,
    opsFor: () => (keyGone ? { ops: null, problem: 'removed' } : { ops, key: KEY }),
    dataDir: data,
    now: () => now,
    ffmpeg: async () =>
      ffmpegOn
        ? { file: process.execPath, prefix: [FAKE_FFMPEG], env: { ELECTRON_RUN_AS_NODE: '1' } }
        : null,
    saved: async (j) => {
      await runCheck(store, j, now)
    }
  })
  svc = new BatchService({
    store,
    spend,
    opsFor: () => ({ ops, key: KEY }),
    spending: () => spending,
    dataDir: data,
    now: () => now,
    results: (j, c) => results.process(j, c)
  })
  await svc.resume()
  await results.resume()
}

beforeEach(async () => {
  fake = await startFakeOpenAI()
  dir = await makeTemp('batch-results')
  data = join(dir, 'ImageStudio')
  main = join(dir, 'Batch')
  await mkdir(main)
  now = Date.now()
  ffmpegOn = true
  keyGone = false
  Object.assign(lock, {
    on: false,
    unreadable: false,
    csvWrites: 0,
    lstatErr: '',
    lstatFile: 'results.csv'
  })
  spending = structuredClone(DEFAULT_SETTINGS.spending)
  const client = new OpenAIClient({
    base: checkApiBase(fake.base, true),
    fetcher: createFetcher(fetch),
    streamFetcher: createStreamFetcher(fetch),
    getKey: async () => 'sk-fake-ok-batchtestbatch01'
  })
  ops = createOpenAIBatchOps(() => client)
  await restart()
  job = await store.create('Recipe test A')
  const csv = join(dir, 'r.csv')
  await writeFile(
    csv,
    [
      'recipe_id,title,visual_description,ingredient_names',
      ...IDS.map((id, i) => `${id},Dish ${i + 1},"Plated, warm",a | b`)
    ].join('\n')
  )
  await store.import(job.id, csv, COLS)
})

afterEach(async () => {
  svc.stop()
  await fake.close()
  await removeTemp(dir)
})

/** Send a chunk, let the fake finish it, and check once. */
async function run(
  req: { kind: 'next' | 'retry' | 'redo'; size?: number; ids?: string[] },
  o: FinishOptions = {}
): Promise<ChunkRecord> {
  const plan = await svc.plan(job.id, req)
  const c = await svc.send(job.id, req, plan.token)
  finishBatch(fake.batches, c.batchId!, o)
  await svc.tick()
  return (await store.log(job.id)).chunk(c.id)!
}

const csvText = (): Promise<string> => readFile(join(job.folder, 'results.csv'), 'utf8')

describe('saving a chunk’s results', () => {
  it('saves each image byte-exact as masters\\<id>.jpg, logs it, and settles the chunk', async () => {
    const c = await run({ kind: 'next', size: 3 })
    expect(c.state).toBe('done')
    expect((await readdir(join(job.folder, 'masters'))).sort()).toEqual([
      'RS-000001.jpg',
      'RS-000002.jpg',
      'RS-000003.jpg'
    ])
    for (const id of IDS.slice(0, 3))
      expect(
        (await readFile(join(job.folder, 'masters', `${id}.jpg`))).equals(fakeBatchImage(id))
      ).toBe(true)
    const l = await store.log(job.id)
    const img = l.outcomeOf('RS-000002')
    expect(img).toMatchObject({
      t: 'img',
      master: 'masters\\RS-000002.jpg',
      width: 1600,
      height: 1200
    })
    // Each image's own usage at batch price: 189 output tokens at $15/M, its prompt at $2.50/M.
    const text = Math.ceil(store.promptOf(job, (await store.recipesOf(job.id)).list[1]).length / 4)
    expect(img?.cost).toBeCloseTo((189 * 15 + text * 2.5) / 1e6, 10)
    // Settled: one batch spend row, the hold gone, nothing on the daily cap.
    expect(spend.heldNow()).toBe(0)
    expect(spend.hasCounted(holdKey(c.id))).toBe(true)
    expect(spend.batchSpentIn(monthRange(now, spend.timeZone()))).toBeCloseTo(c.cost!, 10)
    expect(spend.today().spent).toBe(0)
    // The downloads were the app's own temporary files: gone.
    expect(await readdir(join(store.jobDir(job.id), 'tmp'))).toEqual([])
    // results.csv: one row per recipe, in the CSV's order.
    const rows = (await csvText()).trim().split('\r\n')
    expect(rows[0]).toBe(
      'recipe_id,master_file,webp_file,webp_large_file,status,cost_usd,error,batch_id'
    )
    expect(rows.slice(1).map((r) => r.split(',').slice(0, 5).join(','))).toEqual([
      'RS-000001,masters\\RS-000001.jpg,,,done',
      'RS-000002,masters\\RS-000002.jpg,,,done',
      'RS-000003,masters\\RS-000003.jpg,,,done',
      'RS-000004,,,,not_sent'
    ])
    expect(rows[1].split(',').at(-1)).toBe(c.batchId)
    // The final check ran after the chunk: nothing to report.
    expect(await readFile(join(job.folder, 'check-report.csv'), 'utf8')).toBe(
      'problem,recipe_id,file,details\r\n'
    )
  })
  it('settles at the batch’s usage totals when they come to more', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const c = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    finishBatch(fake.batches, c.batchId!)
    Object.assign(fake.batches.batches.get(c.batchId!)!.obj, {
      usage: { input_tokens: 100_000, output_tokens: 10_000, total_tokens: 110_000 }
    })
    await svc.tick()
    const done = (await store.log(job.id)).chunk(c.id)!
    // Every input token at the dearest input rate ($4/M), output at $15/M.
    expect(done.cost).toBeCloseTo((100_000 * 4 + 10_000 * 15) / 1e6, 10)
  })
  it('failed, expired and missing recipes are failed: only Retry failed sends them again', async () => {
    const c = await run(
      { kind: 'next', size: 3 },
      { status: 'expired', fail: ['RS-000002'], undone: ['RS-000003'] }
    )
    expect(c.state).toBe('done')
    const l = await store.log(job.id)
    expect(l.statusOf('RS-000001')).toBe('done')
    expect(l.outcomeOf('RS-000002')).toMatchObject({ t: 'fail', code: 'moderation_blocked' })
    expect(l.outcomeOf('RS-000003')).toMatchObject({ t: 'fail', code: 'batch_expired' })
    const next = await svc.plan(job.id, { kind: 'next', size: 10 })
    expect(next.firstIds).toEqual(['RS-000004'])
    const retry = await svc.plan(job.id, { kind: 'retry' })
    expect(retry.firstIds).toEqual(['RS-000002', 'RS-000003'])
    expect(await csvText()).toContain(
      'RS-000003,,,,failed,0.000000,This request could not be executed before the completion window expired.'
    )
    // Retry makes them.
    const again = await run({ kind: 'retry' })
    expect(again.ids).toEqual(['RS-000002', 'RS-000003'])
    expect(l.statusOf('RS-000003')).toBe('done')
  })
  it('a completed request with no output line is paid, results lost: never Retry, never Next', async () => {
    const c = await run({ kind: 'next', size: 3 }, { drop: ['RS-000002'] })
    expect(c.state).toBe('done')
    const l = await store.log(job.id)
    expect(l.outcomeOf('RS-000002')).toMatchObject({ t: 'fail', code: 'results_lost' })
    expect(l.statusOf('RS-000002')).toBe('unknown')
    expect((await svc.plan(job.id, { kind: 'retry' })).problems).toContain('No failed recipes.')
    expect((await svc.plan(job.id, { kind: 'next', size: 10 })).firstIds).toEqual(['RS-000004'])
    expect((await svc.plan(job.id, { kind: 'again' })).firstIds).toEqual(['RS-000002'])
  })
  it('settles at the batch recorded when it ended, even with the key removed during the saves', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const c = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    finishBatch(fake.batches, c.batchId!)
    Object.assign(fake.batches.batches.get(c.batchId!)!.obj, {
      usage: { input_tokens: 100_000, output_tokens: 10_000, total_tokens: 110_000 }
    })
    // The key goes while the images are being saved.
    const real = ops
    ops = {
      ...real,
      parseResult: (text, model) => {
        keyGone = true
        return real.parseResult(text, model)
      }
    }
    await svc.tick()
    const done = (await store.log(job.id)).chunk(c.id)!
    expect(done.state).toBe('done')
    expect(done.cost).toBeCloseTo((100_000 * 4 + 10_000 * 15) / 1e6, 10)
  })
  it('never overwrites: a file already at the master’s name sends the image to clashes\\', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 1 })
    const c = await svc.send(job.id, { kind: 'next', size: 1 }, plan.token)
    // You put a file there while it was at OpenAI.
    await mkdir(join(job.folder, 'masters'), { recursive: true })
    await writeFile(join(job.folder, 'masters', 'RS-000001.jpg'), 'mine')
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    expect(await readFile(join(job.folder, 'masters', 'RS-000001.jpg'), 'utf8')).toBe('mine')
    expect(
      (await readFile(join(job.folder, 'clashes', 'RS-000001.jpg'))).equals(
        fakeBatchImage('RS-000001')
      )
    ).toBe(true)
    expect((await store.log(job.id)).outcomeOf('RS-000001')).toMatchObject({
      master: 'clashes\\RS-000001.jpg',
      clash: true
    })
    const report = await readFile(join(job.folder, 'check-report.csv'), 'utf8')
    expect(report).toMatch(/^clash,RS-000001,clashes\\RS-000001\.jpg,/m)
  })
  it('a crash between saving an image and logging it: the same bytes are just logged', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const c = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    await mkdir(join(job.folder, 'masters'), { recursive: true })
    await writeFile(join(job.folder, 'masters', 'RS-000002.jpg'), fakeBatchImage('RS-000002'))
    finishBatch(fake.batches, c.batchId!)
    await restart()
    await svc.tick()
    expect(await readdir(join(job.folder, 'masters'))).toEqual(['RS-000001.jpg', 'RS-000002.jpg'])
    expect(await stat(join(job.folder, 'clashes')).catch(() => null)).toBeNull()
    expect((await store.log(job.id)).outcomeOf('RS-000002')).toMatchObject({
      master: 'masters\\RS-000002.jpg'
    })
  })
  it('a download that redirects is never followed; the chunk waits, held, and finishes later', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const c = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    finishBatch(fake.batches, c.batchId!)
    fake.batches.redirectDownloads = true
    await svc.tick()
    const l = await store.log(job.id)
    expect(l.chunk(c.id)!.state).toBe('downloaded')
    expect(spend.heldNow()).toBeCloseTo(c.bound, 10)
    expect(await stat(join(job.folder, 'masters')).catch(() => null)).toBeNull()
    fake.batches.redirectDownloads = false
    await restart()
    await svc.tick()
    expect((await store.log(job.id)).chunk(c.id)!.state).toBe('done')
    expect(spend.heldNow()).toBe(0)
  })
  it('results OpenAI no longer has (404): paid, results lost; never resent by Next or Retry', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const c = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    finishBatch(fake.batches, c.batchId!, { noUsage: true })
    const out = fake.batches.batches.get(c.batchId!)!.obj.output_file_id as string
    fake.batches.files.delete(out)
    await svc.tick()
    const l = await store.log(job.id)
    expect(l.outcomeOf('RS-000001')).toMatchObject({ t: 'fail', code: 'results_gone' })
    expect(l.statusOf('RS-000001')).toBe('unknown')
    expect((await svc.plan(job.id, { kind: 'next', size: 5 })).firstIds).toEqual([
      'RS-000003',
      'RS-000004'
    ])
    expect((await svc.plan(job.id, { kind: 'retry' })).count).toBe(0)
    expect((await svc.plan(job.id, { kind: 'again' })).firstIds).toEqual(['RS-000001', 'RS-000002'])
    // Paid all the same: with no usage reported, the chunk counts its bound.
    const done = l.chunk(c.id)!
    expect(done.state).toBe('done')
    expect(done.cost).toBeCloseTo(c.bound, 10)
    expect(await csvText()).toMatch(/^RS-000001,,,,unknown,[\d.]+,"Paid, results lost/m)
  })
  it('the spend is dated when OpenAI ended the batch, not when it’s saved here', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const c = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    finishBatch(fake.batches, c.batchId!)
    // Collected 3 days later (the app was closed).
    now += 3 * 86_400_000
    await svc.tick()
    const done = (await store.log(job.id)).chunk(c.id)!
    expect(done.state).toBe('done')
    const ended = fake.batches.batches.get(c.batchId!)!.obj.completed_at as number
    expect(done.endedAt).toBe(ended * 1000)
    const rows = spend.rowsIn({ start: 0, end: Number.MAX_SAFE_INTEGER })
    expect(rows.map((r) => r.at)).toEqual([ended * 1000])
  })
  it('a restart after its cost is recorded but before it’s marked done: never held again', async () => {
    const c = await run({ kind: 'next', size: 2 })
    expect(c.state).toBe('done')
    // As if the app closed right after the spend row was written.
    const l = await store.log(job.id)
    await l.append([{ t: 'chunk', c: { ...c, state: 'downloaded', cost: undefined } }])
    await restart()
    expect(spend.heldNow()).toBe(0)
    await svc.tick()
    expect((await store.log(job.id)).chunk(c.id)!.state).toBe('done')
    expect(spend.rowsIn({ start: 0, end: Number.MAX_SAFE_INTEGER })).toHaveLength(1)
    expect(spend.heldNow()).toBe(0)
  })
  it('a clash saved just before a crash isn’t saved a second time', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 1 })
    const c = await svc.send(job.id, { kind: 'next', size: 1 }, plan.token)
    await mkdir(join(job.folder, 'masters'), { recursive: true })
    await writeFile(join(job.folder, 'masters', 'RS-000001.jpg'), 'mine')
    // Saved to clashes\ before the app closed, not logged yet.
    await mkdir(join(job.folder, 'clashes'), { recursive: true })
    await writeFile(join(job.folder, 'clashes', 'RS-000001.jpg'), fakeBatchImage('RS-000001'))
    finishBatch(fake.batches, c.batchId!)
    await restart()
    await svc.tick()
    expect(await readdir(join(job.folder, 'clashes'))).toEqual(['RS-000001.jpg'])
    expect((await store.log(job.id)).outcomeOf('RS-000001')).toMatchObject({
      master: 'clashes\\RS-000001.jpg',
      clash: true
    })
  })
  it('the folder rule: a junction in place of masters\\ is refused; nothing is written outside', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 1 })
    const c = await svc.send(job.id, { kind: 'next', size: 1 }, plan.token)
    const outside = join(dir, 'Outside')
    await mkdir(outside)
    await symlink(outside, join(job.folder, 'masters'), 'junction')
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    expect(await readdir(outside)).toEqual([])
    expect(svc.problems.get(c.id)).toMatch(/Refusing to touch a file outside/)
    expect((await store.log(job.id)).chunk(c.id)!.state).toBe('downloaded')
  })
})

describe('the folder rule (recorded paths)', () => {
  it('a link anywhere inside the job’s folder is refused, even one that stays inside it', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 1 })
    const c = await svc.send(job.id, { kind: 'next', size: 1 }, plan.token)
    const inside = join(job.folder, 'elsewhere')
    await mkdir(inside)
    await symlink(inside, join(job.folder, 'masters'), 'junction')
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    expect(await readdir(inside)).toEqual([])
    expect(svc.problems.get(c.id)).toMatch(/Refusing to touch a file outside/)
  })
  it('the main folder’s real path changed: the job pauses (nothing sent, checked or saved)', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 1 })
    const c = await svc.send(job.id, { kind: 'next', size: 1 }, plan.token)
    // The main folder is now a junction to another folder with a same-named job folder.
    const other = join(dir, 'Batch-other')
    await mkdir(join(other, 'Recipe test A'), { recursive: true })
    await rename(main, join(dir, 'Batch-old'))
    await symlink(other, main, 'junction')
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    expect(svc.problems.get(c.id)).toMatch(/isn’t where it was when the job was made/)
    expect((await store.log(job.id)).chunk(c.id)!.state).toBe('submitted')
    expect((await svc.plan(job.id, { kind: 'next', size: 1 })).problems).toContainEqual(
      expect.stringMatching(/so the job is paused/)
    )
    expect(await readdir(join(other, 'Recipe test A'))).toEqual([])
  })
  it('a job is made only while the main folder is the one chosen (its real path)', async () => {
    const other = new BatchStore(
      data,
      () => main,
      () => join(dir, 'Somewhere else')
    )
    await other.load()
    await expect(other.create('B')).rejects.toThrow(/Choose it again/)
  })
})

describe('Redo selected', () => {
  it('is refused while the old image is a clash you haven’t resolved', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 1 })
    const c = await svc.send(job.id, { kind: 'next', size: 1 }, plan.token)
    await mkdir(join(job.folder, 'masters'), { recursive: true })
    await writeFile(join(job.folder, 'masters', 'RS-000001.jpg'), 'mine')
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    const redo = await svc.plan(job.id, { kind: 'redo', ids: ['RS-000001'] })
    expect(redo.problems).toContainEqual(
      expect.stringMatching(/^Resolve the clash first for RS-000001/)
    )
    // Your file moved away: Redo can go, and the old clash moves into replaced\.
    await rm(join(job.folder, 'masters', 'RS-000001.jpg'))
    expect((await svc.plan(job.id, { kind: 'redo', ids: ['RS-000001'] })).problems).toEqual([])
  })
  it('moves the old master into replaced\\<date>\\ (kept) just before the new one is saved', async () => {
    await run({ kind: 'next', size: 2 })
    const old = await readFile(join(job.folder, 'masters', 'RS-000001.jpg'))
    // A newer CSV changes RS-000001's prompt, so its image is different this time.
    const csv = join(dir, 'r2.csv')
    await writeFile(
      csv,
      [
        'recipe_id,title,visual_description,ingredient_names',
        ...IDS.map(
          (id, i) => `${id},${i === 0 ? 'Apple pie' : `Dish ${i + 1}`},"Plated, warm",a | b`
        )
      ].join('\n')
    )
    expect(await store.import(job.id, csv, COLS)).toMatchObject({ ok: true, changed: 1 })
    await run({ kind: 'redo', ids: ['RS-000001'] })
    const day = (await readdir(join(job.folder, 'replaced')))[0]
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(
      (await readFile(join(job.folder, 'replaced', day, 'masters', 'RS-000001.jpg'))).equals(old)
    ).toBe(true)
    expect(await stat(join(job.folder, 'masters', 'RS-000001.jpg'))).toBeTruthy()
    const rows = await store.rows(job.id, 'changed', 0)
    expect(rows.counts.changed).toBe(0)
  })
})

describe('WebP copies', () => {
  it('are made with the app’s ffmpeg into web\\ and web-large\\, same base name', async () => {
    await store.update(job.id, { webp: true, webpLarge: true })
    const c = await run({ kind: 'next', size: 1 })
    expect(c.state).toBe('done')
    expect(await readdir(join(job.folder, 'web'))).toEqual(['RS-000001.webp'])
    expect(await readdir(join(job.folder, 'web-large'))).toEqual(['RS-000001.webp'])
    expect((await store.log(job.id)).outcomeOf('RS-000001')).toMatchObject({
      webp: 'web\\RS-000001.webp',
      webpLarge: 'web-large\\RS-000001.webp'
    })
    expect(await csvText()).toContain(
      'RS-000001,masters\\RS-000001.jpg,web\\RS-000001.webp,web-large\\RS-000001.webp,done'
    )
  })
  it('without ffmpeg the master is saved and the missing copy noted', async () => {
    ffmpegOn = false
    await store.update(job.id, { webp: true })
    await run({ kind: 'next', size: 1 })
    expect((await store.log(job.id)).outcomeOf('RS-000001')).toMatchObject({
      webpError: expect.stringMatching(/set up ffmpeg/)
    })
    expect(await readFile(join(job.folder, 'check-report.csv'), 'utf8')).toMatch(
      /^missing,RS-000001,web\\RS-000001\.webp,/m
    )
  })
  it('crop to 4:3 only when needed, scale only when the size differs, quality 86', () => {
    const a = webpArgs('C:\\m.jpg', { width: 1600, height: 1200 }, 1200, 900, 'C:\\o.webp')
    expect(a[a.indexOf('-vf') + 1]).toBe('scale=1200:900:flags=lanczos')
    expect(a.slice(-4)).toEqual(['-q:v', '86', '-n', 'C:\\o.webp'])
    const b = webpArgs('C:\\m.jpg', { width: 1536, height: 1024 }, 1200, 900, 'C:\\o.webp')
    expect(b[b.indexOf('-vf') + 1]).toBe('crop=1364:1024,scale=1200:900:flags=lanczos')
    const c = webpArgs('C:\\m.jpg', { width: 1600, height: 1200 }, 1600, 1200, 'C:\\o.webp')
    expect(c).not.toContain('-vf')
    expect(c).toContain('-nostdin')
    expect(c[c.indexOf('-protocol_whitelist') + 1]).toBe('file,pipe')
  })
})

describe('results.csv and the final check', () => {
  it('the whole final check, its scan included, runs inside the report’s writer queue', async () => {
    await run({ kind: 'next', size: 2 })
    const order: string[] = []
    // The scan starts with the job's log; the write ends with its SHA-256 recorded.
    const watched = Object.create(store) as BatchStore
    watched.log = async (id: string) => {
      order.push('scan')
      return store.log(id)
    }
    watched.setWritten = async (...a: Parameters<BatchStore['setWritten']>) => {
      order.push('written')
      return store.setWritten(...a)
    }
    // No report yet: the first check writes one; the second (the same contents) writes nothing.
    await rm(join(job.folder, 'check-report.csv'))
    await Promise.all([runCheck(watched, job, now), runCheck(watched, job, now)])
    expect(order).toEqual(['scan', 'written', 'scan'])
  })
  it('a results.csv the app didn’t write is moved into replaced\\<date>\\ first, never overwritten', async () => {
    await writeFile(join(job.folder, 'results.csv'), 'my own spreadsheet')
    await writeFile(join(job.folder, 'check-report.csv'), 'my own notes')
    await run({ kind: 'next', size: 1 })
    const day = (await readdir(join(job.folder, 'replaced')))[0]
    expect(await readFile(join(job.folder, 'replaced', day, 'results.csv'), 'utf8')).toBe(
      'my own spreadsheet'
    )
    expect(await readFile(join(job.folder, 'replaced', day, 'check-report.csv'), 'utf8')).toBe(
      'my own notes'
    )
    expect(await csvText()).toMatch(/^RS-000001,masters\\RS-000001\.jpg,,,done,/m)
    // The app's own file is written over the next time (nothing more moved).
    await results.writeCsv(job)
    expect(await readdir(join(job.folder, 'replaced', day))).toEqual([
      'check-report.csv',
      'results.csv'
    ])
  })
  it('results.csv is written whole from the log at every start', async () => {
    await run({ kind: 'next', size: 2 })
    // The app closed before its last results.csv: here, none at all.
    await rm(join(job.folder, 'results.csv'))
    await restart()
    expect(await csvText()).toMatch(/^RS-000002,masters\\RS-000002\.jpg,,,done,/m)
  })
  it('a CSV in a job’s folder is never imported (the app writes there)', async () => {
    const inside = join(job.folder, 'mine.csv')
    await writeFile(inside, 'recipe_id,title,visual_description,ingredient_names\nRS-9,a,,\n')
    await expect(svc.import(job.id, inside, COLS)).rejects.toThrow(/in a batch job’s folder/)
  })
  it('files left by a cut-short save are reported, never deleted', async () => {
    await run({ kind: 'next', size: 1 })
    await mkdir(join(job.folder, 'clashes'), { recursive: true })
    const left = [
      join(job.folder, 'masters', 'RS-000002.jpg.ab12cd34.part'),
      join(job.folder, 'clashes', 'RS-000003.jpg.ab12cd34.part'),
      join(job.folder, 'results.csv.123.ab12cd34.tmp')
    ]
    for (const f of left) await writeFile(f, 'x')
    const sum = await runCheck(store, job, now)
    expect(sum.byKind.leftover).toBe(3)
    for (const f of left) expect(await stat(f)).toBeTruthy()
  })
  it('results.csv that can’t be written is noted; images are saved all the same', async () => {
    await mkdir(join(job.folder, 'results.csv'))
    const c = await run({ kind: 'next', size: 1 })
    expect(c.state).toBe('done')
    expect(await readdir(join(job.folder, 'masters'))).toEqual(['RS-000001.jpg'])
    expect(results.csvProblems.get(job.id)).toMatch(/results\.csv/)
  })
  it('reports missing masters, wrong sizes and files no recipe owns', async () => {
    await run({ kind: 'next', size: 3 })
    await rm(join(job.folder, 'masters', 'RS-000001.jpg'))
    await rm(join(job.folder, 'masters', 'RS-000002.jpg'))
    await writeFile(join(job.folder, 'masters', 'RS-000002.jpg'), solidJpeg(1536, 1152, 100))
    await writeFile(join(job.folder, 'masters', 'stray.jpg'), 'x')
    const sum = await runCheck(store, job, now)
    expect(sum).toMatchObject({
      checked: 3,
      problems: 3,
      byKind: { missing: 1, size: 1, orphan: 1 }
    })
    const report = await readFile(join(job.folder, 'check-report.csv'), 'utf8')
    expect(report).toMatch(
      /^size,RS-000002,masters\\RS-000002\.jpg,1536 × 1152 \(asked for 1600 × 1200\)\.$/m
    )
    expect(report).toMatch(/^orphan,stray,masters\\stray\.jpg,/m)
  })
})

describe('the folder rule', () => {
  it('the Batch page reads a master only through it, and only with its recorded bytes', async () => {
    await run({ kind: 'next', size: 1 })
    const o = (await store.log(job.id)).outcomeOf('RS-000001')!
    if (o.t !== 'img') throw new Error('no image')
    const file = join(job.folder, o.master)
    expect((await readJobFile(job, file, o.sha256))?.equals(fakeBatchImage('RS-000001'))).toBe(true)
    // Another file at the recorded name: not shown.
    await rm(file)
    await writeFile(file, solidJpeg(1600, 1200, 30))
    expect(await readJobFile(job, file, o.sha256)).toBeNull()
    // The job's folder replaced by a junction to somewhere else: not shown.
    const elsewhere = join(dir, 'Elsewhere')
    await mkdir(join(elsewhere, 'masters'), { recursive: true })
    await writeFile(join(elsewhere, 'masters', 'RS-000001.jpg'), fakeBatchImage('RS-000001'))
    const moved = `${job.folder}-moved`
    const { rename } = await import('node:fs/promises')
    await rename(job.folder, moved)
    await symlink(elsewhere, job.folder, 'junction')
    expect(await readJobFile(job, file, o.sha256)).toBeNull()
  })
  it('temp files in the data folder are removed only through the delete rule', async () => {
    const tmp = join(store.jobDir(job.id), 'tmp')
    await mkdir(tmp, { recursive: true })
    await writeFile(join(tmp, 'mine.jsonl'), 'x')
    await removeTempFile(data, join(tmp, 'mine.jsonl'))
    expect(await stat(join(tmp, 'mine.jsonl')).catch(() => null)).toBeNull()
    // A junction to somewhere else in its place: what's there stays.
    const outside = join(dir, 'Kept')
    await mkdir(outside)
    await writeFile(join(outside, 'x.jsonl'), 'keep')
    await rm(tmp, { recursive: true })
    await symlink(outside, tmp, 'junction')
    await removeTempFile(data, join(tmp, 'x.jsonl'))
    expect(await readFile(join(outside, 'x.jsonl'), 'utf8')).toBe('keep')
  })
})

describe('reading results files', () => {
  it('reads one line at a time, however the file is split, and refuses an over-long line', async () => {
    const p = join(dir, 'lines.jsonl')
    const big = 'x'.repeat(3 * 1024 * 1024)
    await writeFile(p, `a\n${big}\n\nb`)
    const seen: number[] = []
    await readLines(p, async (l) => {
      seen.push(l.length)
    })
    expect(seen).toEqual([1, big.length, 1])
    await expect(readLines(p, async () => undefined, 1024 * 1024)).rejects.toThrow(/too long/)
  })
})

describe('the folder rule in the final check and clash recovery', () => {
  it('the final check lists and reads only through it: a link inside the job’s folder is refused', async () => {
    await run({ kind: 'next', size: 1 })
    const inside = join(job.folder, 'elsewhere')
    await mkdir(inside)
    await writeFile(join(inside, 'stray.jpg'), 'x')
    await symlink(inside, join(job.folder, 'clashes'), 'junction')
    await expect(runCheck(store, job, now)).rejects.toThrow(/Refusing to touch a file outside/)
  })
  it('clash recovery reads the clashes folder only through it: a link there is refused, nothing saved', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 1 })
    const c = await svc.send(job.id, { kind: 'next', size: 1 }, plan.token)
    // A file the app didn't write takes the master's name; clashes\ holds a link of the image's name.
    await mkdir(join(job.folder, 'masters'))
    await writeFile(join(job.folder, 'masters', 'RS-000001.jpg'), 'not ours')
    const outside = join(dir, 'Outside')
    await mkdir(outside)
    await mkdir(join(job.folder, 'clashes'))
    await symlink(outside, join(job.folder, 'clashes', 'RS-000001.jpg'), 'junction')
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    expect(svc.problems.get(c.id)).toMatch(/Refusing to touch a file outside/)
    expect((await store.log(job.id)).outcomeOf('RS-000001')).toBeUndefined()
    expect(await readdir(join(job.folder, 'clashes'))).toEqual(['RS-000001.jpg'])
    expect(await readdir(outside)).toEqual([])
  })
})

describe('results.csv open in another program (Excel locks it)', () => {
  const tmpLeft = async (): Promise<string[]> =>
    (await readdir(job.folder)).filter((n) => n.toLowerCase().endsWith('.tmp'))

  it('is written only when its contents change (a start with nothing new doesn’t touch it)', async () => {
    await run({ kind: 'next', size: 2 })
    const writes = lock.csvWrites
    expect(writes).toBeGreaterThan(0)
    await restart()
    await results.writeCsv(store.get(job.id))
    expect(lock.csvWrites).toBe(writes)
    // Even locked, an unchanged file isn't a problem.
    lock.on = true
    await restart()
    expect(results.csvProblems.get(job.id)).toBeUndefined()
  })
  it('locked when a chunk settles, at a start and on a Redo: nothing fails, the old file stays whole, then it updates', async () => {
    await run({ kind: 'next', size: 1 })
    const before = await csvText()
    lock.on = true
    // A chunk settles: saved, settled, logged; results.csv left as it was.
    const c = await run({ kind: 'next', size: 2 })
    expect(c.state).toBe('done')
    expect(spend.hasCounted(holdKey(c.id))).toBe(true)
    expect(spend.heldNow()).toBe(0)
    const l = await store.log(job.id)
    expect(l.statusOf('RS-000002')).toBe('done')
    expect(l.statusOf('RS-000003')).toBe('done')
    expect(await csvText()).toBe(before)
    expect(await tmpLeft()).toEqual([])
    expect(results.csvProblems.get(job.id)).toBe(CSV_BUSY)
    // A start while it's still open: the job carries on (not stopped, Next works).
    await restart()
    expect((await store.log(job.id)).stopped).toBeNull()
    expect(results.csvProblems.get(job.id)).toBe(CSV_BUSY)
    expect((await svc.plan(job.id, { kind: 'next', size: 1 })).problems).toEqual([])
    // A Redo: the new master is saved and the old one moved; results.csv still waits.
    const redo = await run({ kind: 'redo', ids: ['RS-000001'] })
    expect(redo.state).toBe('done')
    expect(await readdir(join(job.folder, 'replaced'))).toHaveLength(1)
    expect(await csvText()).toBe(before)
    // Closed: the next start writes every row.
    lock.on = false
    await restart()
    expect(results.csvProblems.get(job.id)).toBeUndefined()
    const rows = (await csvText()).trim().split('\r\n').slice(1)
    expect(rows.map((r) => r.split(',').slice(0, 5).join(','))).toEqual([
      'RS-000001,masters\\RS-000001.jpg,,,done',
      'RS-000002,masters\\RS-000002.jpg,,,done',
      'RS-000003,masters\\RS-000003.jpg,,,done',
      'RS-000004,,,,not_sent'
    ])
  })
  it('locked so it can’t even be read: it’s never taken for your own file or moved into replaced', async () => {
    await run({ kind: 'next', size: 1 })
    const before = await csvText()
    Object.assign(lock, { on: true, unreadable: true })
    const c = await run({ kind: 'next', size: 1 })
    expect(c.state).toBe('done')
    expect(results.csvProblems.get(job.id)).toBe(CSV_BUSY)
    expect(await stat(join(job.folder, 'replaced')).catch(() => null)).toBeNull()
    Object.assign(lock, { on: false, unreadable: false })
    expect(await csvText()).toBe(before)
  })
  for (const code of ['EACCES', 'EPERM'])
    it(`a lookup of your edited results.csv that fails with ${code}: busy, the file untouched, then it updates`, async () => {
      await run({ kind: 'next', size: 1 })
      // You edited it (it's no longer the app's), and now it can't be looked up.
      await writeFile(join(job.folder, 'results.csv'), 'my edits')
      lock.lstatErr = code
      const c = await run({ kind: 'next', size: 1 })
      expect(c.state).toBe('done')
      expect(spend.hasCounted(holdKey(c.id))).toBe(true)
      expect(results.csvProblems.get(job.id)).toBe(CSV_BUSY)
      expect(await csvText()).toBe('my edits')
      expect(await stat(join(job.folder, 'replaced')).catch(() => null)).toBeNull()
      expect(await tmpLeft()).toEqual([])
      // A start while it still fails: the same, nothing touched.
      await restart()
      expect(results.csvProblems.get(job.id)).toBe(CSV_BUSY)
      expect(await csvText()).toBe('my edits')
      // Fixed: your edits move into replaced\ and every row is written.
      lock.lstatErr = ''
      await restart()
      expect(results.csvProblems.get(job.id)).toBeUndefined()
      const day = (await readdir(join(job.folder, 'replaced')))[0]
      expect(await readFile(join(job.folder, 'replaced', day, 'results.csv'), 'utf8')).toBe(
        'my edits'
      )
      expect(await csvText()).toMatch(/^RS-000002,masters\\RS-000002\.jpg,,,done,/m)
    })
  it('check-report.csv that can’t be looked up: Final check says so and leaves it untouched', async () => {
    await run({ kind: 'next', size: 1 })
    await writeFile(join(job.folder, 'check-report.csv'), 'my notes')
    Object.assign(lock, { lstatErr: 'EACCES', lstatFile: 'check-report.csv' })
    await expect(runCheck(store, store.get(job.id), now)).rejects.toThrow(REPORT_BUSY)
    expect(await readFile(join(job.folder, 'check-report.csv'), 'utf8')).toBe('my notes')
    expect(await stat(join(job.folder, 'replaced')).catch(() => null)).toBeNull()
  })
})

describe('one spending rule and one resend warning (the RC18 C check, Codex round 5)', () => {
  it('a batch cancelled before anything ran (usage 0, no files) settles at its usage, $0; its recipes are unknown', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const c = await svc.send(job.id, { kind: 'next', size: 3 }, plan.token)
    Object.assign(fake.batches.batches.get(c.batchId!)!.obj, {
      status: 'cancelled',
      cancelled_at: Math.floor(now / 1000),
      output_file_id: null,
      error_file_id: null,
      request_counts: { total: 0, completed: 0, failed: 0 },
      usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }
    })
    await svc.tick()
    const l = await store.log(job.id)
    const done = l.chunk(c.id)!
    expect(done.state).toBe('done')
    expect(done.cost).toBe(0)
    expect(spend.heldNow()).toBe(0)
    // No "never ran" label: unknown, sent again only with Send these again (which warns).
    for (const id of ['RS-000001', 'RS-000002', 'RS-000003']) {
      expect(l.outcomeOf(id)).toMatchObject({ t: 'fail', code: 'results_lost' })
      expect(l.statusOf(id)).toBe('unknown')
    }
    expect((await svc.plan(job.id, { kind: 'again' })).count).toBe(3)
  })
  it('a cancelled resend never hides an earlier possible charge: the rows still say “may be paid”', async () => {
    // The first batch can't be found: unknown.
    fake.batches.nextCreate = '500'
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const lost = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    now += NOT_FOUND_AFTER_MS + 1
    await svc.tick()
    expect((await store.log(job.id)).chunk(lost.id)!.state).toBe('unknown')
    // Send these again, cancelled before it runs.
    const again = await svc.plan(job.id, { kind: 'again' })
    const c = await svc.send(job.id, { kind: 'again' }, again.token)
    Object.assign(fake.batches.batches.get(c.batchId!)!.obj, {
      status: 'cancelled',
      cancelled_at: Math.floor(now / 1000),
      output_file_id: null,
      error_file_id: null,
      request_counts: { total: 0, completed: 0, failed: 0 },
      usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }
    })
    await svc.tick()
    const rows = await store.rows(job.id, 'unknown', 0)
    expect(rows.rows.map((r) => r.id)).toEqual(['RS-000001', 'RS-000002'])
    for (const r of rows.rows) expect(r.error).toMatch(/may be paid/)
    expect((await svc.plan(job.id, { kind: 'again' })).kind).toBe('again')
  })
  it('an expired batch with a missing line: paid, results lost whatever OpenAI’s completed count; settled at its usage', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const c = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    finishBatch(fake.batches, c.batchId!, { status: 'expired', drop: ['RS-000002'] })
    const obj = fake.batches.batches.get(c.batchId!)!.obj
    obj.request_counts = { total: 2, completed: 1, failed: 0 }
    await svc.tick()
    const l = await store.log(job.id)
    expect(l.outcomeOf('RS-000002')).toMatchObject({ t: 'fail', code: 'results_lost' })
    const done = l.chunk(c.id)!
    expect(done.cost).toBeCloseTo(done.remote!.usageUsd!, 10)
  })
  it('usage reported as 0: settled at 0 even though the images report their own costs (for information only)', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const c = await svc.send(job.id, { kind: 'next', size: 3 }, plan.token)
    finishBatch(fake.batches, c.batchId!, { drop: ['RS-000002'] })
    fake.batches.batches.get(c.batchId!)!.obj.usage = {
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0
    }
    await svc.tick()
    const l = await store.log(job.id)
    expect(l.outcomeOf('RS-000002')).toMatchObject({ t: 'fail', code: 'results_lost' })
    expect(l.outcomeOf('RS-000002')!.cost).toBeUndefined()
    expect(l.outcomeOf('RS-000001')!.cost).toBeGreaterThan(0)
    expect(l.chunk(c.id)!.cost).toBe(0)
    expect(spend.batchSpentIn(monthRange(now, spend.timeZone()))).toBe(0)
  })
  it('no usage reported: settled at the whole bound, never the images’ own costs', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const c = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    finishBatch(fake.batches, c.batchId!, { noUsage: true })
    await svc.tick()
    const l = await store.log(job.id)
    expect(l.statusOf('RS-000001')).toBe('done')
    expect(l.chunk(c.id)!.cost).toBeCloseTo(c.bound, 10)
  })
})

describe('records made by the d8719cb build (the real-data check’s jobs)', () => {
  it('load and carry on normally: not stopped, not paused, followed to the end, Next picks the rest', async () => {
    const c = (await (async () => {
      const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
      return svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    })())!
    const j = store.get(job.id)
    // Exactly the fields d8719cb wrote, in its shapes.
    const old = {
      presetId: j.presetId,
      presetName: j.presetName,
      style: j.style,
      template: j.template,
      model: j.model,
      quality: j.quality,
      webp: j.webp,
      webpLarge: j.webpLarge,
      id: j.id,
      name: j.name,
      folder: j.folder,
      folderReal: j.folderReal,
      mainReal: j.mainReal,
      createdAt: j.createdAt,
      locked: true,
      csv: j.csv,
      key: j.key,
      written: { 'results.csv': 'a'.repeat(64) }
    }
    await writeFile(join(data, 'batch', 'jobs.json'), JSON.stringify({ jobs: [old] }, null, 2))
    const unknownChunk = {
      id: 'c-old-unknown',
      jobId: j.id,
      seq: 1,
      kind: 'next',
      ids: ['RS-000004'],
      hashes: ['h'],
      estimate: 0.004,
      bound: 0.005,
      state: 'unknown',
      createdAt: now - 1000,
      inputFileId: 'file-old',
      submittedAt: now - 1000,
      endedAt: now - 500,
      error: 'Unknown',
      resolvedAt: now - 100
    }
    const sent = {
      chunk: c.id,
      seq: 2,
      ids: c.ids,
      at: now
    }
    const log = [
      headerOf('log'),
      { t: 'chunk', c: unknownChunk },
      {
        t: 'fail',
        id: 'RS-000004',
        chunk: 'c-old-unknown',
        code: 'unknown',
        message: 'Unknown',
        at: now - 500
      },
      {
        t: 'chunk',
        c: {
          ...c,
          seq: 2,
          remote: {
            status: 'validating',
            total: 2,
            completed: 0,
            failed: 0,
            outputFileId: null,
            errorFileId: null,
            resultsExpireAt: null,
            usage: null,
            errors: null
          }
        }
      }
    ]
    await writeFile(
      join(store.jobDir(j.id), 'log.ndjson'),
      log.map((r) => JSON.stringify(r)).join('\n') + '\n'
    )
    const lists = (job: boolean): string =>
      [
        headerOf('sent'),
        {
          ...(job ? { job: j.id } : {}),
          chunk: 'c-old-unknown',
          seq: 1,
          ids: ['RS-000004'],
          at: now - 1000
        },
        { ...(job ? { job: j.id } : {}), ...sent }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n'
    await writeFile(store.sentPath(), lists(true))
    await writeFile(store.jobSentPath(j), lists(false))
    await restart()
    const l = await store.log(j.id)
    expect(store.jobsProblem).toBeNull()
    expect(l.stopped).toBeNull()
    expect(store.stoppedJob()).toBeNull()
    // The old unknown chunk stays resolved (its record's resolvedAt); the open one is held and followed.
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    expect(l.chunk(c.id)!.state).toBe('done')
    expect(l.statusOf('RS-000001')).toBe('done')
    expect(l.statusOf('RS-000004')).toBe('unknown')
    expect((await svc.plan(j.id, { kind: 'next', size: 5 })).firstIds).toEqual(['RS-000003'])
    expect(l.nextSeq()).toBe(3)
  })
})
