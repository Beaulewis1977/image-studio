// Batch from spreadsheet (Phase 15), the part without network: the CSV
// reader, recipe IDs, prompts, jobs and their folders, imports and the rows
// list. Temp folders only.

import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CsvParser, readCsv } from '../src/main/batch/csv'
import { JobLog, type ChunkRecord } from '../src/main/batch/log'
import { BatchError, BatchStore, promptHash } from '../src/main/batch/store'
import {
  DEFAULT_TEMPLATE,
  fillPrompt,
  idProblem,
  jobNameProblem,
  type ColumnMap
} from '../src/shared/batch'
import { applySettingsPatch } from '../src/shared/settings-schema'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { makeTemp, removeTemp } from './helpers'
import { longestBlock } from './event-loop'

const COLS: ColumnMap = {
  recipe_id: 'recipe_id',
  title: 'title',
  visual_description: 'visual_description',
  ingredient_names: 'ingredient_names'
}

function parse(text: string, pieces = 1): string[][] {
  const rows: string[][] = []
  const p = new CsvParser((f) => rows.push(f))
  const size = Math.ceil(text.length / pieces)
  for (let i = 0; i < text.length; i += size) p.push(text.slice(i, i + size))
  p.end()
  return rows
}

describe('CSV reader', () => {
  it('reads quotes, "" escapes, commas and line breaks inside quotes, CRLF and a BOM', () => {
    const text =
      '﻿recipe_id,title,visual_description,ingredient_names\r\n' +
      'RS-1,"Pie, apple","A ""golden"" pie\r\non a plate",flour | apples\r\n' +
      'RS-2,Soup,,water\n'
    for (const pieces of [1, 3, 7, text.length]) {
      expect(parse(text, pieces)).toEqual([
        ['recipe_id', 'title', 'visual_description', 'ingredient_names'],
        ['RS-1', 'Pie, apple', 'A "golden" pie\r\non a plate', 'flour | apples'],
        ['RS-2', 'Soup', '', 'water']
      ])
    }
  })
  it('skips blank lines, keeps a last row without a line break, and a stray quote as written', () => {
    expect(parse('a,b\n\n,\n1,5" pan\n2,x')).toEqual([
      ['a', 'b'],
      ['1', '5" pan'],
      ['2', 'x']
    ])
  })
  it('counts the completely empty lines it skips (nothing, or only empty cells)', () => {
    const rows: string[][] = []
    const p = new CsvParser((f) => rows.push(f))
    p.push('a,b\r\n\r\n , \r\n1,2\r\n,,\r\n,x\r\n')
    p.end()
    expect(rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['', 'x']
    ])
    expect(p.empty).toBe(3)
  })
  it('refuses a quoted field that never closes', () => {
    expect(() => parse('a,b\n1,"open\n')).toThrow(/never closed/)
  })
  it('refuses a file that isn’t UTF-8', async () => {
    const dir = await makeTemp('batch-csv')
    try {
      const p = join(dir, 'bad.csv')
      await writeFile(p, Buffer.from([0x61, 0x2c, 0x62, 0x0a, 0xff, 0xfe, 0x0a]))
      await expect(readCsv(p, () => undefined)).rejects.toThrow(/UTF-8/)
    } finally {
      await removeTemp(dir)
    }
  })
  it('reads 100,000 rows a piece at a time', async () => {
    const dir = await makeTemp('batch-csv')
    try {
      const p = join(dir, 'big.csv')
      const lines = ['recipe_id,title,visual_description,ingredient_names']
      for (let i = 1; i <= 100_000; i++)
        lines.push(`RS-${String(i).padStart(6, '0')},"Dish ${i}","Plated, warm",a | b`)
      await writeFile(p, lines.join('\r\n'))
      let n = 0
      await readCsv(p, () => {
        n++
      })
      expect(n).toBe(100_001)
    } finally {
      await removeTemp(dir)
    }
  })
})

describe('IDs, names and prompts', () => {
  it('allows safe file names only', () => {
    expect(idProblem('RS-000001')).toBeNull()
    expect(idProblem('a.b_c-1')).toBeNull()
    for (const bad of [
      '',
      '-x',
      'a b',
      'a/b',
      'a\\b',
      'x.',
      'CON',
      'nul.x',
      'com1',
      'é1',
      'x'.repeat(65)
    ])
      expect(idProblem(bad), bad).not.toBeNull()
  })
  it('job names are Windows folder names', () => {
    expect(jobNameProblem('Recipe test A')).toBeNull()
    for (const bad of ['', ' x', 'a:b', 'a?', 'x.', 'PRN', 'a'.repeat(81)])
      expect(jobNameProblem(bad), bad).not.toBeNull()
  })
  it('fills the template, and adds the style at the end when it has no {style}', () => {
    const r = { id: 'RS-1', title: 'Pie', visual: 'Golden crust.', ingredients: 'flour | apples' }
    expect(fillPrompt(DEFAULT_TEMPLATE, r, 'Soft daylight.')).toBe(
      'A sharp, realistic landscape photograph of the finished dish: Pie. Golden crust. It contains only: flour | apples. No garnish or ingredient that isn’t listed. Centre the dish with generous space around it for cropping. No text, no logos, no labels. Soft daylight.'
    )
    expect(fillPrompt('Photo of {title} {unknown}', r, 'Warm.')).toBe(
      'Photo of Pie {unknown} Warm.'
    )
    expect(fillPrompt('{title}: {visual_description}', { ...r, visual: '' }, '')).toBe('Pie:')
  })
})

describe('settings', () => {
  it('a settings file from before Phase 15 gets the batch budget and no main folder', () => {
    const old = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>
    delete old.batch
    delete (old.spending as Record<string, unknown>).batch
    const s = applySettingsPatch(DEFAULT_SETTINGS, old)
    expect(s.spending.batch).toEqual({ enabled: true, usd: 25, hardStop: true })
    expect(s.batch).toEqual({ folder: null })
  })
})

describe('jobs', () => {
  let dir = ''
  let data = ''
  let main = ''
  let store: BatchStore
  beforeEach(async () => {
    dir = await makeTemp('batch-jobs')
    data = join(dir, 'ImageStudio')
    main = join(dir, 'Batch')
    await mkdir(main)
    store = new BatchStore(data, () => main)
    await store.load()
  })
  afterEach(() => removeTemp(dir))

  const csv = async (name: string, rows: string[]): Promise<string> => {
    const p = join(dir, name)
    await writeFile(p, ['recipe_id,title,visual_description,ingredient_names', ...rows].join('\n'))
    return p
  }

  it('makes a job’s folder in the main folder, never an existing one', async () => {
    const job = await store.create('Recipe test A')
    expect(job.folder).toBe(join(main, 'Recipe test A'))
    expect(await readdir(main)).toEqual(['Recipe test A'])
    await mkdir(join(main, 'Taken'))
    await expect(store.create('Taken')).rejects.toThrow(/already in the main folder/)
    await expect(store.create('recipe test a')).rejects.toThrow(/already a job/)
    // Listed again after a restart.
    const again = new BatchStore(data, () => main)
    await again.load()
    expect(again.list().map((j) => j.name)).toEqual(['Recipe test A'])
  })
  it('needs the main folder', async () => {
    const none = new BatchStore(data, () => null)
    await none.load()
    await expect(none.create('A')).rejects.toThrow(/main folder/)
  })
  it('suggests the column mapping from the header', async () => {
    const p = join(dir, 'h.csv')
    await writeFile(p, 'Recipe ID,Title,Visual-Description,notes\n1,a,b,c\n')
    const h = await store.readHeader(p)
    expect(h.headers).toEqual(['Recipe ID', 'Title', 'Visual-Description', 'notes'])
    expect(h.suggested).toEqual({
      recipe_id: 'Recipe ID',
      title: 'Title',
      visual_description: 'Visual-Description'
    })
  })
  it('refuses empty, duplicate (any case) and unsafe IDs, listing the rows, and changes nothing', async () => {
    const job = await store.create('A')
    const p = await csv('bad.csv', ['RS-1,a,,', ',b,,', 'rs-1,c,,', 'a b,d,,', 'RS-2,e,,'])
    const r = await store.import(job.id, p, COLS)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.total).toBe(3)
    expect(r.problems.map((x) => [x.row, x.id])).toEqual([
      [2, ''],
      [3, 'rs-1'],
      [4, 'a b']
    ])
    expect(r.problems[1].problem).toMatch(/row 1/)
    expect(store.get(job.id).csv).toBeNull()
    expect((await store.rows(job.id, 'all', 0)).counts.all).toBe(0)
  })
  it('imports, pages the rows, and flags a recipe whose prompt changed since its image', async () => {
    const job = await store.create('A')
    const rows = Array.from({ length: 250 }, (_, i) => `RS-${i + 1},Dish ${i + 1},Plated,x | y`)
    expect(await store.import(job.id, await csv('a.csv', rows), COLS)).toMatchObject({
      ok: true,
      rows: 250
    })
    const p2 = await store.rows(job.id, 'all', 2)
    expect(p2.rows.map((r) => r.id)).toEqual(Array.from({ length: 50 }, (_, i) => `RS-${i + 201}`))
    expect(p2.counts).toMatchObject({ all: 250, unsent: 250, done: 0 })

    // RS-1 and RS-2 have images (made with today's prompts).
    const log = await store.log(job.id)
    const hashes = await store.hashesOf(job.id)
    await store.addSent(job, { id: 'c1', seq: 1 }, ['RS-1', 'RS-2'], 1)
    for (const id of ['RS-1', 'RS-2'])
      await log.append([
        {
          t: 'img',
          id,
          chunk: 'c1',
          batchId: 'batch_1',
          hash: hashes.get(id.toLowerCase())!,
          master: `masters\\${id}.jpg`,
          width: 1600,
          height: 1200,
          bytes: 10,
          sha256: 'x',
          cost: 0.004,
          at: 1
        }
      ])
    // A newer CSV: RS-1's title changed, RS-250 is gone (kept, "not in the latest CSV").
    const next = rows.slice(0, 249).map((r, i) => (i === 0 ? 'RS-1,Apple pie,Plated,x | y' : r))
    const r = await store.import(job.id, await csv('b.csv', next), COLS)
    expect(r).toEqual({ ok: true, rows: 249, changed: 1, missing: 1, emptyLines: 0 })
    const changed = await store.rows(job.id, 'changed', 0)
    expect(changed.rows.map((x) => [x.id, x.status, x.master])).toEqual([
      ['RS-1', 'done', 'masters\\RS-1.jpg']
    ])
    expect(changed.counts).toMatchObject({ all: 250, done: 2, unsent: 248, changed: 1, missing: 1 })
  })
  it('keeps a recipe a newer CSV leaves out, even one never sent, and says so', async () => {
    const job = await store.create('A')
    await store.import(job.id, await csv('a.csv', ['RS-1,a,,', 'RS-2,b,,', 'RS-3,c,,']), COLS)
    expect(await store.import(job.id, await csv('b.csv', ['RS-1,a,,']), COLS)).toMatchObject({
      ok: true,
      rows: 1,
      missing: 2
    })
    // Kept through another import, and after a restart.
    await store.import(job.id, await csv('c.csv', ['RS-1,a,,', 'RS-4,d,,']), COLS)
    const again = new BatchStore(data, () => main)
    await again.load()
    const missing = await again.rows(job.id, 'missing', 0)
    expect(missing.rows.map((x) => [x.id, x.title, x.status, x.missing])).toEqual([
      ['RS-2', 'b', 'unsent', true],
      ['RS-3', 'c', 'unsent', true]
    ])
    expect(missing.counts).toMatchObject({ all: 4, missing: 2 })
  })
  it('ignores completely empty lines (and counts them); a row with cells but no ID is refused', async () => {
    const job = await store.create('A')
    const p = join(dir, 'e.csv')
    await writeFile(
      p,
      'recipe_id,title,visual_description,ingredient_names\r\nRS-1,a,,\r\n\r\n,,,\r\nRS-2,b,,\r\n , , , \r\n'
    )
    expect(await store.import(job.id, p, COLS)).toEqual({
      ok: true,
      rows: 2,
      changed: 0,
      missing: 0,
      emptyLines: 3
    })
    const bad = join(dir, 'f.csv')
    await writeFile(bad, 'recipe_id,title,visual_description,ingredient_names\nRS-1,a,,\n,Soup,,\n')
    const r = await store.import(job.id, bad, COLS)
    expect(r).toMatchObject({ ok: false, total: 1, problems: [{ id: '', problem: 'empty ID' }] })
  })
  it('imports 100,000 rows without blocking the app for long', async () => {
    const job = await store.create('Big')
    const p = join(dir, 'big.csv')
    const lines = ['recipe_id,title,visual_description,ingredient_names']
    // A realistic description (about 250 characters) per recipe.
    const looks =
      'A golden, crisp dish plated on a white ceramic plate with soft window light, a few herbs on the side, steam rising gently, a linen napkin and a fork beside it on a light oak table; the sauce is glossy and the edges are browned.'
    for (let i = 1; i <= 100_000; i++)
      lines.push(
        `RS-${String(i).padStart(6, '0')},"Dish ${i}","${looks}",flour | eggs | milk | butter`
      )
    await writeFile(p, lines.join('\r\n'))
    let rows = 0
    const block = await longestBlock(async () => {
      const r = await store.import(job.id, p, COLS)
      rows = r.ok ? r.rows : 0
    })
    expect(rows).toBe(100_000)
    // Never a pause you’d feel (main-thread CPU between turns; measured 2026-12-04: 16–32 ms; 109–172 ms before it waited between rows).
    expect(block).toBeLessThan(80)
  }, 60_000)
  it('keeps a recipe that has a record but isn’t in the latest CSV', async () => {
    const job = await store.create('A')
    await store.import(job.id, await csv('a.csv', ['RS-1,a,,', 'RS-2,b,,']), COLS)
    const log = await store.log(job.id)
    await store.addSent(job, { id: 'c1', seq: 1 }, ['RS-2'], 1)
    await log.append([
      {
        t: 'fail',
        id: 'RS-2',
        chunk: 'c1',
        code: 'batch_expired',
        message: 'Expired',
        retry: true,
        at: 1
      }
    ])
    await store.import(job.id, await csv('b.csv', ['RS-1,a,,']), COLS)
    const missing = await store.rows(job.id, 'missing', 0)
    expect(missing.rows).toEqual([
      { id: 'RS-2', title: 'b', status: 'failed', changed: false, missing: true, error: 'Expired' }
    ])
  })
  it('fixes style, template, model and quality after the first chunk', async () => {
    const job = await store.create('A')
    await store.update(job.id, { quality: 'medium', model: 'gpt-image-2.5-flare-2026-09-08' })
    await expect(
      store.update(job.id, { model: 'gpt-image-2.6-sunburst' as never })
    ).rejects.toThrow(BatchError)
    await expect(store.update(job.id, { template: 'no title here' })).rejects.toThrow(/\{title\}/)
    await store.lock(job.id)
    await expect(store.update(job.id, { quality: 'low' })).rejects.toThrow(
      /fixed after its first chunk/
    )
    // WebP can still change, and setting the same value is fine.
    await store.update(job.id, { webp: true, quality: 'medium' })
    expect(store.get(job.id)).toMatchObject({ webp: true, quality: 'medium', locked: true })
  })
  it('a recipe in an open chunk is sending or sent; never unsent', async () => {
    const job = await store.create('A')
    await store.import(job.id, await csv('a.csv', ['RS-1,a,,', 'RS-2,b,,']), COLS)
    const log = await store.log(job.id)
    const c: ChunkRecord = {
      id: 'c1',
      jobId: job.id,
      seq: 1,
      kind: 'next',
      ids: ['RS-1'],
      hashes: [promptHash('p')],
      estimate: 0.01,
      bound: 0.02,
      state: 'preparing',
      createdAt: 1
    }
    await log.put(c)
    expect(log.statusOf('rs-1')).toBe('sending')
    await log.put({ ...c, state: 'submitted', batchId: 'batch_1' })
    expect(log.statusOf('RS-1')).toBe('sent')
    // After a restart, from the log alone.
    const again = new JobLog(log.path, () => [data])
    await again.load()
    expect(again.statusOf('RS-1')).toBe('sent')
    expect(again.openChunks().map((x) => x.id)).toEqual(['c1'])
    await expect(store.import(job.id, await csv('b.csv', ['RS-1,a,,']), COLS)).rejects.toThrow(
      /Wait until the chunk/
    )
  })
})
