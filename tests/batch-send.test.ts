// Batch from spreadsheet (Phase 15): sending chunks, following them and the
// money hold, at every point the app could close. Fake OpenAI server and
// temp folders only: nothing here reaches a real API.

import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BatchService, holdKey, NOT_FOUND_AFTER_MS } from '../src/main/batch/service'
import { BatchStore } from '../src/main/batch/store'
import type { ChunkRecord } from '../src/main/batch/log'
import { SpendLedger } from '../src/main/chat/spend'
import { checkApiBase } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { createOpenAIBatchOps } from '../src/main/providers/openai/batch'
import { OpenAIClient } from '../src/main/providers/openai/client'
import type { ImageBatchOps } from '../src/main/providers/types'
import type { BatchJob, ColumnMap } from '../src/shared/batch'
import { DEFAULT_SETTINGS, type SpendingSettings } from '../src/shared/types'
import { finishBatch } from '../tools/fake-openai/batches'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'
import { makeTemp, removeTemp } from './helpers'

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

function service(): BatchService {
  return new BatchService({
    store,
    spend,
    ops: () => ops,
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
    expect(await status('RS-000001')).toBe('unsent')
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
  it('no answer to the create, and never made: not sent 10 minutes after the attempt', async () => {
    fake.batches.nextCreate = '500'
    const c = await send(3)
    expect(c.state).toBe('uploaded')
    expect(await status('RS-000001')).toBe('sending')
    await svc.tick()
    expect((await chunkOf(c.id)).state).toBe('uploaded')
    now += NOT_FOUND_AFTER_MS + 1
    await svc.tick()
    expect((await chunkOf(c.id)).state).toBe('not-sent')
    expect(spend.heldNow()).toBe(0)
    expect(await status('RS-000001')).toBe('unsent')
    expect(batches()).toEqual([])
  })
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
    expect(await status('RS-000001')).toBe('unsent')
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
})

describe('Retry failed and Redo selected', () => {
  it('pick only failed rows, and done or failed rows', async () => {
    const l = await store.log(job.id)
    await l.append([
      { t: 'fail', id: 'RS-000002', chunk: 'c0', code: 'batch_expired', message: 'Expired', at: 1 },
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
    const redo = await svc.plan(job.id, {
      kind: 'redo',
      ids: ['RS-000003', 'RS-000001', 'rs-000002']
    })
    expect(redo.firstIds).toEqual(['RS-000003', 'RS-000002'])
    // Next skips both.
    const next = await svc.plan(job.id, { kind: 'next', size: 5 })
    expect(next.firstIds).toEqual(['RS-000001', 'RS-000004', 'RS-000005'])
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
