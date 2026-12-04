// Batch from spreadsheet, option B (Phase 15): the preset's 1–2 reference
// images, uploaded once (purpose "vision"), sent by file id with every
// /v1/images/edits request, uploaded again after 25 days, and counted in the
// estimate. Fake OpenAI server and temp folders only.

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BatchResults } from '../src/main/batch/results'
import { BatchService, type JobOps } from '../src/main/batch/service'
import { BatchStore } from '../src/main/batch/store'
import { SpendLedger } from '../src/main/chat/spend'
import { checkApiBase } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { createOpenAIBatchOps } from '../src/main/providers/openai/batch'
import { OpenAIClient } from '../src/main/providers/openai/client'
import type { ImageBatchOps } from '../src/main/providers/types'
import { REF_REUPLOAD_MS, type BatchJob, type ColumnMap } from '../src/shared/batch'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { finishBatch } from '../tools/fake-openai/batches'
import { solidJpeg } from '../tools/fake-openai/jpeg'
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
let store: BatchStore
let spend: SpendLedger
let ops: ImageBatchOps
let svc: BatchService
let a: BatchJob
let b: BatchJob
let now = Date.now()

beforeEach(async () => {
  fake = await startFakeOpenAI()
  dir = await makeTemp('batch-refs')
  data = join(dir, 'ImageStudio')
  const main = join(dir, 'Batch')
  await mkdir(main)
  now = Date.now()
  const spending = structuredClone(DEFAULT_SETTINGS.spending)
  const client = new OpenAIClient({
    base: checkApiBase(fake.base, true),
    fetcher: createFetcher(fetch),
    streamFetcher: createStreamFetcher(fetch),
    getKey: async () => 'sk-fake-ok-batchtestbatch01'
  })
  ops = createOpenAIBatchOps(() => client)
  store = new BatchStore(data, () => main)
  await store.load()
  spend = new SpendLedger(
    SpendLedger.pathIn(data),
    () => [data],
    () => now,
    () => spending
  )
  await spend.load()
  const opsFor = (): JobOps => ({ ops, key: { id: 'k1', fp: 'fp-k1', name: 'Personal' } })
  const results = new BatchResults({ store, spend, opsFor, dataDir: data, now: () => now })
  svc = new BatchService({
    store,
    spend,
    opsFor,
    spending: () => spending,
    dataDir: data,
    now: () => now,
    results: (j, c) => results.process(j, c)
  })
  const csv = join(dir, 'r.csv')
  await writeFile(
    csv,
    [
      'recipe_id,title,visual_description,ingredient_names',
      ...[1, 2, 3, 4].map((i) => `RS-00000${i},Dish ${i},Plated,a | b`)
    ].join('\n')
  )
  a = await store.create('Recipe test A')
  b = await store.create('Recipe test B')
  for (const j of [a, b]) await store.import(j.id, csv, COLS)
  const refs = [
    await store.saveRef(b.id, solidJpeg(1024, 768, 120), 'image/jpeg', 'Best plate.jpg'),
    await store.saveRef(b.id, solidJpeg(1024, 768, 160), 'image/jpeg', 'Second plate.jpg')
  ]
  await store.update(b.id, { refs })
})

afterEach(async () => {
  svc.stop()
  await fake.close()
  await removeTemp(dir)
})

const vision = (): string[] =>
  [...fake.batches.files.values()].filter((f) => f.purpose === 'vision').map((f) => f.id)

describe('option B: reference images', () => {
  it('counts each reference image in the estimate (≈1,536 tokens at $4/M per image)', async () => {
    const pa = await svc.plan(a.id, { kind: 'next', size: 2 })
    const pb = await svc.plan(b.id, { kind: 'next', size: 2 })
    expect(pb.estimateUsd - pa.estimateUsd).toBeCloseTo((2 * 2 * 1536 * 4) / 1e6, 10)
    expect(pb.boundUsd).toBeGreaterThanOrEqual(pb.estimateUsd)
  })
  it('uploads them once, sends /v1/images/edits lines with their file ids, and saves the results', async () => {
    const plan = await svc.plan(b.id, { kind: 'next', size: 2 })
    const c = await svc.send(b.id, { kind: 'next', size: 2 }, plan.token)
    expect(c.state).toBe('submitted')
    const ids = vision()
    expect(ids).toHaveLength(2)
    const batch = fake.batches.batches.get(c.batchId!)!.obj
    expect(batch.endpoint).toBe('/v1/images/edits')
    expect(fake.batches.sent.get('RS-000001')).toMatchObject({
      images: ids.map((file_id) => ({ file_id })),
      size: '1600x1200',
      output_format: 'jpeg'
    })
    expect(store.get(b.id).refs.map((r) => r.fileId)).toEqual(ids)
    // Option A's job is unchanged: generations, no images.
    const pa = await svc.plan(a.id, { kind: 'next', size: 1 })
    const ca = await svc.send(a.id, { kind: 'next', size: 1 }, pa.token)
    expect(fake.batches.batches.get(ca.batchId!)!.obj.endpoint).toBe('/v1/images/generations')
    expect(fake.batches.sent.get('RS-000001')).not.toHaveProperty('images')
    // Results: the reference images' input tokens are in each image's cost.
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    const img = (await store.log(b.id)).outcomeOf('RS-000002')
    expect(img?.t).toBe('img')
    expect(img?.cost).toBeGreaterThan((2 * 1536 * 4) / 1e6)
  })
  it('the next chunk reuses the uploads; after 25 days they’re uploaded again', async () => {
    let plan = await svc.plan(b.id, { kind: 'next', size: 1 })
    let c = await svc.send(b.id, { kind: 'next', size: 1 }, plan.token)
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    plan = await svc.plan(b.id, { kind: 'next', size: 1 })
    c = await svc.send(b.id, { kind: 'next', size: 1 }, plan.token)
    expect(vision()).toHaveLength(2)
    finishBatch(fake.batches, c.batchId!)
    await svc.tick()
    now += REF_REUPLOAD_MS + 1
    plan = await svc.plan(b.id, { kind: 'next', size: 1 })
    await svc.send(b.id, { kind: 'next', size: 1 }, plan.token)
    expect(vision()).toHaveLength(4)
  })
  it('reference images go only after the chunk is recorded and held; one that fails asks for nothing', async () => {
    const real = ops
    const seen: [number, number][] = []
    let calls = 0
    ops = {
      ...real,
      uploadImage: async (file, mime) => {
        seen.push([(await store.log(b.id)).allChunks().length, spend.heldNow(undefined, 'batch')])
        // The first one goes; the second is refused.
        if (++calls === 2) throw new Error('refused')
        return real.uploadImage(file, mime)
      }
    }
    const plan = await svc.plan(b.id, { kind: 'next', size: 2 })
    await expect(svc.send(b.id, { kind: 'next', size: 2 }, plan.token)).rejects.toThrow(
      /^A reference image couldn’t be uploaded; no images were requested/
    )
    expect(seen.map(([n]) => n)).toEqual([1, 1])
    expect(seen.every(([, held]) => held > 0)).toBe(true)
    const [c] = (await store.log(b.id)).allChunks()
    expect(c).toMatchObject({
      state: 'not-sent',
      error: 'A reference image couldn’t be uploaded; no images were requested.'
    })
    expect(fake.batches.batches.size).toBe(0)
    expect([...fake.batches.files.values()].some((f) => f.purpose === 'batch')).toBe(false)
    expect(spend.heldNow()).toBe(0)
  })
  it('an upload made with another key is never used: uploaded again with the job’s key', async () => {
    const job = store.get(b.id)
    for (const r of job.refs)
      await store.setRefUpload(b.id, r.sha256, 'file-otherkey000001', now, 'fp-other')
    const plan = await svc.plan(b.id, { kind: 'next', size: 1 })
    const c = await svc.send(b.id, { kind: 'next', size: 1 }, plan.token)
    expect(c.state).toBe('submitted')
    const ids = vision()
    expect(ids).toHaveLength(2)
    expect(fake.batches.sent.get('RS-000001')).toMatchObject({
      images: ids.map((file_id) => ({ file_id }))
    })
    expect(store.get(b.id).refs.map((r) => r.keyFp)).toEqual(['fp-k1', 'fp-k1'])
  })
  it('reference images are fixed after the first chunk, like the style', async () => {
    const plan = await svc.plan(b.id, { kind: 'next', size: 1 })
    await svc.send(b.id, { kind: 'next', size: 1 }, plan.token)
    await expect(store.update(b.id, { refs: [] })).rejects.toThrow(/fixed after its first chunk/)
  })
})
