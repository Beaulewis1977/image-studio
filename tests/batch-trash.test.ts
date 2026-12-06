// Move job to Trash (1.8.1): only a job with nothing open goes; nothing of it
// is moved, renamed or deleted; its money, sent lists and records stay; a
// restore brings it back as it was; emptying the Trash only marks it removed.
// Fake OpenAI server and temp folders only: nothing here reaches a real API.

import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCheck } from '../src/main/batch/check'
import type { ChunkRecord } from '../src/main/batch/log'
import { BatchResults } from '../src/main/batch/results'
import { BatchService, batchTrashHooks, TRASH_STAYS } from '../src/main/batch/service'
import { BatchStore, IN_TRASH } from '../src/main/batch/store'
import { SpendLedger } from '../src/main/chat/spend'
import { checkApiBase } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { createOpenAIBatchOps } from '../src/main/providers/openai/batch'
import { OpenAIClient } from '../src/main/providers/openai/client'
import type { ImageBatchOps } from '../src/main/providers/types'
import { Database } from '../src/main/services/db'
import { TrashService } from '../src/main/services/trash'
import { handleBatchProtocol } from '../src/main/services/asset-protocol'
import { trashJobText, type BatchJob, type BatchKey, type ColumnMap } from '../src/shared/batch'
import { monthRange } from '../src/shared/billing'
import { DEFAULT_SETTINGS, type SpendingSettings } from '../src/shared/types'
import { finishBatch } from '../tools/fake-openai/batches'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'
import { makeTemp, removeTemp } from './helpers'

/** results.csv's rename can be held (a write under way) until the test lets it through. */
const csvHold = vi.hoisted(() => ({
  waiting: null as (() => void)[] | null,
  /** Called when a held rename arrives. */
  arrived: null as (() => void) | null
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (csvHold.waiting && String(to).toLowerCase().endsWith('results.csv'))
        await new Promise<void>((r) => {
          csvHold.waiting!.push(r)
          csvHold.arrived?.()
        })
      return real.rename(from, to)
    }
  }
})

/** Electron's protocol, caught: the studio-batch:// handler the app registers. */
const proto = vi.hoisted(() => ({
  handlers: new Map<string, (req: { url: string }) => Promise<Response>>()
}))
vi.mock('electron', () => ({
  protocol: {
    handle: (scheme: string, fn: (req: { url: string }) => Promise<Response>) => {
      proto.handlers.set(scheme, fn)
    }
  }
}))

const COLS: ColumnMap = {
  recipe_id: 'recipe_id',
  title: 'title',
  visual_description: 'visual_description',
  ingredient_names: 'ingredient_names'
}
const IDS = ['RS-000001', 'RS-000002', 'RS-000003', 'RS-000004']
const KEY: BatchKey = { id: 'k1', fp: 'fp-k1', name: 'Personal' }

let fake: FakeOpenAI
let dir = ''
let data = ''
let main = ''
let library = ''
let store: BatchStore
let spend: SpendLedger
let spending: SpendingSettings
let ops: ImageBatchOps
let svc: BatchService
let results: BatchResults
let db: Database
let trash: TrashService
let job: BatchJob
let now = Date.now()
/** A gate the upload waits on (a send under way), or null. */
let uploadGate: Promise<void> | null = null
/** The Trash's change signal for batch jobs: the Trash list's length each time it came. */
let signals: number[] = []

async function restart(): Promise<void> {
  svc?.stop()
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
    opsFor: () => ({ ops, key: KEY }),
    dataDir: data,
    now: () => now,
    ffmpeg: async () => null,
    saved: async (j) => {
      await runCheck(store, j, now)
    }
  })
  const own: ImageBatchOps = {
    ...ops,
    uploadInput: async (b) => {
      if (uploadGate) await uploadGate
      return ops.uploadInput(b)
    }
  }
  svc = new BatchService({
    store,
    spend,
    opsFor: () => ({ ops: own, key: KEY }),
    spending: () => spending,
    dataDir: data,
    now: () => now,
    results: (j, c) => results.process(j, c)
  })
  db = new Database(data, [data, library])
  await db.load()
  const s = svc
  trash = new TrashService({
    path: join(data, 'trash.json'),
    roots: () => [data, library],
    db,
    libraryDir: () => library,
    now: () => now,
    batchJobs: batchTrashHooks(
      store,
      () => s,
      () => now,
      () => signals.push(trash.list().length)
    )
  })
  await trash.load()
  await store.untrashOrphans(new Set(trash.list().map((i) => i.id)))
  await svc.resume()
  await results.resume()
}

beforeEach(async () => {
  fake = await startFakeOpenAI()
  dir = await makeTemp('batch-trash')
  data = join(dir, 'ImageStudio')
  main = join(dir, 'Batch')
  library = join(dir, 'Library')
  await mkdir(main)
  await mkdir(library)
  now = Date.now()
  uploadGate = null
  signals = []
  csvHold.waiting = null
  csvHold.arrived = null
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
  csvHold.waiting?.forEach((r) => r())
  csvHold.waiting = null
  svc.stop()
  await fake.close()
  await removeTemp(dir)
})

/** Send a chunk of the next `size` recipes (not finished at OpenAI yet). */
async function sendNext(size: number): Promise<ChunkRecord> {
  const plan = await svc.plan(job.id, { kind: 'next', size })
  return svc.send(job.id, { kind: 'next', size }, plan.token)
}

/** Send a chunk, let the fake finish it, and save its results. */
async function done(size: number): Promise<ChunkRecord> {
  const c = await sendNext(size)
  finishBatch(fake.batches, c.batchId!, {})
  await svc.tick()
  return (await store.log(job.id)).chunk(c.id)!
}

/** Every file under a folder: relative path → SHA-256 (byte-exact, names included). */
async function hashes(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else
        out[relative(root, p)] = createHash('sha256')
          .update(await readFile(p))
          .digest('hex')
    }
  }
  await walk(root)
  return out
}

/** The money: spend.ndjson's bytes, this month's totals and what's held. */
async function money(): Promise<unknown> {
  const month = monthRange(now, spend.timeZone())
  return {
    file: await readFile(SpendLedger.pathIn(data), 'utf8').catch(() => ''),
    month: spend.spentIn(month),
    batch: spend.batchSpentIn(month),
    held: spend.heldNow(),
    heldBatch: spend.heldNow(undefined, 'batch')
  }
}

/** The app's own records of the job and both sent lists. */
async function records(): Promise<unknown> {
  const read = (p: string): Promise<string> => readFile(p, 'utf8')
  return {
    log: await read(join(store.jobDir(job.id), 'log.ndjson')),
    recipes: await read(join(store.jobDir(job.id), 'recipes.ndjson')),
    sent: await read(store.sentPath()),
    jobSent: await read(store.jobSentPath(job))
  }
}

const moveToTrash = () => trash.trash('batchJob', job.id)
const emptyTrash = async () => trash.deleteForever((await trash.prepareDelete('all')).token)

describe('the window’s Trash count (1.8.1)', () => {
  it('Move to Trash, Restore and Empty Trash each signal a change once the Trash list is saved; a refused move doesn’t', async () => {
    const open = await sendNext(2)
    await expect(moveToTrash()).rejects.toThrow('A chunk is still at OpenAI')
    expect(signals).toEqual([])
    finishBatch(fake.batches, open.batchId!, {})
    await svc.tick()
    const item = await moveToTrash()
    expect(signals).toEqual([1])
    await trash.restore([item.id])
    expect(signals).toEqual([1, 0])
    await moveToTrash()
    expect(signals).toEqual([1, 0, 1])
    await emptyTrash()
    expect(signals).toEqual([1, 0, 1, 0])
  })
})

describe('Move job to Trash: only a job with nothing open', () => {
  it('a job with a settled chunk goes; one at OpenAI, being sent, unknown or stopped says why and stays', async () => {
    // A chunk at OpenAI.
    const open = await sendNext(2)
    expect(await svc.trashBlock(job.id)).toBe(
      'A chunk is still at OpenAI or being saved: wait until it’s done.'
    )
    await expect(moveToTrash()).rejects.toThrow('A chunk is still at OpenAI')
    expect(trash.list()).toHaveLength(0)
    expect(store.find(job.id)?.trashed).toBeUndefined()
    // Settled: it can go.
    finishBatch(fake.batches, open.batchId!, {})
    await svc.tick()
    expect((await store.log(job.id)).chunk(open.id)?.state).toBe('done')
    expect(await svc.trashBlock(job.id)).toBeNull()
  })

  it('a send under way: "Wait until … is done", and nothing is marked', async () => {
    let release!: () => void
    uploadGate = new Promise<void>((r) => (release = r))
    const plan = await svc.plan(job.id, { kind: 'next', size: 1 })
    const sending = svc.send(job.id, { kind: 'next', size: 1 }, plan.token)
    // The send holds the job's lock from its start: the check says so.
    expect(await svc.trashBlock(job.id)).toBe('Wait until the chunk being sent is done.')
    await expect(moveToTrash()).rejects.toThrow('Wait until the chunk being sent is done.')
    release()
    await sending
    expect(store.find(job.id)?.trashed).toBeUndefined()
    expect(trash.list()).toHaveLength(0)
  })

  it('an unknown chunk not yet resolved holds its most: Resolve… first, then it can go', async () => {
    const c = await sendNext(2)
    const l = await store.log(job.id)
    await l.put({ ...l.chunk(c.id)!, state: 'unknown' })
    expect(await svc.trashBlock(job.id)).toBe('A chunk’s most is still held: Resolve… it first.')
    await svc.resolve(job.id, c.id)
    expect(spend.heldNow(undefined, 'batch')).toBe(0)
    expect(await svc.trashBlock(job.id)).toBeNull()
  })

  it('results.csv being written: try again in a moment (the write isn’t cut short)', async () => {
    await done(2)
    // results.csv gone (test data): the next write makes it, and is held at its rename.
    await rm(join(job.folder, 'results.csv'))
    csvHold.waiting = []
    const arrived = new Promise<void>((r) => (csvHold.arrived = r))
    const writing = results.writeCsv(store.get(job.id))
    await arrived
    const why = 'Its results.csv or check report is being written: try again in a moment.'
    expect(await svc.trashBlock(job.id)).toBe(why)
    await expect(moveToTrash()).rejects.toThrow(why)
    for (const r of csvHold.waiting) r()
    csvHold.waiting = null
    await writing
    expect(await svc.trashBlock(job.id)).toBeNull()
    expect(store.find(job.id)?.trashed).toBeUndefined()
  })

  it('a stopped or set-aside job stays on the Batch page', async () => {
    await done(1)
    await writeFile(join(store.jobDir(job.id), 'log.ndjson'), 'not json\n')
    await restart()
    expect((await store.log(job.id)).stopped).toBeTruthy()
    expect(await svc.trashBlock(job.id)).toBe(TRASH_STAYS)
    await expect(moveToTrash()).rejects.toThrow(TRASH_STAYS)
    await svc.setAside(job.id)
    expect(await svc.trashBlock(job.id)).toBe(TRASH_STAYS)
  })
})

describe('in the Trash: hidden, nothing touched, money unchanged', () => {
  it('Trash, a restart, Restore and Empty Trash never change its folder, its records, the sent lists or the money', async () => {
    await done(3)
    // Your own edit of results.csv: an active job's start would move it into
    // replaced\ and write a new one; a job in the Trash leaves it exactly as it is.
    await writeFile(join(job.folder, 'results.csv'), 'my own notes\n')
    const snap = structuredClone(store.get(job.id))
    const folder = await hashes(job.folder)
    const recs = await records()
    const before = await money()
    expect(Object.keys(folder)).toEqual(
      expect.arrayContaining(['results.csv', '.sent.ndjson', 'masters\\RS-000001.jpg'])
    )

    const item = await moveToTrash()
    expect(item.label).toBe('Batch job “Recipe test A”')
    expect(item.files).toEqual([])
    expect(item.entries).toEqual([
      {
        kind: 'batchJob',
        record: { id: job.id, name: job.name, folder: job.folder, item: item.id }
      }
    ])
    expect(store.shown().map((j) => j.id)).not.toContain(job.id)
    expect(store.find(job.id)?.trashed).toEqual({ at: now, item: item.id })
    expect(() => store.get(job.id)).toThrow(IN_TRASH)
    await expect(svc.plan(job.id, { kind: 'next', size: 1 })).rejects.toThrow(IN_TRASH)
    await expect(svc.update(job.id, { webp: true })).rejects.toThrow(IN_TRASH)
    // Nothing is written to its folder (not even results.csv at a start).
    expect(store.inactive(store.find(job.id)!)).toBe(true)
    await restart()
    expect(store.find(job.id)?.trashed?.item).toBe(item.id)
    expect(await hashes(job.folder)).toEqual(folder)
    expect(await records()).toEqual(recs)
    expect(await money()).toEqual(before)

    // Restore: back as it was; its folder, records and money unchanged.
    const r = await trash.restore([item.id])
    expect(r.restored).toBe(1)
    expect(store.shown().map((j) => j.id)).toContain(job.id)
    expect(store.get(job.id)).toEqual(snap)
    expect(await hashes(job.folder)).toEqual(folder)
    expect(await records()).toEqual(recs)
    expect(await money()).toEqual(before)

    // Its sent recipes are never picked by Next chunk again.
    const next = await svc.plan(job.id, { kind: 'next', size: 10 })
    expect(next.count).toBe(1)
    expect(next.firstIds).toEqual(['RS-000004'])

    // Empty Trash: hidden for good, nothing deleted.
    await moveToTrash()
    const out = await emptyTrash()
    expect(out).toMatchObject({ deleted: 1, failed: [], unavailable: [] })
    expect(out.left).toBeUndefined()
    const gone = store.find(job.id)!
    expect(gone.removed).toEqual({ at: now })
    expect(gone.trashed).toBeUndefined()
    expect(trash.list()).toHaveLength(0)
    expect(store.shown().map((j) => j.id)).not.toContain(job.id)
    expect(() => store.get(job.id)).toThrow('That job isn’t there any more.')
    expect(await hashes(job.folder)).toEqual(folder)
    expect(await records()).toEqual(recs)
    expect(await money()).toEqual(before)
    // And after a restart.
    await restart()
    expect(store.find(job.id)?.removed).toEqual({ at: now })
    expect(store.shown()).toHaveLength(0)
    expect(await hashes(job.folder)).toEqual(folder)
    expect(await money()).toEqual(before)
  })

  it('the confirmation says what stays and what Empty Trash does', () => {
    const t = trashJobText('RC18 W')
    expect(t).toContain('Nothing in its folder is moved, renamed or deleted')
    expect(t).toContain('Its spending stays counted in Billing and the batch budget')
    expect(t).toContain('its recipes stay on the sent lists')
    expect(t).toContain(
      'Emptying the Trash later only removes it from the Trash list; the app keeps its small records, and never touches its folder: that’s yours to delete by hand.'
    )
  })

  it('a job in the Trash keeps its name; a removed one frees it (a new job still needs a new folder)', async () => {
    await done(1)
    await moveToTrash()
    await expect(store.create('recipe TEST a')).rejects.toThrow(
      'There’s already a job named “recipe TEST a” (in the Trash).'
    )
    await emptyTrash()
    // The name is free, but its folder is still there: never reused.
    await expect(store.create('Recipe test A')).rejects.toThrow(
      'A folder named “Recipe test A” is already in the main folder.'
    )
    await rename(job.folder, join(main, 'Old A'))
    const again = await store.create('Recipe test A')
    expect(again.id).not.toBe(job.id)
    expect(store.shown().map((j) => j.id)).toEqual([again.id])
    // The removed job's records are still there.
    expect((await stat(join(store.jobDir(job.id), 'log.ndjson'))).isFile()).toBe(true)
  })

  it('a job in the Trash or removed never pauses the other jobs, even if its records break', async () => {
    await done(1)
    await moveToTrash()
    await writeFile(join(store.jobDir(job.id), 'log.ndjson'), 'not json\n')
    await restart()
    expect(store.stoppedJob()).toBeNull()
  })

  it('a job marked as trashed with no Trash item (the app closed in between) is back on the Batch page', async () => {
    await done(1)
    await store.markTrashed(job.id, 'no-such-item', now)
    expect(store.shown()).toHaveLength(0)
    await restart()
    expect(store.find(job.id)?.trashed).toBeUndefined()
    expect(store.shown().map((j) => j.id)).toEqual([job.id])
  })

  it('Restore and Empty act only on a job marked with that Trash item', async () => {
    await done(1)
    const item = await moveToTrash()
    const rec = { id: job.id, name: job.name, folder: job.folder, item: 'another-item' }
    await svc.untrash(rec)
    await svc.removeTrashed(rec)
    expect(store.find(job.id)?.trashed?.item).toBe(item.id)
    expect(store.find(job.id)?.removed).toBeUndefined()
  })

  it('the Batch page’s thumbnails: none for a job in the Trash or removed (as for an unknown job)', async () => {
    await done(1)
    expect(await store.thumbFile(job.id, 'RS-000001')).toBeInstanceOf(Buffer)
    const item = await moveToTrash()
    expect(await store.thumbFile(job.id, 'RS-000001')).toBeNull()
    await trash.restore([item.id])
    expect(await store.thumbFile(job.id, 'RS-000001')).toBeInstanceOf(Buffer)
    await moveToTrash()
    await emptyTrash()
    expect(await store.thumbFile(job.id, 'RS-000001')).toBeNull()
    expect(await store.thumbFile('no-such-job', 'RS-000001')).toBeNull()
  })

  it('studio-batch:// never lets the window keep a thumbnail, so a job moved to the Trash shows none at once', async () => {
    await done(1)
    // The route the app registers (index.ts), over this store.
    handleBatchProtocol((jobId, recipeId) => store.thumbFile(jobId, recipeId))
    const get = proto.handlers.get('studio-batch')!
    const url = `studio-batch://${job.id}/RS-000001?v=abc`
    const ok = await get({ url })
    expect(ok.status).toBe(200)
    // Not cacheable: every request reaches the Trash check, never the window's cache.
    expect(ok.headers.get('Cache-Control')).toBe('no-store')
    await moveToTrash()
    expect((await get({ url })).status).toBe(404)
  })

  it('an Empty Trash the app closed in the middle of is finished at the next start, before the batch service exists', async () => {
    await done(1)
    const item = await moveToTrash()
    // The app closed after the delete was recorded, before it was done.
    await writeFile(
      join(data, 'trash-journal.json'),
      JSON.stringify({ op: 'delete', ids: [item.id], at: now })
    )
    // At start the Trash is loaded (and its journal finished) before the batch service is made.
    const early = new TrashService({
      path: join(data, 'trash.json'),
      roots: () => [data, library],
      db,
      libraryDir: () => library,
      now: () => now,
      batchJobs: batchTrashHooks(
        store,
        () => undefined,
        () => now
      )
    })
    await early.load()
    expect(early.list()).toHaveLength(0)
    expect(store.find(job.id)?.removed).toEqual({ at: now })
    expect(store.find(job.id)?.trashed).toBeUndefined()
    // Nothing of it was deleted.
    expect((await stat(join(store.jobDir(job.id), 'log.ndjson'))).isFile()).toBe(true)
    expect((await stat(join(job.folder, 'masters', 'RS-000001.jpg'))).isFile()).toBe(true)
  })

  it('an interrupted Empty Trash with jobs.json unreadable changes nothing; a start that can read it finishes it', async () => {
    await done(1)
    const item = await moveToTrash()
    await writeFile(
      join(data, 'trash-journal.json'),
      JSON.stringify({ op: 'delete', ids: [item.id], at: now })
    )
    const jobsPath = join(store.dir(), 'jobs.json')
    const good = await readFile(jobsPath)
    // The job list can't be read at this start (damaged).
    await writeFile(jobsPath, 'not json')
    const start = async (): Promise<TrashService> => {
      store = new BatchStore(data, () => main)
      await store.load()
      const t = new TrashService({
        path: join(data, 'trash.json'),
        roots: () => [data, library],
        db,
        libraryDir: () => library,
        now: () => now,
        batchJobs: batchTrashHooks(
          store,
          () => undefined,
          () => now
        )
      })
      await t.load()
      // As at start: a mark with no Trash item comes back (never while the list can't be read).
      await store.untrashOrphans(new Set(t.list().map((i) => i.id)))
      return t
    }
    const first = await start()
    expect(store.jobsProblem).toBeTruthy()
    // Nothing changed: the entry is still in the Trash, the journal still there, jobs.json as it was.
    expect(first.list().map((i) => i.id)).toEqual([item.id])
    expect((await stat(join(data, 'trash-journal.json'))).isFile()).toBe(true)
    expect(await readFile(jobsPath, 'utf8')).toBe('not json')
    // Readable again: the next start finishes the Empty Trash.
    await writeFile(jobsPath, good)
    const second = await start()
    expect(store.jobsProblem).toBeNull()
    expect(second.list()).toHaveLength(0)
    expect(store.find(job.id)?.removed).toEqual({ at: now })
    expect(store.find(job.id)?.trashed).toBeUndefined()
    expect(store.shown()).toHaveLength(0)
    await expect(stat(join(data, 'trash-journal.json'))).rejects.toThrow()
  })

  it('a refused move never touches a hold that’s still there', async () => {
    await sendNext(1)
    const held = spend.heldNow(undefined, 'batch')
    expect(held).toBeGreaterThan(0)
    await expect(moveToTrash()).rejects.toThrow()
    expect(spend.heldNow(undefined, 'batch')).toBe(held)
  })
})
