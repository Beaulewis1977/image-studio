// Thumbnails (Phase 4): made once and cached, made again when the file
// changes (the older one removed, in thumbs\ only), never for a file that's
// missing or a format the worker can't decode, newest requests first, and the
// file checks (missing vs offline) that never touch a file.

import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Asset } from '../src/shared/entities'
import type { FileState } from '../src/shared/gallery'
import { fileStateOf, ThumbnailService, type ThumbSize } from '../src/main/gallery/thumbs'
import { makeTemp, removeTemp } from './helpers'

let data: string
let lib: string
let assets: Map<string, Asset>
let states: Map<string, FileState>
let renders: { size: ThumbSize; bytes: number }[]

function service(over: Partial<ConstructorParameters<typeof ThumbnailService>[0]> = {}) {
  return new ThumbnailService({
    dataDir: data,
    fileOf: async (id) => {
      const a = assets.get(id)
      return a ? { path: a.path, mime: 'image/png' } : null
    },
    asset: (id) => assets.get(id),
    assets: () => [...assets.values()],
    render: async (bytes, _mime, size) => {
      renders.push({ size, bytes: bytes.byteLength })
      return new Uint8Array([0x52, 0x49, 0x46, 0x46, size & 0xff])
    },
    readFile: async (p) => new Uint8Array(await readFile(p)),
    onFileState: (id, s) => states.set(id, s),
    ...over
  })
}

async function addImage(id: string, name: string, format = 'png'): Promise<Asset> {
  const path = join(lib, name)
  await writeFile(path, Buffer.from(`image ${id}`))
  const a: Asset = { id, path, name, format, createdAt: 1 }
  assets.set(id, a)
  return a
}

const webps = async (): Promise<string[]> => {
  const out: string[] = []
  const dir = join(data, 'thumbs')
  for (const d of await readdir(dir).catch(() => [] as string[]))
    for (const f of await readdir(join(dir, d)).catch(() => [] as string[])) out.push(`${d}/${f}`)
  return out.sort()
}

beforeEach(async () => {
  data = await makeTemp('thumbs-data')
  lib = await makeTemp('thumbs-lib')
  assets = new Map()
  states = new Map()
  renders = []
})
afterEach(async () => {
  await removeTemp(data)
  await removeTemp(lib)
})

describe('thumbnail cache', () => {
  it('makes a thumbnail once, then serves the cached one', async () => {
    await addImage('abc1', 'fox.png')
    const t = service()
    const p1 = await t.get('abc1', 256)
    const p2 = await t.get('abc1', 256)
    expect(p1).toBe(p2)
    expect(p1!.startsWith(join(data, 'thumbs', 'ab'))).toBe(true)
    expect(renders).toHaveLength(1)
    expect(t.stats).toMatchObject({ made: 1, served: 1 })
    await t.get('abc1', 512)
    expect(renders.map((r) => r.size)).toEqual([256, 512])
  })
  it('a file changed outside the app gets a new thumbnail; the old one goes (thumbs\\ only)', async () => {
    const a = await addImage('abc1', 'fox.png')
    const t = service()
    const first = await t.get('abc1', 256)
    await writeFile(a.path, Buffer.from('changed in another app, longer'))
    await utimes(a.path, new Date(), new Date(Date.now() + 5000))
    const second = await t.get('abc1', 256)
    expect(second).not.toBe(first)
    expect(existsSync(first!)).toBe(false)
    expect(existsSync(second!)).toBe(true)
    // The image itself is untouched.
    expect(await readFile(a.path, 'utf8')).toBe('changed in another app, longer')
  })
  it('a missing file: no thumbnail, marked missing, nothing else happens', async () => {
    const a = await addImage('abc1', 'fox.png')
    assets.set('abc1', { ...a, path: join(lib, 'moved-away.png') })
    const t = service()
    expect(await t.get('abc1', 256)).toBeNull()
    expect(states.get('abc1')).toBe('missing')
    expect(renders).toHaveLength(0)
    expect(await webps()).toEqual([])
  })
  it('formats the worker can’t decode get no thumbnail (the tile shows the image itself)', async () => {
    await addImage('svg1', 'logo.svg', 'svg')
    expect(await service().get('svg1', 256)).toBeNull()
    expect(renders).toHaveLength(0)
  })
  it('an AVIF (a conversion can make one) gets a thumbnail like any image', async () => {
    await addImage('a1', 'still.avif', 'avif')
    expect(await service().get('a1', 256)).toMatch(/\.webp$/)
    expect(renders).toHaveLength(1)
  })

  it('one request at a time per image and size; newest requests first', async () => {
    for (const id of ['aa1', 'bb2', 'cc3']) await addImage(id, `${id}.png`)
    const order: string[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const t = service({
      concurrency: 1,
      render: async (bytes) => {
        order.push(Buffer.from(bytes).toString())
        if (order.length === 1) await gate
        return new Uint8Array([1])
      }
    })
    const all = [t.get('aa1', 256), t.get('bb2', 256), t.get('cc3', 256), t.get('cc3', 256)]
    release()
    await Promise.all(all)
    // aa1 started first; then the newest waiting (cc3) before bb2; cc3 made once.
    expect(order).toEqual(['image aa1', 'image cc3', 'image bb2'])
  })
  it('a worker failure is reported as no thumbnail', async () => {
    await addImage('abc1', 'fox.png')
    const t = service({ render: async () => Promise.reject(new Error('decode failed')) })
    expect(await t.get('abc1', 256)).toBeNull()
    expect(t.stats.failed).toBe(1)
  })
  it('clearing removes only thumbnails, in thumbs\\’s own folders', async () => {
    await addImage('abc1', 'fox.png')
    const t = service()
    await t.get('abc1', 256)
    await mkdir(join(data, 'thumbs', 'notes'), { recursive: true })
    await writeFile(join(data, 'thumbs', 'notes', 'keep.webp'), 'x')
    await writeFile(join(data, 'thumbs', 'ab', 'readme.txt'), 'x')
    expect(await t.clear()).toBe(1)
    expect(await webps()).toEqual(['ab/readme.txt', 'notes/keep.webp'])
  })
})

describe('file checks (stat only)', () => {
  it('ok, missing (its drive is there), offline (its drive isn’t)', async () => {
    const a = await addImage('abc1', 'fox.png')
    expect(await fileStateOf(a.path)).toBe('ok')
    expect(await fileStateOf(join(lib, 'gone', 'fox.png'))).toBe('missing')
    // A drive letter that isn't there.
    const free = 'QRSTUVWXYZ'.split('').find((l) => !existsSync(`${l}:\\`))
    if (free) expect(await fileStateOf(`${free}:\\Pictures\\fox.png`)).toBe('offline')
  })
  it('checkAll looks at every gallery image and reports them', async () => {
    await addImage('abc1', 'fox.png')
    const b = await addImage('abc2', 'owl.png')
    assets.set('abc2', { ...b, path: join(lib, 'nope.png') })
    assets.set('mask1', {
      id: 'mask1',
      path: join(lib, 'nope2.png'),
      name: 'm',
      format: 'png',
      createdAt: 1,
      source: 'mask'
    })
    const t = service()
    expect(await t.checkAll()).toBe(1)
    expect(states.get('abc1')).toBe('ok')
    expect(states.get('abc2')).toBe('missing')
    expect(states.has('mask1')).toBe(false)
  })
})
