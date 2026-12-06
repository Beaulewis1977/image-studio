// Batch from spreadsheet (Phase 15): an import writes recipes.ndjson in
// pieces, never as one whole-file string; the Batch page's row filters
// include Unknown. Temp folders only: nothing here reaches a real API.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ROW_FILTERS, type ColumnMap, type RowFilter } from '../src/shared/batch'
import { makeTemp, removeTemp } from './helpers'

/** What each atomic write of recipes.ndjson was given: a string, bytes or pieces. */
const kinds: string[] = []

vi.mock('../src/main/core/json-store', async (orig) => {
  const m = await orig<typeof import('../src/main/core/json-store')>()
  return {
    ...m,
    writeFileAtomic: (
      path: string,
      data: Parameters<typeof m.writeFileAtomic>[1],
      roots: string[]
    ) => {
      if (path.endsWith('recipes.ndjson'))
        kinds.push(
          typeof data === 'string' ? 'string' : data instanceof Uint8Array ? 'bytes' : 'pieces'
        )
      return m.writeFileAtomic(path, data, roots)
    }
  }
})

const { BatchStore } = await import('../src/main/batch/store')

const COLS: ColumnMap = {
  recipe_id: 'recipe_id',
  title: 'title',
  visual_description: 'visual_description',
  ingredient_names: 'ingredient_names'
}

let dir = ''

beforeEach(async () => {
  dir = await makeTemp('batch-recipes-write')
  kinds.length = 0
})

afterEach(async () => {
  await removeTemp(dir)
})

describe('recipes.ndjson', () => {
  it('is written in pieces (never one whole-file string), and reads back whole', async () => {
    const main = join(dir, 'Batch')
    await mkdir(main)
    const store = new BatchStore(join(dir, 'data'), () => main)
    await store.load()
    const job = await store.create('A')
    const csv = join(dir, 'r.csv')
    const lines = ['recipe_id,title,visual_description,ingredient_names']
    for (let i = 1; i <= 5_000; i++) lines.push(`RS-${i},Dish ${i},Plated,a | b`)
    await writeFile(csv, lines.join('\n'))
    expect(await store.import(job.id, csv, COLS)).toMatchObject({ ok: true, rows: 5_000 })
    expect(kinds).toEqual(['pieces'])
    const text = await readFile(join(store.jobDir(job.id), 'recipes.ndjson'), 'utf8')
    const rows = text.trim().split('\n')
    expect(rows).toHaveLength(5_000)
    expect(JSON.parse(rows[4_999])).toEqual(['RS-5000', 'Dish 5000', 'Plated', 'a | b'])
  })
})

describe('the Batch page’s row filters', () => {
  it('include Unknown, and every row filter there is', () => {
    const all: Record<RowFilter, true> = {
      all: true,
      unsent: true,
      sending: true,
      sent: true,
      done: true,
      failed: true,
      unknown: true,
      changed: true,
      missing: true
    }
    expect([...ROW_FILTERS].sort()).toEqual(Object.keys(all).sort())
  })
})
