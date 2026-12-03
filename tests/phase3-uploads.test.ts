// Phase 3, step 2: attaching images. The type from the bytes, HEIC refused,
// metadata and location found, a copy without location (the original's bytes
// never change), uploads copied into the app's data folder, and mask/markup
// layers checked.

import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inspectImage, sniffType } from '../src/main/edits/inspect'
import { removeLocation } from '../src/main/edits/location'
import { pngAlpha, pngChunk } from '../src/main/edits/png'
import { UploadError, UploadStore, type Attached } from '../src/main/edits/uploads'
import { Database } from '../src/main/services/db'
import { encodePng } from '../src/main/fixtures/png'

// ─── Builders ───────────────────────────────────────────────────────────

/** A little-endian TIFF block: IFD0 with Make, Orientation and (optionally) a GPS section. */
function tiff(o: { gps?: boolean; orientation?: number } = {}): Buffer {
  const entries: [number, number, number, Buffer][] = [] // tag, type, count, value(≤4 inline or out of line)
  const make = Buffer.from('PhoneCo\0', 'latin1')
  entries.push([0x010f, 2, make.length, make])
  entries.push([0x0112, 3, 1, Buffer.from([o.orientation ?? 1, 0, 0, 0])])
  if (o.gps) entries.push([0x8825, 4, 1, Buffer.alloc(4)]) // patched below
  const ifd0 = 8
  const ifd0Size = 2 + entries.length * 12 + 4
  let extra = ifd0 + ifd0Size
  const head = Buffer.alloc(8)
  head.write('II', 0, 'latin1')
  head.writeUInt16LE(42, 2)
  head.writeUInt32LE(ifd0, 4)
  const ifd = Buffer.alloc(ifd0Size)
  ifd.writeUInt16LE(entries.length, 0)
  const tails: Buffer[] = []
  let gpsPatch = -1
  entries.forEach(([tag, type, count, value], i) => {
    const at = 2 + i * 12
    ifd.writeUInt16LE(tag, at)
    ifd.writeUInt16LE(type, at + 2)
    ifd.writeUInt32LE(count, at + 4)
    if (tag === 0x8825) gpsPatch = at + 8
    else if (value.length <= 4) value.copy(ifd, at + 8)
    else {
      ifd.writeUInt32LE(extra, at + 8)
      tails.push(value)
      extra += value.length
    }
  })
  let gps = Buffer.alloc(0)
  if (o.gps) {
    ifd.writeUInt32LE(extra, gpsPatch)
    const latAt = extra + 2 + 2 * 12 + 4
    gps = Buffer.alloc(2 + 2 * 12 + 4 + 24)
    gps.writeUInt16LE(2, 0)
    // GPSLatitudeRef 'N'
    gps.writeUInt16LE(1, 2)
    gps.writeUInt16LE(2, 4)
    gps.writeUInt32LE(2, 6)
    gps.write('N\0', 10, 'latin1')
    // GPSLatitude: 3 rationals (out of line)
    gps.writeUInt16LE(2, 14)
    gps.writeUInt16LE(5, 16)
    gps.writeUInt32LE(3, 18)
    gps.writeUInt32LE(latAt, 22)
    const lat = [51, 1, 30, 1, 1234, 100]
    lat.forEach((v, i) => gps.writeUInt32LE(v, 2 + 2 * 12 + 4 + i * 4))
  }
  return Buffer.concat([head, ifd, ...tails, gps])
}

function seg(marker: number, data: Buffer): Buffer {
  const h = Buffer.alloc(4)
  h[0] = 0xff
  h[1] = marker
  h.writeUInt16BE(data.length + 2, 2)
  return Buffer.concat([h, data])
}

function jpeg(o: { gps?: boolean; orientation?: number; xmp?: string } = {}): Buffer {
  const sof = Buffer.from([8, 0, 30, 0, 40, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]) // 40×30
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff(o)])),
    ...(o.xmp ? [seg(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${o.xmp}`, 'utf8'))] : []),
    seg(0xc0, sof),
    seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0xd9])
  ])
}

const solid = (w: number, h: number): Buffer => encodePng(w, h, () => [200, 100, 50, 255])

function pngWithExif(gps: boolean): Buffer {
  const base = solid(4, 3)
  // Insert eXIf after IHDR (8 + 25 bytes).
  return Buffer.concat([base.subarray(0, 33), pngChunk('eXIf', tiff({ gps })), base.subarray(33)])
}

function webpWithExif(gps: boolean, xmp?: string): Buffer {
  const chunk = (fourcc: string, data: Buffer): Buffer => {
    const h = Buffer.alloc(8)
    h.write(fourcc, 0, 'latin1')
    h.writeUInt32LE(data.length, 4)
    return Buffer.concat([h, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)])
  }
  const vp8x = Buffer.alloc(10)
  vp8x[0] = 0x08 | (xmp ? 0x04 : 0)
  vp8x.writeUIntLE(9, 4, 3) // width 10
  vp8x.writeUIntLE(7, 7, 3) // height 8
  const body = Buffer.concat([
    chunk('VP8X', vp8x),
    chunk('VP8L', Buffer.from([0x2f, 0, 0, 0, 0, 0])),
    chunk('EXIF', tiff({ gps })),
    ...(xmp ? [chunk('XMP ', Buffer.from(xmp, 'utf8'))] : [])
  ])
  const head = Buffer.alloc(12)
  head.write('RIFF', 0, 'latin1')
  head.writeUInt32LE(body.length + 4, 4)
  head.write('WEBP', 8, 'latin1')
  return Buffer.concat([head, body])
}

const GPS_XMP =
  '<x:xmpmeta><rdf:Description exif:GPSLatitude="51,30.5N" exif:GPSLongitude="0,7.6W"/></x:xmpmeta>'

// ─── Tests ──────────────────────────────────────────────────────────────

describe('file type and facts', () => {
  it('reads the type from the bytes, and refuses HEIC', () => {
    expect(sniffType(jpeg())).toBe('image/jpeg')
    expect(sniffType(solid(2, 2))).toBe('image/png')
    const heic = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1')
    ])
    expect(sniffType(heic)).toBe('image/heic')
    const avif = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypavif\0\0\0\0avifmif1', 'latin1')
    ])
    expect(sniffType(avif)).toBe('image/avif')
  })

  it('finds EXIF camera, orientation and GPS', () => {
    const f = inspectImage(jpeg({ gps: true, orientation: 6 }))
    expect(f).toMatchObject({ mime: 'image/jpeg', width: 40, height: 30, orientation: 6 })
    expect(f.shownWidth).toBe(30)
    expect(f.shownHeight).toBe(40)
    expect(f.location).toBe(true)
    expect(f.metadata.map((m) => m.label)).toEqual(
      expect.arrayContaining(['Camera: PhoneCo', 'Location (GPS)'])
    )
    expect(inspectImage(jpeg()).location).toBe(false)
  })

  it('finds location in XMP (GPS or place names), PNG eXIf and WebP EXIF', () => {
    expect(inspectImage(jpeg({ xmp: GPS_XMP })).location).toBe(true)
    expect(inspectImage(jpeg({ xmp: '<photoshop:City>Leeds</photoshop:City>' })).location).toBe(
      true
    )
    expect(inspectImage(pngWithExif(true)).location).toBe(true)
    expect(inspectImage(pngWithExif(false)).location).toBe(false)
    const w = inspectImage(webpWithExif(true))
    expect(w).toMatchObject({ mime: 'image/webp', width: 10, height: 8, location: true })
  })
})

describe('a copy without location', () => {
  it('JPEG: zeroes the GPS section, keeps the rest, never changes the input', () => {
    const orig = jpeg({ gps: true, orientation: 3 })
    const before = Buffer.from(orig)
    const r = removeLocation(orig)
    expect(orig.equals(before)).toBe(true)
    expect(r.removed).toEqual(['GPS location (EXIF)'])
    expect(r.bytes.length).toBe(orig.length)
    const f = inspectImage(r.bytes)
    expect(f.location).toBe(false)
    expect(f.orientation).toBe(3)
    expect(f.metadata.map((m) => m.label)).toContain('Camera: PhoneCo')
    // The latitude's values are gone from the bytes.
    const lat = Buffer.alloc(8)
    lat.writeUInt32LE(51, 0)
    lat.writeUInt32LE(1, 4)
    expect(orig.includes(lat)).toBe(true)
    expect(r.bytes.includes(lat)).toBe(false)
  })

  it('JPEG: drops an XMP block that holds location, and says so', () => {
    const r = removeLocation(jpeg({ xmp: GPS_XMP }))
    expect(r.removed).toEqual(['XMP data (it held location)'])
    expect(r.bytes.includes(Buffer.from('GPSLatitude'))).toBe(false)
    expect(inspectImage(r.bytes)).toMatchObject({ width: 40, height: 30, location: false })
  })

  it('PNG and WebP: the same, with valid chunks afterwards', async () => {
    const p = removeLocation(pngWithExif(true))
    expect(p.removed).toEqual(['GPS location (EXIF)'])
    expect(inspectImage(p.bytes).location).toBe(false)
    expect((await pngAlpha(p.bytes)).width).toBe(4)
    const w = removeLocation(webpWithExif(true, GPS_XMP))
    expect(w.removed.sort()).toEqual(['GPS location (EXIF)', 'XMP data (it held location)'])
    const f = inspectImage(w.bytes)
    expect(f).toMatchObject({ width: 10, height: 8, location: false })
    expect(w.bytes.readUInt32LE(4)).toBe(w.bytes.length - 8)
  })

  it('nothing to remove: says so', () => {
    expect(removeLocation(jpeg()).removed).toEqual([])
  })
})

describe('uploads', () => {
  let dir: string
  let db: Database
  let store: UploadStore
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'is-uploads-'))
    db = new Database(join(dir, 'data'), [join(dir, 'data')])
    await db.load()
    store = new UploadStore({ dataDir: join(dir, 'data'), db })
  })
  afterEach(async () => {
    await db.flush()
    await rm(dir, { recursive: true, force: true })
  })

  it('copies the file into the data folder; the original stays exactly as it was', async () => {
    const src = join(dir, 'Holiday photo.jpg')
    const bytes = jpeg({ gps: true })
    await writeFile(src, bytes)
    const { asset, facts } = (await store.addFromPath(src)) as Attached
    expect(asset.source).toBe('upload')
    expect(asset.originalName).toBe('Holiday photo.jpg')
    expect(asset.name).toBe('Holiday photo')
    expect(asset.path.startsWith(join(dir, 'data', 'uploads'))).toBe(true)
    expect(facts.location).toBe(true)
    expect((await readFile(src)).equals(bytes)).toBe(true)
    expect((await readFile(asset.path)).equals(bytes)).toBe(true)
    // The same file again: the same copy.
    const again = await store.addFromPath(src)
    expect(again.asset.id).toBe(asset.id)
    // A copy without location is a new file; the first copy is untouched.
    const clean = await store.withoutLocation(asset.id)
    expect(clean?.asset.derivedFrom).toMatchObject({
      assetId: asset.id,
      changes: ['no-location'],
      removed: ['GPS location (EXIF)']
    })
    expect(clean?.facts.location).toBe(false)
    expect((await readFile(asset.path)).equals(bytes)).toBe(true)
    expect((await readdir(join(dir, 'data', 'uploads'))).length).toBe(2)
    // Asked again: the same copy.
    expect((await store.withoutLocation(asset.id))?.asset.id).toBe(clean?.asset.id)
  })

  it('refuses HEIC, unknown types, empty files, and names files by their bytes', async () => {
    const heic = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1')
    ])
    await expect(store.add(heic, 'IMG_1.HEIC')).rejects.toThrow(/save it as JPEG or PNG first/i)
    await expect(store.add(Buffer.from('hello'), 'x.png')).rejects.toBeInstanceOf(UploadError)
    await expect(store.add(new Uint8Array(0))).rejects.toThrow(/empty/)
    // A PNG named .jpg is stored as a PNG.
    const { asset } = await store.add(solid(3, 3), 'wrong.jpg')
    expect(asset.mime).toBe('image/png')
    expect(asset.path.endsWith('.png')).toBe(true)
  })

  it('never shows a folder in the name', async () => {
    const { asset } = await store.add(solid(3, 3), 'C:\\Users\\someone\\secret\\pic.png')
    expect(asset.originalName).toBe('pic.png')
  })

  it('checks copies made in the window (PNG copy: same size; smaller: same shape)', async () => {
    const { asset } = await store.add(jpeg(), 'p.jpg')
    await expect(store.addCopy(asset.id, solid(10, 10), ['png'])).rejects.toThrow(/same size/)
    const png = await store.addCopy(asset.id, solid(40, 30), ['png'])
    expect(png.asset.derivedFrom?.changes).toEqual(['png'])
    expect(png.asset.derivedFrom?.removed).toContain('Other metadata (the copy has none)')
    await expect(store.addCopy(asset.id, solid(40, 40), ['smaller'])).rejects.toThrow()
    await expect(store.addCopy(asset.id, solid(20, 20), ['smaller'])).rejects.toThrow(/shape/)
    const small = await store.addCopy(asset.id, solid(20, 15), ['smaller'])
    expect(small.asset.width).toBe(20)
  })

  it('checks mask and markup layers', async () => {
    const { asset } = await store.add(solid(8, 6), 'base.png')
    const half = encodePng(8, 6, (x) => [0, 0, 0, x < 4 ? 0 : 255])
    const mask = await store.saveLayer('mask', asset.id, half)
    expect(mask).toMatchObject({ source: 'mask', layerFor: asset.id, transparentShare: 0.5 })
    await expect(
      store.saveLayer(
        'mask',
        asset.id,
        encodePng(4, 4, () => [0, 0, 0, 0])
      )
    ).rejects.toThrow(/same size/)
    await expect(store.saveLayer('mask', asset.id, solid(8, 6))).rejects.toThrow(/no painted area/)
    await expect(store.saveLayer('mask', asset.id, jpeg())).rejects.toThrow(/PNG/)
    // An RGB PNG (no alpha channel).
    const rgb = (() => {
      const raw = Buffer.alloc((8 * 3 + 1) * 6)
      const ihdr = Buffer.alloc(13)
      ihdr.writeUInt32BE(8, 0)
      ihdr.writeUInt32BE(6, 4)
      ihdr[8] = 8
      ihdr[9] = 2
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0))
      ])
    })()
    await expect(store.saveLayer('mask', asset.id, rgb)).rejects.toThrow(/alpha channel/)
    await expect(
      store.saveLayer(
        'markup',
        asset.id,
        encodePng(8, 6, () => [0, 0, 0, 0])
      )
    ).rejects.toThrow(/empty/)
  })
})

describe('lineage', () => {
  it('builds the tree from the root, hides send-copies, and stops at loops', async () => {
    const { lineageTree } = await import('../src/main/edits/lineage')
    const base = { path: 'x', format: 'png', name: 'n' }
    const assets = [
      { ...base, id: 'up', source: 'upload' as const, createdAt: 1 },
      {
        ...base,
        id: 'copy',
        source: 'upload' as const,
        createdAt: 2,
        derivedFrom: { assetId: 'up', changes: ['no-location' as const] }
      },
      {
        ...base,
        id: 'e1',
        createdAt: 3,
        parentId: 'up',
        lineage: { kind: 'edit' as const, parentId: 'up', inputIds: ['up'] }
      },
      {
        ...base,
        id: 'e2',
        createdAt: 4,
        lineage: { kind: 'variation' as const, parentId: 'e1', inputIds: ['e1'] }
      },
      { ...base, id: 'e3', createdAt: 5, parentId: 'e1' },
      { ...base, id: 'loopA', createdAt: 6, parentId: 'loopB' },
      { ...base, id: 'loopB', createdAt: 7, parentId: 'loopA' }
    ]
    const t = lineageTree(assets, 'e2')!
    expect(t.path).toEqual(['up', 'e1', 'e2'])
    expect(t.count).toBe(4)
    expect(t.root.source).toBe('upload')
    expect(t.root.children.map((c) => c.assetId)).toEqual(['e1'])
    expect(t.root.children[0].children.map((c) => [c.assetId, c.kind])).toEqual([
      ['e2', 'variation'],
      ['e3', undefined]
    ])
    // A send-copy resolves to the image it was made from.
    expect(lineageTree(assets, 'copy')?.path).toEqual(['up'])
    const loop = lineageTree(assets, 'loopA')!
    expect(loop.count).toBe(2)
  })
})

describe('fixtures mode samples', () => {
  it('every image the sample chats show or attach exists, and the edit family has lineage', async () => {
    const { sampleData } = await import('../src/main/fixtures')
    const { lineageTree } = await import('../src/main/edits/lineage')
    const data = sampleData({ root: 'R', dataDir: 'R/appdata', libraryDir: 'R/library' }, 0)
    const ids = new Set(data.assets.map((a) => a.id))
    for (const list of Object.values(data.messages))
      for (const m of list) {
        for (const a of m.attachments ?? [])
          for (const id of [a.assetId, a.sendAssetId, a.maskId].filter(Boolean))
            expect(ids.has(id!), id).toBe(true)
        for (const it of m.items ?? [])
          if (it.type === 'image' && it.assetId) expect(ids.has(it.assetId), it.assetId).toBe(true)
      }
    const t = lineageTree(data.assets, 'a-6')!
    expect(t.path).toEqual(['a-u1', 'a-5', 'a-6'])
    expect(t.count).toBe(4)
    // Uploads and layers live in the app's data folder, never the library.
    for (const a of data.assets.filter((x) => x.source && x.source !== 'generated'))
      expect(a.path.split('\\').join('/').startsWith('R/appdata')).toBe(true)
  })
})
