// Fixtures mode (Phase 15): a sample batch job, "Recipe test A", with 12
// made-up recipes and 6 of them finished (flat sample JPEGs at 1600 × 1200),
// so the Batch page looks real without spending anything. More can be sent
// to the fake server (it finishes a batch in a few checks).

import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { idKey, type BatchKey } from '@shared/batch'
import type { BatchStore } from '../batch/store'

const RECIPES: [string, string, string, string][] = [
  ['Lemon herb roast chicken', 'A golden roast chicken on a white platter with lemon halves.', 'chicken | lemon | thyme | garlic'],
  ['Tomato basil soup', 'A bowl of smooth red soup with a swirl of cream.', 'tomatoes | basil | onion | cream'],
  ['Blueberry pancakes', 'A short stack of pancakes with blueberries and syrup.', 'flour | eggs | milk | blueberries'],
  ['Spinach mushroom omelette', 'A folded omelette on a blue plate, spinach peeking out.', 'eggs | spinach | mushrooms | butter'],
  ['Chickpea curry', 'A bowl of golden chickpea curry beside rice.', 'chickpeas | coconut milk | curry paste | rice'],
  ['Garlic butter shrimp', 'Seared shrimp glossy with garlic butter in a pan.', 'shrimp | garlic | butter | parsley'],
  ['Beef and broccoli', 'Strips of beef and bright broccoli in a dark sauce.', 'beef | broccoli | soy sauce | ginger'],
  ['Caprese salad', 'Sliced tomatoes and mozzarella with basil leaves.', 'tomatoes | mozzarella | basil | olive oil'],
  ['Banana bread', 'A sliced loaf of banana bread on a board.', 'bananas | flour | sugar | eggs'],
  ['Vegetable fried rice', 'Fried rice with peas, carrots and egg in a bowl.', 'rice | peas | carrots | eggs'],
  ['Apple crumble', 'A baking dish of apple crumble with a golden top.', 'apples | oats | butter | brown sugar'],
  ['Black bean tacos', 'Three soft tacos with black beans and salsa.', 'black beans | tortillas | tomato | onion']
].map((r, i) => [`RS-${String(i + 1).padStart(6, '0')}`, r[0], r[1], r[2]])

export async function seedBatchFixtures(
  store: BatchStore,
  folder: string,
  csv: string,
  /** A flat sample JPEG at 1600 × 1200 (the fake server's; the entry point passes it). */
  sample: (shade: number) => Buffer,
  /** The fake key in use (the job records it, like a real first chunk). */
  key: BatchKey | null
): Promise<void> {
  if (store.list().length) return
  await mkdir(folder, { recursive: true })
  const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`
  await writeFile(
    csv,
    [
      'recipe_id,title,visual_description,ingredient_names',
      ...RECIPES.map((r) => r.map(quote).join(','))
    ].join('\r\n'),
    'utf8'
  )
  const job = await store.create('Recipe test A')
  await store.update(job.id, {
    presetName: 'Recipe photo A',
    style: 'Soft natural window light, a plain white plate on a light oak table, shallow depth of field.'
  })
  await store.import(job.id, csv, {
    recipe_id: 'recipe_id',
    title: 'title',
    visual_description: 'visual_description',
    ingredient_names: 'ingredient_names'
  })
  await store.lock(job.id, key ?? undefined)
  const log = await store.log(job.id)
  const hashes = await store.hashesOf(job.id)
  const done = RECIPES.slice(0, 6)
  const at = Date.now() - 3 * 3_600_000
  await store.addSent(
    job,
    { id: 'fixture-chunk-1', seq: 1 },
    done.map((r) => r[0]),
    at
  )
  await mkdir(join(job.folder, 'masters'), { recursive: true })
  await log.put({
    id: 'fixture-chunk-1',
    jobId: job.id,
    seq: 1,
    kind: 'next',
    ids: done.map((r) => r[0]),
    hashes: done.map((r) => hashes.get(idKey(r[0])) ?? ''),
    estimate: 0.027,
    bound: 0.031,
    state: 'done',
    createdAt: at,
    batchId: 'batch_fixture1',
    submittedAt: at,
    endedAt: at + 40 * 60_000,
    cost: 0.0216,
    remote: { status: 'completed', total: 6, completed: 6, failed: 0, resultsExpireAt: at + 30 * 86_400_000 }
  })
  for (const [i, r] of done.entries()) {
    const bytes = sample(70 + i * 25)
    await writeFile(join(job.folder, 'masters', `${r[0]}.jpg`), bytes)
    await log.append([
      {
        t: 'img',
        id: r[0],
        chunk: 'fixture-chunk-1',
        batchId: 'batch_fixture1',
        hash: hashes.get(idKey(r[0])) ?? '',
        master: `masters\\${r[0]}.jpg`,
        width: 1600,
        height: 1200,
        bytes: bytes.length,
        // The real bytes' hash: the Batch page shows a master only with its recorded bytes.
        sha256: createHash('sha256').update(bytes).digest('hex'),
        cost: 0.0036,
        at: at + 40 * 60_000
      }
    ])
  }
}
