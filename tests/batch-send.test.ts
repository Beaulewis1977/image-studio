// Batch from spreadsheet (Phase 15): sending chunks, following them and the
// money hold, at every point the app could close. Fake OpenAI server and
// temp folders only: nothing here reaches a real API.

import { mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BatchService,
  holdKey,
  jobKey,
  NO_JOB_KEY,
  NOT_FOUND_AFTER_MS,
  BATCH_CARD,
  SET_ASIDE,
  SPEND_UNREADABLE,
  type JobOps
} from '../src/main/batch/service'
import { BatchStore, mainFolderProblem } from '../src/main/batch/store'
import { BatchResults } from '../src/main/batch/results'
import { runCheck } from '../src/main/batch/check'
import { headerOf, type ChunkRecord } from '../src/main/batch/log'
import { SpendLedger } from '../src/main/chat/spend'
import { checkApiBase } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { createOpenAIBatchOps } from '../src/main/providers/openai/batch'
import { OpenAIClient } from '../src/main/providers/openai/client'
import type { ImageBatchOps } from '../src/main/providers/types'
import {
  RESEND_WARNING,
  resendWarning,
  type BatchJob,
  type BatchKey,
  type ChunkPlan,
  type ColumnMap
} from '../src/shared/batch'
import { DEFAULT_SETTINGS, type SpendingSettings } from '../src/shared/types'
import { finishBatch } from '../tools/fake-openai/batches'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'
import { makeTemp, removeTemp } from './helpers'
import { longestBlock } from './event-loop'

const COLS: ColumnMap = {
  recipe_id: 'recipe_id',
  title: 'title',
  visual_description: 'visual_description',
  ingredient_names: 'ingredient_names'
}

let fake: FakeOpenAI
let dir = ''
let data = ''
let main = ''
let store: BatchStore
let spend: SpendLedger
let spending: SpendingSettings
let ops: ImageBatchOps
let svc: BatchService
let job: BatchJob
let now = Date.now()
let ended: string[] = []
const KEY: BatchKey = { id: 'k1', fp: 'fp-k1', name: 'Personal' }
/** A record file holding only its header line (as a new job's are). */
const HEADER = {
  log: `${JSON.stringify(headerOf('log'))}\n`,
  sent: `${JSON.stringify(headerOf('sent'))}\n`
}
/** The job's ops (a test can swap in its own keys). */
let opsFor: (j: BatchJob) => JobOps = () => ({ ops, key: KEY })

function service(): BatchService {
  return new BatchService({
    store,
    spend,
    opsFor: (j) => opsFor(j),
    spending: () => spending,
    dataDir: data,
    now: () => now,
    results: async (_j, c) => {
      ended.push(c.id)
    }
  })
}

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
  svc = service()
  await svc.resume()
}

beforeEach(async () => {
  fake = await startFakeOpenAI()
  dir = await makeTemp('batch-send')
  data = join(dir, 'ImageStudio')
  main = join(dir, 'Batch')
  await mkdir(main)
  now = Date.now()
  ended = []
  opsFor = () => ({ ops, key: KEY })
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
      ...[1, 2, 3, 4, 5].map((i) => `RS-00000${i},Dish ${i},"Plated, warm",a | b`)
    ].join('\n')
  )
  expect(await store.import(job.id, csv, COLS)).toMatchObject({ ok: true, rows: 5 })
})

afterEach(async () => {
  svc.stop()
  await fake.close()
  await removeTemp(dir)
})

const send = async (size = 3): Promise<ChunkRecord> => {
  const plan = await svc.plan(job.id, { kind: 'next', size })
  return svc.send(job.id, { kind: 'next', size }, plan.token)
}
const status = async (id: string): Promise<string> => (await store.log(job.id)).statusOf(id)
const chunkOf = async (id: string): Promise<ChunkRecord> => (await store.log(job.id)).chunk(id)!
const batches = (): string[] => [...fake.batches.batches.keys()]

describe('a chunk’s estimate', () => {
  it('is the batch price at 1600 × 1200, and its bound is never less', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    expect(plan).toMatchObject({ count: 3, firstIds: ['RS-000001', 'RS-000002', 'RS-000003'] })
    expect(plan.problems).toEqual([])
    // 189 output tokens at $15/M per image, plus the prompt at $2.50/M.
    const out = (3 * 189 * 15) / 1e6
    expect(plan.estimateUsd).toBeGreaterThan(out)
    expect(plan.estimateUsd).toBeLessThan(out + 0.01)
    expect(plan.boundUsd).toBeGreaterThanOrEqual(plan.estimateUsd)
    expect(plan.check.blocks).toEqual([])
  })
  it('names the budget that blocks it: batch, OpenAI or overall (no override)', async () => {
    spending.batch = { enabled: true, usd: 0.001, hardStop: true }
    let plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    expect(plan.check.blocks.map((b) => b.scope)).toEqual(['batch'])
    expect(plan.check.blocks[0].message).toMatch(/batch budget of \$0\.001.*Settings → Batch/)
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, plan.token)).rejects.toThrow(
      /batch budget/
    )
    spending.batch = { enabled: true, usd: 25, hardStop: true }
    spending.providers.openai = {
      ...spending.providers.openai,
      budget: { enabled: true, usd: 0.001, hardStop: true }
    }
    spending.overall = { enabled: true, usd: 0.001, hardStop: true }
    plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    expect(plan.check.blocks.map((b) => b.label)).toEqual(['Overall', 'OpenAI'])
    expect(plan.check.blocks[1].message).toMatch(/OpenAI budget.*Settings → Billing & budget/)
    expect(fake.batches.files.size).toBe(0)
  })
  it('the batch budget is always on and always a hard stop (even with an older switch or “hard stop” off)', async () => {
    spending.batch = { enabled: false, usd: 0.001, hardStop: false }
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    expect(plan.check.blocks.map((b) => b.scope)).toEqual(['batch'])
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, plan.token)).rejects.toThrow(
      /batch budget/
    )
    expect(fake.batches.files.size).toBe(0)
  })
  it('the daily cap never counts a batch', async () => {
    spending.dailyCap = { enabled: true, usd: 0.0001 }
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    expect(plan.check.blocks).toEqual([])
    await svc.send(job.id, { kind: 'next', size: 3 }, plan.token)
    expect(spend.today().reserved).toBe(0)
  })
})

describe('sending', () => {
  it('records the chunk, holds its bound, uploads the lines and makes the batch', async () => {
    const c = await send(3)
    expect(c.state).toBe('submitted')
    expect(batches()).toEqual([c.batchId])
    expect(fake.batches.sent.get('RS-000002')).toEqual({
      model: 'gpt-image-2.5-sunburst-2026-09-08',
      prompt: expect.stringContaining('Dish 2'),
      size: '1600x1200',
      quality: 'low',
      output_format: 'jpeg',
      output_compression: 100,
      n: 1
    })
    const b = fake.batches.batches.get(c.batchId!)!.obj
    expect(b).toMatchObject({
      endpoint: '/v1/images/generations',
      completion_window: '24h',
      metadata: { app: 'image-studio', job: job.id, chunk: c.id }
    })
    expect(await status('RS-000001')).toBe('sent')
    expect(await status('RS-000004')).toBe('unsent')
    // The hold: the batch budget, OpenAI's and the overall one; never the daily cap.
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    expect(spend.heldNow('openai')).toBeCloseTo(c.bound, 10)
    expect(spend.today().reserved).toBe(0)
    const line = spend.budgets(['openai']).find((x) => x.scope === 'batch')!
    expect(line.reservedUsd).toBeCloseTo(c.bound, 10)
    // The input file was removed from the data folder once the batch was made.
    expect(await readdir(join(store.jobDir(job.id), 'tmp'))).toEqual([])
    // Settings are fixed now.
    await expect(store.update(job.id, { quality: 'medium' })).rejects.toThrow(/fixed/)
  })
  it('never sends a recipe twice: one open chunk per job, and sent rows aren’t picked again', async () => {
    await send(3)
    const plan = await svc.plan(job.id, { kind: 'next', size: 5 })
    expect(plan.problems[0]).toMatch(/Chunk 1 isn’t finished/)
    await expect(svc.send(job.id, { kind: 'next', size: 5 }, plan.token)).rejects.toThrow(/Chunk 1/)
    expect(batches()).toHaveLength(1)
    // Another job can use the same recipes ("never twice" is per job).
    const other = await store.create('Recipe test B')
    const csv = join(dir, 'b.csv')
    await writeFile(
      csv,
      'recipe_id,title,visual_description,ingredient_names\nRS-000001,Dish 1,,\n'
    )
    await store.import(other.id, csv, COLS)
    const p2 = await svc.plan(other.id, { kind: 'next', size: 5 })
    expect(p2).toMatchObject({ count: 1, problems: [] })
  })
  it('refuses a stale estimate', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    await expect(svc.send(job.id, { kind: 'next', size: 2 }, plan.token)).rejects.toThrow(
      /changed since its estimate/
    )
    expect(fake.batches.files.size).toBe(0)
    expect((await store.log(job.id)).allChunks()).toEqual([])
  })
  it('an upload that fails sends nothing and holds nothing', async () => {
    fake.batches.failUploads = true
    await expect(send(3)).rejects.toThrow(/Nothing was sent/)
    const [c] = (await store.log(job.id)).allChunks()
    expect(c.state).toBe('not-sent')
    expect(batches()).toEqual([])
    expect(spend.heldNow()).toBe(0)
    // On the sent lists before the upload: never picked by Next again.
    expect(await status('RS-000001')).toBe('unknown')
    expect(await status('RS-000004')).toBe('unsent')
  })
  it('a batch OpenAI refuses (4xx) is not sent', async () => {
    fake.batches.nextCreate = '400'
    await expect(send(3)).rejects.toThrow(/refused/)
    expect((await store.log(job.id)).allChunks()[0].state).toBe('not-sent')
    expect(spend.heldNow()).toBe(0)
  })
  it('no answer to the create: found by its metadata if it was made', async () => {
    fake.batches.nextCreate = 'made-500'
    const c = await send(3)
    expect(c.state).toBe('submitted')
    expect(batches()).toEqual([c.batchId])
    expect(spend.heldNow('openai')).toBeCloseTo(c.bound, 10)
  })
  it('no answer to the create, and not found: unknown (may be paid), never sent again by Next or Retry', async () => {
    fake.batches.nextCreate = '500'
    const c = await send(3)
    expect(c.state).toBe('uploaded')
    expect(await status('RS-000001')).toBe('sending')
    await svc.tick()
    expect((await chunkOf(c.id)).state).toBe('uploaded')
    now += NOT_FOUND_AFTER_MS + 1
    await svc.tick()
    // If in doubt, never send again: it may have been made (and be paid).
    expect((await chunkOf(c.id)).state).toBe('unknown')
    expect(await status('RS-000001')).toBe('unknown')
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    expect((await svc.plan(job.id, { kind: 'next', size: 5 })).firstIds).toEqual([
      'RS-000004',
      'RS-000005'
    ])
    expect((await svc.plan(job.id, { kind: 'retry' })).count).toBe(0)
    // Still held after a restart, in every month after (until you resolve it), and still unknown.
    await restart()
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    now += 70 * 86_400_000
    await restart()
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    // Only "Send these again" (warned: they may be paid twice) or Redo selected picks them.
    const again = await svc.plan(job.id, { kind: 'again' })
    expect(again.firstIds).toEqual(['RS-000001', 'RS-000002', 'RS-000003'])
    const redo = await svc.plan(job.id, { kind: 'redo', ids: ['RS-000002'] })
    expect(redo.firstIds).toEqual(['RS-000002'])
    expect(batches()).toEqual([])
    // Resolved: no longer held (after a restart too); its recipes stay unknown.
    expect((await svc.resolve(job.id, c.id)).resolvedAt).toBeDefined()
    expect(spend.heldNow(undefined, 'batch')).toBe(0)
    await restart()
    expect(spend.heldNow(undefined, 'batch')).toBe(0)
    expect(await status('RS-000001')).toBe('unknown')
  })
  it('the limits are checked a last time right before the batch is made (after the upload)', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const real = ops
    // You lower the batch budget while the chunk uploads.
    ops = {
      ...real,
      uploadInput: async (file) => {
        const id = await real.uploadInput(file)
        spending.batch = { enabled: true, usd: 0.001, hardStop: true }
        return id
      }
    }
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, plan.token)).rejects.toThrow(
      /Your limits changed; ask again/
    )
    expect(batches()).toEqual([])
    expect((await store.log(job.id)).allChunks()[0].state).toBe('not-sent')
    expect(spend.heldNow()).toBe(0)
    expect(await status('RS-000001')).toBe('unknown')
  })
  it('batch spend is always treated as billed to card (no credit split); a chat’s split is unchanged', async () => {
    spending.providers.openai = {
      ...spending.providers.openai,
      credit: {
        ...spending.providers.openai.credit,
        enabled: true,
        monthlyUsd: 100,
        renewalDay: 1,
        balance: { usd: 100, at: now - 60_000 },
        paidFallback: true
      }
    }
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    expect(plan.check.card.cardUsd).toBeCloseTo(plan.boundUsd, 10)
    expect(plan.check.card.notes).toEqual([BATCH_CARD])
    // A chat request still counts on the credit, as before.
    const chat = 0.01
    const card = spend.snapshot({
      lines: [
        {
          category: 'chat',
          model: { provider: 'openai', model: 'm' },
          unit: 'input_token',
          quantity: 1,
          usd: chat
        }
      ],
      usd: chat,
      unknown: false
    }).card
    expect(card.cardUsd).toBe(0)
  })
  it('an OK covers each prompt: a newer CSV that changes one (same length) asks again', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const csv = join(dir, 'r2.csv')
    await writeFile(
      csv,
      [
        'recipe_id,title,visual_description,ingredient_names',
        ...[1, 2, 3, 4, 5].map(
          (i) => `RS-00000${i},${i === 2 ? 'Dosh' : 'Dish'} ${i},"Plated, warm",a | b`
        )
      ].join('\n')
    )
    expect(await svc.import(job.id, csv, COLS)).toMatchObject({ ok: true })
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, plan.token)).rejects.toThrow(
      /changed since its estimate/
    )
    expect(fake.batches.files.size).toBe(0)
  })
  it('one lock per send: no import, settings change or other send until the batch is made', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const real = ops
    let go: () => void = () => undefined
    const upload = new Promise<void>((r) => (go = r))
    ops = {
      ...real,
      uploadInput: async (file) => {
        await upload
        return real.uploadInput(file)
      }
    }
    const sending = svc.send(job.id, { kind: 'next', size: 3 }, plan.token)
    await expect(svc.import(job.id, join(dir, 'r.csv'), COLS)).rejects.toThrow(
      /Wait until the chunk being sent is done/
    )
    await expect(svc.update(job.id, { quality: 'medium' })).rejects.toThrow(
      /Wait until the chunk being sent is done/
    )
    await expect(svc.send(job.id, { kind: 'next', size: 1 }, plan.token)).rejects.toThrow(
      /Wait until the chunk being sent is done/
    )
    go()
    expect((await sending).state).toBe('submitted')
    expect(store.get(job.id).quality).toBe('low')
    expect(batches()).toHaveLength(1)
  })
  it('a 50,000-image chunk’s estimate never blocks the app for long', async () => {
    const big = await store.create('Big')
    const csv = join(dir, 'big.csv')
    const lines = ['recipe_id,title,visual_description,ingredient_names']
    for (let i = 1; i <= 50_000; i++)
      lines.push(`RS-${String(i).padStart(6, '0')},Dish ${i},"Plated, warm",a | b`)
    await writeFile(csv, lines.join('\n'))
    await svc.import(big.id, csv, COLS)
    let plan: Awaited<ReturnType<typeof svc.plan>> | undefined
    const block = await longestBlock(async () => {
      plan = await svc.plan(big.id, { kind: 'next', size: 50_000 })
    })
    expect(plan?.count).toBe(50_000)
    expect(block).toBeLessThan(250)
  }, 60_000)
})

describe('after a restart', () => {
  it('a chunk that was never uploaded is not sent, and holds nothing', async () => {
    const l = await store.log(job.id)
    await l.put({
      id: 'c-prep',
      jobId: job.id,
      seq: 1,
      kind: 'next',
      ids: ['RS-000001'],
      hashes: ['h'],
      estimate: 0.004,
      bound: 0.005,
      state: 'preparing',
      createdAt: now
    })
    await restart()
    expect((await chunkOf('c-prep')).state).toBe('not-sent')
    expect(spend.heldNow()).toBe(0)
    expect(await status('RS-000001')).toBe('unsent')
  })
  it('an uploaded chunk whose batch was made is followed, never made again', async () => {
    fake.batches.nextCreate = 'made-500'
    // The app closes right after the upload: the create's answer never arrives.
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    const c = await svc.send(job.id, { kind: 'next', size: 2 }, plan.token)
    const l = await store.log(job.id)
    await l.put({ ...c, state: 'uploaded', batchId: undefined, remote: undefined })
    await restart()
    expect(spend.heldNow('openai')).toBeCloseTo(c.bound, 10)
    await svc.tick()
    const again = await chunkOf(c.id)
    expect(again.state).toBe('submitted')
    expect(again.batchId).toBe(c.batchId)
    expect(batches()).toHaveLength(1)
  })
  it('a submitted chunk is held again and checked; when it ends its results are read', async () => {
    const c = await send(3)
    await restart()
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    await svc.tick()
    expect((await chunkOf(c.id)).state).toBe('submitted')
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    const done = await chunkOf(c.id)
    expect(done.state).toBe('downloaded')
    expect(done.remote).toMatchObject({ status: 'completed', total: 3, completed: 3 })
    expect(done.remote?.resultsExpireAt).toBeGreaterThan(now + 29 * 86_400_000)
    expect(ended).toEqual([c.id])
    // Still held until its results are settled.
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    expect(spend.heldNow()).toBeCloseTo(c.bound, 10)
    expect(holdKey(c.id)).toBe(`batch:${c.id}`)
  })
  it('a batch OpenAI refused after validation never ran: not sent, nothing held', async () => {
    const c = await send(3)
    Object.assign(fake.batches.batches.get(c.batchId!)!.obj, {
      status: 'failed',
      errors: {
        object: 'list',
        data: [
          { code: 'token_limit_exceeded', line: null, message: 'Enqueued token limit reached.' }
        ]
      }
    })
    await svc.tick()
    const after = await chunkOf(c.id)
    expect(after.state).toBe('not-sent')
    expect(after.error).toMatch(/Enqueued token limit/)
    expect(spend.heldNow()).toBe(0)
    // On the sent lists: only Send these again (or Redo) sends it again.
    expect(await status('RS-000001')).toBe('unknown')
  })
})

describe('cancel', () => {
  it('asks OpenAI to cancel; the chunk stays open until it ends', async () => {
    const c = await send(3)
    const after = await svc.cancel(job.id, c.id)
    expect(after.remote?.status).toBe('cancelling')
    expect(after.state).toBe('submitted')
    expect(spend.heldNow()).toBeCloseTo(c.bound, 10)
  })
  it('a late answer never reopens a chunk that ended meanwhile', async () => {
    const c = await send(3)
    const real = ops
    ops = {
      ...real,
      cancel: async (id) => {
        const info = await real.cancel(id)
        // Meanwhile the batch ended and the app started saving its results.
        finishBatch(fake.batches, c.batchId!)
        await svc.tick()
        return info
      }
    }
    const after = await svc.cancel(job.id, c.id)
    expect(after.state).toBe('downloaded')
    expect((await chunkOf(c.id)).state).toBe('downloaded')
    // And a state never goes back.
    const l = await store.log(job.id)
    expect(await l.put({ ...c, state: 'submitted' })).toBe(false)
    expect((await chunkOf(c.id)).state).toBe('downloaded')
  })
  it('one status writer: two changes at once are checked in turn (a late one never reopens)', async () => {
    const c = await send(3)
    const l = await store.log(job.id)
    // Both start from "submitted": the ending is written first, the late answer after it.
    const [ended, late] = await Promise.all([
      l.put({ ...c, state: 'downloaded' }),
      l.put({ ...c, state: 'submitted', remote: { ...c.remote!, status: 'cancelling' } })
    ])
    expect([ended, late]).toEqual([true, false])
    expect((await chunkOf(c.id)).state).toBe('downloaded')
    await restart()
    expect((await chunkOf(c.id)).state).toBe('downloaded')
  })
})

describe('your OK is the exact upload', () => {
  it('the request file is made at the estimate, and exactly that file is uploaded', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const tmp = join(store.jobDir(job.id), 'tmp')
    const [name] = await readdir(tmp)
    const made = await readFile(join(tmp, name))
    const real = ops
    let sent: Buffer | null = null
    ops = {
      ...real,
      uploadInput: async (file) => {
        sent = Buffer.from(file)
        return real.uploadInput(file)
      }
    }
    await svc.send(job.id, { kind: 'next', size: 3 }, plan.token)
    expect(sent).toEqual(made)
    // Used: removed (the app's own temp file).
    expect(await readdir(tmp)).toEqual([])
  })
  it('a request file changed since the estimate is never uploaded: ask again', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const tmp = join(store.jobDir(job.id), 'tmp')
    const [name] = await readdir(tmp)
    await writeFile(join(tmp, name), '{"custom_id":"RS-000001","method":"POST"}\n', { flag: 'a' })
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, plan.token)).rejects.toThrow(
      /changed since its estimate/
    )
    expect(fake.batches.files.size).toBe(0)
    expect((await store.log(job.id)).allChunks()).toEqual([])
  })
  it('a settings change after the estimate asks again (even one that leaves the requests alike)', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    await svc.update(job.id, { webp: true })
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, plan.token)).rejects.toThrow(
      /changed since its estimate/
    )
    expect(fake.batches.files.size).toBe(0)
  })
  it('a job is style text only: every request makes an image from a prompt (no input images)', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const tmp = join(store.jobDir(job.id), 'tmp')
    const text = await readFile(join(tmp, (await readdir(tmp))[0]), 'utf8')
    const lines = text.trim().split('\n')
    for (const l of lines) {
      const x = JSON.parse(l) as { url: string; body: Record<string, unknown> }
      expect(x.url).toBe('/v1/images/generations')
      expect(Object.keys(x.body).sort()).toEqual(
        ['model', 'n', 'output_compression', 'output_format', 'prompt', 'quality', 'size'].sort()
      )
    }
    expect(plan.count).toBe(3)
  })
})

describe('“changed since its estimate” names what changed (1.8.1: the message only)', () => {
  const r2 = async (): Promise<string> => {
    const csv = join(dir, 'r2.csv')
    await writeFile(
      csv,
      [
        'recipe_id,title,visual_description,ingredient_names',
        ...[1, 2, 3, 4, 5].map((i) => `RS-00000${i},Dish ${i},"Plated, warm",a | b`)
      ].join('\n')
    )
    return csv
  }
  // Every change that refused in 1.8.0 still refuses (nothing uploaded, no
  // chunk), now saying what changed.
  const cases: [string, (plan: ChunkPlan) => Promise<string | void>, string][] = [
    ['quality', async () => void (await svc.update(job.id, { quality: 'medium' })), 'the quality'],
    [
      'model',
      async () => void (await svc.update(job.id, { model: 'gpt-image-2.5-flare-2026-09-08' })),
      'the model'
    ],
    [
      'template',
      async () => void (await svc.update(job.id, { template: '{title} on a plate. {style}' })),
      'the prompt template'
    ],
    ['style', async () => void (await svc.update(job.id, { style: 'Warm light.' })), 'the style'],
    ['WebP copies', async () => void (await svc.update(job.id, { webp: true })), 'WebP copies'],
    [
      'two changes',
      async () => {
        await svc.update(job.id, { quality: 'medium' })
        await svc.update(job.id, { webp: true, webpLarge: true })
      },
      'the quality, WebP copies and large WebP copies'
    ],
    [
      'settings saved with nothing different',
      async () => void (await svc.update(job.id, { quality: 'low' })),
      'the job’s settings'
    ],
    ['the CSV', async () => void (await svc.import(job.id, await r2(), COLS)), 'the CSV'],
    [
      'the budgets',
      async (plan) => {
        // The chunk now reaches the overall budget's 75% warning (no hard
        // stop, so it isn't blocked): the estimate's budgets changed.
        spending.overall = { enabled: true, usd: plan.boundUsd / 0.8, hardStop: false }
      },
      'the budgets (a limit, or spending since)'
    ],
    [
      'the request file',
      async () => {
        const tmp = join(store.jobDir(job.id), 'tmp')
        const [name] = await readdir(tmp)
        await writeFile(join(tmp, name), '{"custom_id":"RS-000001"}\n', { flag: 'a' })
      },
      'the request file'
    ]
  ]
  it.each(cases)('%s: refused, nothing sent, and named', async (_n, change, what) => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    expect(plan.problems).toEqual([])
    await change(plan)
    const err = await svc.send(job.id, { kind: 'next', size: 3 }, plan.token).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe(
      `The chunk changed since its estimate: ${what} changed. Look at the estimate again.`
    )
    expect(fake.batches.files.size).toBe(0)
    expect((await store.log(job.id)).allChunks()).toEqual([])
  })

  it('other recipes than the estimate’s: refused, named', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    await expect(svc.send(job.id, { kind: 'next', size: 2 }, plan.token)).rejects.toThrow(
      'The chunk changed since its estimate: the recipes in the chunk changed. Look at the estimate again.'
    )
    expect(fake.batches.files.size).toBe(0)
  })

  it('an estimate that isn’t the latest (a newer one, or after a restart): refused, said so', async () => {
    const older = await svc.plan(job.id, { kind: 'next', size: 2 })
    await svc.plan(job.id, { kind: 'next', size: 3 })
    const latest =
      'The chunk changed since its estimate: it isn’t the latest estimate any more (a newer one was made, or the app restarted). Look at the estimate again.'
    await expect(svc.send(job.id, { kind: 'next', size: 2 }, older.token)).rejects.toThrow(latest)
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    await restart()
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, plan.token)).rejects.toThrow(latest)
    expect(fake.batches.files.size).toBe(0)
  })

  it('a refused CSV import drops the OK (as in 1.8.0) and says it was refused, never “the CSV changed”', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const bad = join(dir, 'dup.csv')
    await writeFile(
      bad,
      'recipe_id,title,visual_description,ingredient_names\nRS-000001,A,,\nrs-000001,B,,\n'
    )
    expect(await svc.import(job.id, bad, COLS)).toMatchObject({ ok: false })
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, plan.token)).rejects.toThrow(
      'Your estimate was dropped when a CSV import was refused (nothing in the job changed). Look at the estimate again.'
    )
    expect(fake.batches.files.size).toBe(0)
  })

  it('a refused import with no estimate shown drops nothing, and names nothing', async () => {
    const bad = join(dir, 'dup.csv')
    await writeFile(
      bad,
      'recipe_id,title,visual_description,ingredient_names\nRS-000001,A,,\nrs-000001,B,,\n'
    )
    expect(await svc.import(job.id, bad, COLS)).toMatchObject({ ok: false })
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, 'not-an-ok')).rejects.toThrow(
      'it isn’t the latest estimate any more'
    )
  })

  it('a new estimate after a change sends as usual (what dropped the old one is forgotten)', async () => {
    await svc.plan(job.id, { kind: 'next', size: 3 })
    await svc.update(job.id, { webp: true })
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const c = await svc.send(job.id, { kind: 'next', size: 3 }, plan.token)
    expect(c.ids).toHaveLength(3)
  })
})

describe('one job, one key', () => {
  it('a job keeps the key it was first sent with (by fingerprint); removed, it pauses; the same key added again resumes it', async () => {
    const used: string[] = []
    // Saved keys by id; a job finds its own by fingerprint.
    let saved: BatchKey[] = [
      { id: 'a', fp: 'fp-a', name: 'Personal' },
      { id: 'b', fp: 'fp-b', name: 'Work' }
    ]
    let active = 'a'
    const find = (fp?: string): BatchKey | null =>
      saved.find((k) => (fp === undefined ? k.id === active : k.fp === fp)) ?? null
    const opsByKey = new Map<string, ImageBatchOps>()
    opsFor = (j) => {
      const r = jobKey(j, find)
      if ('problem' in r) return { ops: null, problem: r.problem }
      let o = opsByKey.get(r.key.fp)
      if (!o) {
        const fp = r.key.fp
        const c = new OpenAIClient({
          base: checkApiBase(fake.base, true),
          fetcher: createFetcher(fetch),
          streamFetcher: createStreamFetcher(fetch),
          getKey: async () => {
            used.push(fp)
            return `sk-fake-ok-batchkey${fp}0000001`
          }
        })
        o = createOpenAIBatchOps(() => c)
        opsByKey.set(fp, o)
      }
      return { ops: o, key: r.key }
    }
    const c = await send(3)
    expect(store.get(job.id).key).toEqual(saved[0])
    // Another key in use now: this job still goes with its own.
    active = 'b'
    used.length = 0
    await svc.tick()
    expect(used).toEqual(['fp-a'])
    // Its key removed: the job pauses (nothing sent or checked) and says so.
    saved = saved.filter((k) => k.id !== 'a')
    used.length = 0
    await svc.tick()
    expect(used).toEqual([])
    expect(svc.problems.get(c.id)).toMatch(/“Personal”\) isn’t saved any more/)
    expect((await svc.plan(job.id, { kind: 'next', size: 1 })).problems).toContainEqual(
      expect.stringMatching(/so the job is paused/)
    )
    // The same key added again (a new id, the same fingerprint): the job goes on.
    saved.push({ id: 'a2', fp: 'fp-a', name: 'Personal again' })
    await svc.tick()
    expect(used).toEqual(['fp-a'])
    expect(svc.problems.get(c.id)).toBeUndefined()
  })
  it('a job that sent with no key recorded (an earlier build) is paused and sends nothing', async () => {
    const find = (): BatchKey => KEY
    expect(jobKey({ ...store.get(job.id), locked: true, key: undefined }, find)).toEqual({
      problem: NO_JOB_KEY
    })
    // A job that never sent takes the key in use at its first chunk.
    expect(jobKey({ ...store.get(job.id), locked: false, key: undefined }, find)).toEqual({
      key: KEY
    })
  })
})

describe('a job’s records missing or damaged', () => {
  it('a log that can’t be read stops the job: never taken as empty, nothing sent or imported', async () => {
    await send(3)
    const path = join(store.jobDir(job.id), 'log.ndjson')
    await rm(path)
    // Windows denies it, say: here, a folder where the file should be.
    await mkdir(path)
    await restart()
    const l = await store.log(job.id)
    expect(l.stopped).toMatch(/its log \(log\.ndjson/)
    expect(l.statusOf('RS-000004')).toBe('unknown')
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    expect(plan.count).toBe(0)
    expect(plan.problems[0]).toMatch(/This job is stopped: its log/)
    await expect(svc.send(job.id, { kind: 'next', size: 2 }, plan.token)).rejects.toThrow(
      /This job is stopped/
    )
    await expect(svc.import(job.id, join(dir, 'r.csv'), COLS)).rejects.toThrow(
      /This job is stopped/
    )
    expect(batches()).toHaveLength(1)
  })
  const damage = async (path: string, how: 'missing' | 'damaged'): Promise<void> => {
    if (how === 'missing') await rm(path)
    else await writeFile(path, '{"chunk":"x","ids":["RS-000001"]}\n{"chunk":', { flag: 'a' })
  }
  for (const [what, file] of [
    ['log', (): string => join(store.jobDir(job.id), 'log.ndjson')],
    ['app sent list', (): string => store.sentPath()],
    ['job folder sent list', (): string => store.jobSentPath(job)]
  ] as const)
    for (const how of ['missing', 'damaged'] as const)
      it(`a ${what} that is ${how} (the job sent a chunk) stops the job`, async () => {
        await send(3)
        await damage(file(), how)
        await restart()
        const l = await store.log(job.id)
        expect(l.stopped).toMatch(/This job is stopped/)
        expect(l.statusOf('RS-000004')).toBe('unknown')
        const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
        expect(plan.count).toBe(0)
        expect(plan.problems[0]).toMatch(/This job is stopped/)
        expect(batches()).toHaveLength(1)
      })
})

describe('the sent lists', () => {
  it('every recipe of a chunk is on both lists (synced) before the upload', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const real = ops
    const seen: string[][] = []
    ops = {
      ...real,
      uploadInput: async (file) => {
        for (const p of [store.sentPath(), store.jobSentPath(job)])
          seen.push(
            (await readFile(p, 'utf8'))
              .trim()
              .split('\n')
              .flatMap((l) => (JSON.parse(l) as { ids?: string[] }).ids ?? [])
          )
        return real.uploadInput(file)
      }
    }
    await svc.send(job.id, { kind: 'next', size: 3 }, plan.token)
    const ids = ['RS-000001', 'RS-000002', 'RS-000003']
    expect(seen).toEqual([ids, ids])
  })
  it('Next never picks a recipe on either list, even with its log lost', async () => {
    await send(3)
    // The log goes back to empty (a record from before the chunk): the lists still know.
    await writeFile(join(store.jobDir(job.id), 'log.ndjson'), HEADER.log)
    await restart()
    const plan = await svc.plan(job.id, { kind: 'next', size: 5 })
    expect(plan.firstIds).toEqual(['RS-000004', 'RS-000005'])
    // Only on the job folder's list (the app's lost that row): still never picked.
    await writeFile(store.sentPath(), HEADER.sent)
    await restart()
    expect((await svc.plan(job.id, { kind: 'next', size: 5 })).firstIds).toEqual([
      'RS-000004',
      'RS-000005'
    ])
  })
})

describe('Retry failed and Redo selected', () => {
  it('Retry picks only rows OpenAI’s error file reported; Redo only done rows (or unknown)', async () => {
    const l = await store.log(job.id)
    await store.addSent(job, { id: 'c0', seq: 1 }, ['RS-000002', 'RS-000003', 'RS-000006'], 1)
    await l.append([
      {
        t: 'fail',
        id: 'RS-000002',
        chunk: 'c0',
        code: 'batch_expired',
        message: 'Expired',
        retry: true,
        at: 1
      },
      // A completed request with no output line: paid, results lost (never Retry).
      { t: 'fail', id: 'RS-000006', chunk: 'c0', code: 'results_lost', message: 'Lost', at: 1 },
      {
        t: 'img',
        id: 'RS-000003',
        chunk: 'c0',
        batchId: 'b',
        hash: 'h',
        master: 'masters\\RS-000003.jpg',
        width: 1600,
        height: 1200,
        bytes: 1,
        sha256: 's',
        cost: 0.003,
        at: 1
      }
    ])
    const retry = await svc.plan(job.id, { kind: 'retry' })
    expect(retry.firstIds).toEqual(['RS-000002'])
    expect(await status('RS-000006')).toBe('unknown')
    const redo = await svc.plan(job.id, {
      kind: 'redo',
      ids: ['RS-000003', 'RS-000001', 'rs-000002']
    })
    expect(redo.firstIds).toEqual(['RS-000003'])
    // Next skips both.
    const next = await svc.plan(job.id, { kind: 'next', size: 5 })
    expect(next.firstIds).toEqual(['RS-000001', 'RS-000004', 'RS-000005'])
  })
  it('Next never sends a recipe that isn’t in the latest CSV', async () => {
    const csv = join(dir, 'r2.csv')
    await writeFile(
      csv,
      'recipe_id,title,visual_description,ingredient_names\nRS-000002,Dish 2,,\nRS-000003,Dish 3,,\n'
    )
    expect(await svc.import(job.id, csv, COLS)).toMatchObject({ ok: true, rows: 2, missing: 3 })
    const plan = await svc.plan(job.id, { kind: 'next', size: 5 })
    expect(plan.firstIds).toEqual(['RS-000002', 'RS-000003'])
  })
  it('refuses a recipe whose master is already in the folder (Next and Retry)', async () => {
    await mkdir(join(job.folder, 'masters'))
    await writeFile(join(job.folder, 'masters', 'RS-000001.jpg'), 'x')
    const plan = await svc.plan(job.id, { kind: 'next', size: 2 })
    expect(plan.problems[0]).toMatch(/already in masters\\ for RS-000001/)
  })
})

describe('the chat gate', () => {
  it('never asks about (or warns for) the batch budget', async () => {
    const { gateAll, spendWarnings } = await import('../src/shared/gate')
    const est = {
      lines: [
        {
          category: 'image' as const,
          model: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
          unit: 'image_output_token' as const,
          quantity: 1000,
          usd: 0.03
        }
      ],
      usd: 0.03,
      unknown: true
    }
    const batchLine = {
      scope: 'batch',
      label: 'Batch',
      range: { start: 0, end: 1 },
      limitUsd: 1,
      spentUsd: 5,
      reservedUsd: 0,
      hardStop: true
    }
    const needs = gateAll({
      estimate: est,
      spending,
      today: { spent: 0, reserved: 0 },
      budgets: [batchLine]
    })
    expect(needs.some((n) => n.reason === 'budget')).toBe(false)
    expect(spendWarnings(est, [batchLine], undefined, [75, 90])).toEqual([])
  })
})

describe('the phone', () => {
  it('has no batch channel on its allow-list', async () => {
    const { RPC } = await import('../src/main/phone/rpc')
    expect(Object.keys(RPC).filter((k) => /batch/i.test(k))).toEqual([])
    expect(Object.values(RPC).filter((m) => m.channel.startsWith('batch:'))).toEqual([])
  })
})

describe('Codex round 3', () => {
  it('the sent lists are merged as a union: Retry uses each recipe’s latest chunk across both lists and the journal', async () => {
    const l = await store.log(job.id)
    await store.addSent(job, { id: 'c0', seq: 1 }, ['RS-000002'], 1)
    await l.append([
      {
        t: 'fail',
        id: 'RS-000002',
        chunk: 'c0',
        code: 'batch_expired',
        message: 'Expired',
        retry: true,
        at: 1
      }
    ])
    expect((await svc.plan(job.id, { kind: 'retry' })).firstIds).toEqual(['RS-000002'])
    // A later chunk on the app's list only (the job folder's list never got it).
    await writeFile(
      store.sentPath(),
      `${JSON.stringify({ job: job.id, chunk: 'c9', seq: 9, ids: ['RS-000002'], at: 5 })}\n`,
      { flag: 'a' }
    )
    await restart()
    expect(await status('RS-000002')).toBe('unknown')
    expect((await svc.plan(job.id, { kind: 'retry' })).count).toBe(0)
  })
  for (const [what, body] of [
    ['an empty file', ''],
    ['no header line', '{"chunk":"c1","ids":["RS-000001"],"at":1}\n'],
    ['a row with a wrong field', `${HEADER.sent}{"chunk":"c1","ids":"RS-000001","at":1}\n`],
    ['a null row', `${HEADER.sent}null\n`]
  ] as const)
    it(`a job folder’s sent list with ${what} is damaged: the job stops (never a throw)`, async () => {
      await writeFile(store.jobSentPath(job), body)
      await restart()
      const l = await store.log(job.id)
      expect(l.stopped).toMatch(/This job is stopped: the job folder’s sent list/)
      expect(l.statusOf('RS-000001')).toBe('unknown')
      expect((await svc.plan(job.id, { kind: 'next', size: 2 })).count).toBe(0)
    })
  it('a journal row with a missing field is damaged: the job stops', async () => {
    await writeFile(
      join(store.jobDir(job.id), 'log.ndjson'),
      `${HEADER.log}{"t":"img","id":"RS-000001","chunk":"c1"}\n`
    )
    await restart()
    expect((await store.log(job.id)).stopped).toMatch(/This job is stopped: its log/)
  })
  for (const which of ['the job folder’s sent list', 'the app’s sent list', 'the journal'] as const)
    it(`${which} gone while the app is open: the send stops, and it isn’t made again`, async () => {
      const path =
        which === 'the journal'
          ? join(store.jobDir(job.id), 'log.ndjson')
          : which === 'the app’s sent list'
            ? store.sentPath()
            : store.jobSentPath(job)
      await rm(path)
      await expect(send(3)).rejects.toThrow(/Nothing was sent/)
      expect(fake.batches.files.size).toBe(0)
      await expect(stat(path)).rejects.toThrow()
    })
  it('a stopped job still holds every open or unknown chunk’s bound at a start, until it’s resolved', async () => {
    // Chunk 1 ends unknown (its batch can't be found); chunk 2 is at OpenAI.
    fake.batches.nextCreate = '500'
    const unknown = await send(2)
    now += NOT_FOUND_AFTER_MS + 1
    await svc.tick()
    expect((await chunkOf(unknown.id)).state).toBe('unknown')
    const open = await send(2)
    expect(open.state).toBe('submitted')
    // The job folder's list damaged: stopped at the next start, both still held.
    await writeFile(store.jobSentPath(job), '{"broken":', { flag: 'a' })
    await restart()
    expect((await store.log(job.id)).stopped).toMatch(/stopped/)
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(unknown.bound + open.bound, 10)
    // Resolved: no longer held (the journal is fine, so it's recorded).
    await svc.resolve(job.id, unknown.id)
    await restart()
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(open.bound, 10)
  })
  it('the exact bytes that were hashed are uploaded (the file changed meanwhile never is)', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const tmp = join(store.jobDir(job.id), 'tmp')
    const file = join(tmp, (await readdir(tmp))[0])
    const made = await readFile(file)
    // The file changes after the send read it (here: while the sent lists are written).
    const add = store.addSent.bind(store)
    store.addSent = async (...a) => {
      await writeFile(file, '{"custom_id":"other"}\n', { flag: 'a' })
      return add(...a)
    }
    const real = ops
    let sent: Buffer | null = null
    ops = {
      ...real,
      uploadInput: async (bytes) => {
        sent = Buffer.from(bytes)
        return real.uploadInput(bytes)
      }
    }
    await svc.send(job.id, { kind: 'next', size: 3 }, plan.token)
    expect(sent).toEqual(made)
  })
  it('the main folder can’t be inside the app’s data folder or the image library', async () => {
    const lib = join(dir, 'Library')
    await mkdir(join(lib, 'Batch'), { recursive: true })
    await mkdir(join(data, 'Batch'), { recursive: true })
    expect(await mainFolderProblem(join(lib, 'Batch'), [data, lib])).toMatch(/can’t be inside/)
    expect(await mainFolderProblem(data, [data, lib])).toMatch(/can’t be inside/)
    expect(await mainFolderProblem(main, [data, lib])).toBeNull()
    for (const [m, notIn] of [
      [join(data, 'Batch'), []],
      [join(lib, 'Batch'), [lib]]
    ] as const) {
      const s = new BatchStore(
        data,
        () => m,
        () => null,
        () => notIn
      )
      await s.load()
      await expect(s.create('Inside')).rejects.toThrow(/can’t be inside/)
    }
  })
  it('the recorded folders are checked again right before Create: changed, nothing is made', async () => {
    const plan = await svc.plan(job.id, { kind: 'next', size: 3 })
    const real = ops
    ops = {
      ...real,
      uploadInput: async (bytes) => {
        const id = await real.uploadInput(bytes)
        // The main folder becomes a junction to another folder meanwhile.
        const other = join(dir, 'Batch-other')
        await mkdir(join(other, 'Recipe test A'), { recursive: true })
        await rename(main, join(dir, 'Batch-old'))
        await symlink(other, main, 'junction')
        return id
      }
    }
    await expect(svc.send(job.id, { kind: 'next', size: 3 }, plan.token)).rejects.toThrow(
      /Nothing was made/
    )
    expect(batches()).toEqual([])
    expect((await store.log(job.id)).allChunks()[0].state).toBe('not-sent')
  })
  it('Cancel works while a job is paused by its folder (it touches no files)', async () => {
    const c = await send(3)
    const other = join(dir, 'Batch-other')
    await mkdir(join(other, 'Recipe test A'), { recursive: true })
    await rename(main, join(dir, 'Batch-old'))
    await symlink(other, main, 'junction')
    expect((await svc.plan(job.id, { kind: 'next', size: 1 })).problems).toContainEqual(
      expect.stringMatching(/so the job is paused/)
    )
    expect((await svc.cancel(job.id, c.id)).remote?.status).toBe('cancelling')
  })
  it('one row label: a chunk OpenAI never created is “may be paid” like any other unknown', async () => {
    fake.batches.failUploads = true
    await expect(send(3)).rejects.toThrow(/Nothing was sent/)
    fake.batches.failUploads = false
    const rows = await store.rows(job.id, 'unknown', 0)
    expect(rows.rows.map((r) => r.error)).toEqual(
      Array(3).fill(
        'Sent before, with no result on record: it may be paid. It goes again only with Send these again (it may be paid twice) or Redo selected.'
      )
    )
    expect(Object.keys(await svc.plan(job.id, { kind: 'again' }))).not.toContain('neverCreated')
  })
})

describe('Codex round 4', () => {
  it('the limits check is the very last step before Create (the folder recheck comes first), with no await between', async () => {
    const events: string[] = []
    const warnAt = spending.warnAt
    Object.defineProperty(spending, 'warnAt', {
      configurable: true,
      get() {
        events.push('limits')
        queueMicrotask(() => events.push('tick'))
        return warnAt
      }
    })
    const real = ops
    ops = {
      ...real,
      create: (...a) => {
        events.push('create')
        return real.create(...a)
      }
    }
    const c = await send(3)
    expect(c.state).toBe('submitted')
    const at = events.lastIndexOf('create')
    expect(events[at - 1]).toBe('limits')
  })
  for (const [what, row] of [
    [
      'a flag that isn’t a boolean',
      { t: 'fail', id: 'RS-000001', chunk: 'c1', code: 'x', message: 'm', retry: 1, at: 1 }
    ],
    [
      'a time that isn’t a number',
      { t: 'fail', id: 'RS-000001', chunk: 'c1', code: 'x', message: 'm', at: '2026-12-04' }
    ],
    [
      'an unknown status',
      {
        t: 'chunk',
        c: {
          id: 'c1',
          jobId: 'j',
          seq: 1,
          kind: 'next',
          ids: ['RS-000001'],
          hashes: ['h'],
          estimate: 1,
          bound: 1,
          state: 'paused',
          createdAt: 1
        }
      }
    ],
    [
      'an unknown chunk kind',
      {
        t: 'chunk',
        c: {
          id: 'c1',
          jobId: 'j',
          seq: 1,
          kind: 'later',
          ids: ['RS-000001'],
          hashes: ['h'],
          estimate: 1,
          bound: 1,
          state: 'done',
          createdAt: 1
        }
      }
    ],
    [
      'a clash flag that isn’t a boolean',
      {
        t: 'img',
        id: 'RS-000001',
        chunk: 'c1',
        batchId: 'b',
        hash: 'h',
        master: 'masters\\RS-000001.jpg',
        clash: 'no',
        width: 1,
        height: 1,
        bytes: 1,
        sha256: 's',
        cost: 0,
        at: 1
      }
    ]
  ] as const)
    it(`a journal row with ${what} is damaged: the job stops`, async () => {
      await writeFile(
        join(store.jobDir(job.id), 'log.ndjson'),
        `${HEADER.log}${JSON.stringify(row)}\n`
      )
      await restart()
      expect((await store.log(job.id)).stopped).toMatch(/This job is stopped: its log/)
    })
  for (const [what, row] of [
    ['a time that isn’t a number', { chunk: 'c1', seq: 1, ids: ['RS-000001'], at: '1' }],
    ['no sequence number', { chunk: 'c1', ids: ['RS-000001'], at: 1 }],
    ['a sequence number that isn’t whole', { chunk: 'c1', seq: 1.5, ids: ['RS-000001'], at: 1 }]
  ] as const)
    it(`a sent-list row with ${what} is damaged: the job stops`, async () => {
      await writeFile(store.jobSentPath(job), `${HEADER.sent}${JSON.stringify(row)}\n`)
      await restart()
      expect((await store.log(job.id)).stopped).toMatch(/the job folder’s sent list/)
    })
  it('a damaged record pauses sending for every job (naming it), and frees no budget', async () => {
    const other = await store.create('Recipe test B')
    const csv = join(dir, 'b.csv')
    await writeFile(
      csv,
      'recipe_id,title,visual_description,ingredient_names\nRB-1,Dish,Plated,a\n'
    )
    await store.import(other.id, csv, COLS)
    const c = await send(2)
    await writeFile(store.jobSentPath(job), '{"broken":', { flag: 'a' })
    await restart()
    const plan = await svc.plan(other.id, { kind: 'next', size: 1 })
    expect(plan.count).toBe(1)
    expect(plan.problems[0]).toMatch(/paused for every job: the records of the job “Recipe test A”/)
    await expect(svc.send(other.id, { kind: 'next', size: 1 }, plan.token)).rejects.toThrow(
      /paused for every job/
    )
    // The stopped job is left as it is: still held, never checked or settled.
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    expect((await chunkOf(c.id)).state).toBe('submitted')
    expect(batches()).toHaveLength(1)
  })
  it('the latest chunk and the next chunk number come from the journal’s sequence numbers, never the clock', async () => {
    const l = await store.log(job.id)
    // The clock went back between two chunks: chunk 2 has the earlier time.
    await store.addSent(job, { id: 'c1', seq: 1 }, ['RS-000002'], 100)
    await store.addSent(job, { id: 'c2', seq: 2 }, ['RS-000002'], 50)
    await l.append([
      {
        t: 'fail',
        id: 'RS-000002',
        chunk: 'c2',
        code: 'batch_expired',
        message: 'Expired',
        retry: true,
        at: 50
      }
    ])
    await restart()
    expect(await status('RS-000002')).toBe('failed')
    expect((await svc.plan(job.id, { kind: 'retry' })).firstIds).toEqual(['RS-000002'])
    // The next chunk is numbered past every chunk on the sent lists too.
    expect((await store.log(job.id)).nextSeq()).toBe(3)
  })
  it('one resend warning: every resend says “may be paid twice”; only Next chunk says nothing', () => {
    for (const kind of ['again', 'redo', 'retry'] as const)
      expect(resendWarning(kind)).toBe(RESEND_WARNING)
    expect(RESEND_WARNING).toMatch(/may be paid twice/)
    expect(resendWarning('next')).toBeNull()
  })
})

describe('setting a stopped job aside', () => {
  it('makes it read-only for good, lifts the app-wide pause, keeps its holds and leaves its files as they are', async () => {
    const other = await store.create('Recipe test B')
    const csv = join(dir, 'b.csv')
    await writeFile(
      csv,
      'recipe_id,title,visual_description,ingredient_names\nRB-1,Dish,Plated,a\n'
    )
    await store.import(other.id, csv, COLS)
    const c = await send(2)
    await writeFile(store.jobSentPath(job), '{"broken":', { flag: 'a' })
    await restart()
    // Not stopped: nothing to set aside.
    await expect(svc.setAside(other.id)).rejects.toThrow(/Only a stopped job/)
    expect((await svc.plan(other.id, { kind: 'next', size: 1 })).problems[0]).toMatch(
      /paused for every job/
    )
    const before = (await readdir(job.folder)).sort()
    const listBefore = await readFile(store.jobSentPath(job), 'utf8')
    await svc.setAside(job.id)
    // The other jobs send again; this one never sends, imports or redoes.
    const plan = await svc.plan(other.id, { kind: 'next', size: 1 })
    expect(plan.problems).toEqual([])
    for (const req of [
      { kind: 'next' as const, size: 1 },
      { kind: 'redo' as const, ids: ['RS-000001'] },
      { kind: 'again' as const }
    ])
      expect((await svc.plan(job.id, req)).problems).toContain(SET_ASIDE)
    await expect(svc.import(job.id, join(dir, 'r.csv'), COLS)).rejects.toThrow(/set aside/)
    // Its holds stay until Resolve…; its folder and files are exactly as they were.
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    expect((await readdir(job.folder)).sort()).toEqual(before)
    expect(await readFile(store.jobSentPath(job), 'utf8')).toBe(listBefore)
    // For good: after a restart too.
    await restart()
    expect(store.get(job.id).setAside).toBeDefined()
    expect((await svc.plan(other.id, { kind: 'next', size: 1 })).problems).toEqual([])
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    await svc.send(
      other.id,
      { kind: 'next', size: 1 },
      (await svc.plan(other.id, { kind: 'next', size: 1 })).token
    )
    expect(batches()).toHaveLength(2)
  })
})

describe('Codex round 5 and the RC18 check', () => {
  it('a stopped or set-aside job writes nothing to its folder (no results.csv or report rebuild)', async () => {
    await send(2)
    const before = await readdir(job.folder)
    await writeFile(store.jobSentPath(job), '{"broken":', { flag: 'a' })
    await restart()
    const results = new BatchResults({ store, spend, opsFor: (j) => opsFor(j), dataDir: data })
    await results.resume()
    await results.writeCsv(store.get(job.id))
    await expect(runCheck(store, store.get(job.id))).rejects.toThrow(/nothing is written/)
    await svc.setAside(job.id)
    await results.writeCsv(store.get(job.id))
    expect((await readdir(job.folder)).sort()).toEqual([...before].sort())
  })
  it('Resolve… works on an open chunk of a stopped job, releasing only that chunk’s hold', async () => {
    const c = await send(2)
    await writeFile(store.jobSentPath(job), '{"broken":', { flag: 'a' })
    await restart()
    expect(spend.heldNow(undefined, 'batch')).toBeCloseTo(c.bound, 10)
    const r = await svc.resolve(job.id, c.id)
    expect(r.resolvedAt).toBeDefined()
    expect(spend.heldNow(undefined, 'batch')).toBe(0)
    // Recorded in jobs.json (the job's own records may be the damaged ones): kept after a restart.
    await restart()
    expect(spend.heldNow(undefined, 'batch')).toBe(0)
    expect(store.get(job.id).resolved?.[c.id]).toBeDefined()
  })
  it('a resolved hold stays resolved: the job’s records back, a restart never holds it again', async () => {
    const c = await send(2)
    const list = await readFile(store.jobSentPath(job), 'utf8')
    await writeFile(store.jobSentPath(job), '{"broken":', { flag: 'a' })
    await restart()
    await svc.resolve(job.id, c.id)
    expect(spend.heldNow(undefined, 'batch')).toBe(0)
    // The record is put back (a drive reconnected): the job carries on, the hold stays released.
    await writeFile(store.jobSentPath(job), list)
    await restart()
    expect((await store.log(job.id)).stopped).toBeNull()
    expect(spend.heldNow(undefined, 'batch')).toBe(0)
    // Later its batch can't be found and it turns unknown: still never held again.
    const l = await store.log(job.id)
    await l.put({ ...(await chunkOf(c.id)), state: 'unknown', endedAt: now })
    await restart()
    expect(spend.heldNow(undefined, 'batch')).toBe(0)
  })
  it('a healthy job’s open chunk can’t be resolved (it’s still followed)', async () => {
    const c = await send(2)
    await expect(svc.resolve(job.id, c.id)).rejects.toThrow(/Only an unknown chunk/)
  })
  for (const [what, body] of [
    ['not JSON', '{"jobs":['],
    ['a job with a wrong field', '{"jobs":[{"id":"x","name":"A","locked":"no"}]}']
  ] as const)
    it(`jobs.json that’s ${what} pauses all batch sending and is never written over`, async () => {
      const path = join(data, 'batch', 'jobs.json')
      await writeFile(path, body)
      await restart()
      expect(store.jobsProblem).toMatch(/jobs\.json .* can’t be read or is damaged/)
      expect(store.stoppedJob()?.why).toMatch(/paused for every job/)
      await expect(store.create('Another')).rejects.toThrow(/paused for every job/)
      expect(await readFile(path, 'utf8')).toBe(body)
      expect((await readdir(join(data, 'batch'))).filter((n) => n.includes('corrupt'))).toEqual([])
    })
  it('a jobs.json that’s truly missing starts empty (first use)', async () => {
    await rm(join(data, 'batch', 'jobs.json'))
    await restart()
    expect(store.jobsProblem).toBeNull()
    expect(store.list()).toEqual([])
  })
  it('a spending record that can’t be read pauses batch sending', async () => {
    spend.unreadable = true
    const plan = await svc.plan(job.id, { kind: 'next', size: 1 })
    expect(plan.problems).toContain(SPEND_UNREADABLE)
  })
})
