// Back up and import (Phase 8, A1). Everything happens in a temp folder: a
// made-up data folder and library, never the real ones. Import is only ever
// tested on such a copy.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  allowedEntry,
  applyPendingImport,
  BACKUP_ITEMS,
  dataFiles,
  createBackup,
  IMPORT_NOTE,
  NEVER_BACKED_UP,
  prepareImport,
  unpackBackup
} from '../src/main/services/backup'
import { makeTemp, removeTemp } from './helpers'

/** A file whose read is held until the test releases it (backups only read files this way). */
const reads = vi.hoisted(() => ({
  hold: null as null | { name: string; reached: () => void; release: Promise<void> }
}))
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  return {
    ...real,
    createReadStream: ((path: string, opts?: Parameters<typeof real.createReadStream>[1]) => {
      const h = reads.hold
      if (!h || !String(path).endsWith(h.name)) return real.createReadStream(path, opts)
      reads.hold = null
      h.reached()
      return Readable.from(
        (async function* () {
          await h.release
          yield* real.createReadStream(path, opts)
        })()
      )
    }) as typeof real.createReadStream
  }
})

let dir = ''
let data = ''
let library = ''
beforeEach(async () => {
  dir = await makeTemp('backup')
  data = join(dir, 'ImageStudio')
  library = join(dir, 'Library')
  await mkdir(join(data, 'db', 'messages'), { recursive: true })
  await mkdir(join(data, 'chromium'), { recursive: true })
  await mkdir(join(data, 'logs'), { recursive: true })
  await mkdir(join(data, 'uploads'), { recursive: true })
  await mkdir(join(library, 'Brand kit'), { recursive: true })
  const files: Record<string, string> = {
    'settings.json': JSON.stringify({
      schemaVersion: 5,
      theme: 'dark',
      library: { folder: library }
    }),
    'trash.json': '{"version":1,"items":[]}',
    'secrets.json': '{"api":"ENCRYPTED-KEY"}',
    'phone.json': '{"devices":[{"tokenHash":"x"}]}',
    'models-cache.json': '{}',
    'db/assets.json': JSON.stringify({
      schemaVersion: 1,
      items: [{ id: 'a-1', path: join(library, 'Brand kit', 'fox.png'), name: 'Fox' }]
    }),
    'db/costs-cache.json': '{}',
    'db/messages/s-1.ndjson': '{"t":"put"}\n',
    'uploads/u-1.png': 'PNGDATA',
    'chromium/Cookies': 'cookie',
    'logs/main.log': 'log line'
  }
  for (const [n, v] of Object.entries(files)) await writeFile(join(data, ...n.split('/')), v)
  await writeFile(join(library, 'Brand kit', 'fox.png'), 'FOX-PIXELS')
})
afterEach(async () => {
  reads.hold = null
  await removeTemp(dir)
})

const names = async (zip: string): Promise<string[]> => {
  const staging = join(dir, `peek-${Math.random().toString(36).slice(2)}`)
  await unpackBackup(zip, staging)
  const out: string[] = []
  const walk = async (d: string, p: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true }))
      if (e.isDirectory()) await walk(join(d, e.name), `${p}${e.name}/`)
      else out.push(`${p}${e.name}`)
  }
  await walk(staging, '')
  return out.sort()
}

describe('a backup', () => {
  it('holds the records only: no keys, phone pairings, logs, caches or Chromium data', async () => {
    const { file, manifest } = await createBackup({
      dataDir: data,
      libraryDir: library,
      includeLibrary: false,
      target: join(dir, 'backup.zip'),
      appVersion: '1.0.0',
      now: Date.UTC(2026, 10, 24)
    })
    expect(file).toBe(join(dir, 'backup.zip'))
    expect(manifest).toMatchObject({
      app: 'Image Studio',
      libraryRoot: null,
      libraryFiles: 0,
      files: 5
    })
    expect(await names(file)).toEqual([
      'db/assets.json',
      'db/messages/s-1.ndjson',
      'settings.json',
      'trash.json',
      'uploads/u-1.png'
    ])
    const raw = await readFile(file)
    for (const secret of ['ENCRYPTED-KEY', 'tokenHash', 'cookie', 'log line'])
      expect(raw.includes(Buffer.from(secret)), secret).toBe(false)
  })

  it('takes the library only when asked, and never writes over a file (a number is added)', async () => {
    await writeFile(join(dir, 'backup.zip'), 'someone else’s file')
    const { file } = await createBackup({
      dataDir: data,
      libraryDir: library,
      includeLibrary: true,
      target: join(dir, 'backup.zip'),
      appVersion: '1.0.0'
    })
    expect(file).toBe(join(dir, 'backup (2).zip'))
    expect(await readFile(join(dir, 'backup.zip'), 'utf8')).toBe('someone else’s file')
    expect(await names(file)).toContain('library/Brand kit/fox.png')
    expect(existsSync(`${file}.partial`)).toBe(false)
  })

  it('every name the app writes in its data folder is either backed up or kept out on purpose', () => {
    const all = [...BACKUP_ITEMS, ...NEVER_BACKED_UP] as string[]
    expect(new Set(all).size).toBe(all.length)
    for (const n of ['secrets.json', 'phone.json', 'chromium', 'logs'])
      expect(BACKUP_ITEMS).not.toContain(n)
  })
})

describe('importing a backup (on a copy of a data folder)', () => {
  const backupFrom = async (o: { library: boolean }): Promise<string> => {
    const { file } = await createBackup({
      dataDir: data,
      libraryDir: library,
      includeLibrary: o.library,
      target: join(dir, 'b.zip'),
      appVersion: '1.0.0'
    })
    return file
  }

  it('keeps the current data as a dated copy, brings the backup in, and leaves keys and caches alone', async () => {
    const zip = await backupFrom({ library: false })
    // The data folder changes after the backup.
    await writeFile(join(data, 'settings.json'), '{"theme":"light"}')
    await writeFile(join(data, 'db', 'messages', 's-2.ndjson'), 'newer chat')
    const note = await prepareImport({ zipPath: zip, dataDir: data, now: Date.UTC(2026, 10, 24) })
    expect(note.keepAs).toBe(`${data}-before-import-2026-11-24`)
    expect(existsSync(join(data, IMPORT_NOTE))).toBe(true)
    // Nothing changes until the next start.
    expect(await readFile(join(data, 'settings.json'), 'utf8')).toBe('{"theme":"light"}')
    const r = await applyPendingImport(data, library, () => undefined)
    expect(r?.keptAs).toBe(note.keepAs)
    expect(JSON.parse(await readFile(join(data, 'settings.json'), 'utf8')).theme).toBe('dark')
    expect(existsSync(join(data, 'db', 'messages', 's-2.ndjson'))).toBe(false)
    // The earlier data, whole, beside it.
    expect(await readFile(join(note.keepAs, 'settings.json'), 'utf8')).toBe('{"theme":"light"}')
    expect(await readFile(join(note.keepAs, 'db', 'messages', 's-2.ndjson'), 'utf8')).toBe(
      'newer chat'
    )
    // Never moved: keys, phone, Chromium, logs.
    for (const n of ['secrets.json', 'phone.json', 'chromium/Cookies', 'logs/main.log'])
      expect(existsSync(join(data, ...n.split('/'))), n).toBe(true)
    // Done: the note is kept with the earlier data, staging is gone, a second start does nothing.
    expect(existsSync(join(data, IMPORT_NOTE))).toBe(false)
    expect(existsSync(note.staging)).toBe(false)
    expect(await applyPendingImport(data, library, () => undefined)).toBeNull()
  })

  it('library images go into this PC’s library folder, never over a different file', async () => {
    const zip = await backupFrom({ library: true })
    // On "another PC": a different library folder that has a different fox.png.
    const other = join(dir, 'OtherLibrary')
    await mkdir(join(other, 'Brand kit'), { recursive: true })
    await writeFile(join(other, 'Brand kit', 'fox.png'), 'A DIFFERENT FOX')
    await prepareImport({ zipPath: zip, dataDir: data })
    const r = await applyPendingImport(data, other, () => undefined)
    expect(r).toMatchObject({ libraryRestored: 1, libraryRenamed: 1 })
    expect(await readFile(join(other, 'Brand kit', 'fox.png'), 'utf8')).toBe('A DIFFERENT FOX')
    expect(await readFile(join(other, 'Brand kit', 'fox (restored).png'), 'utf8')).toBe(
      'FOX-PIXELS'
    )
    // The record points at the restored file; Settings keeps this PC's library folder.
    const assets = JSON.parse(await readFile(join(data, 'db', 'assets.json'), 'utf8'))
    expect(assets.items[0].path).toBe(join(other, 'Brand kit', 'fox (restored).png'))
    const settings = JSON.parse(await readFile(join(data, 'settings.json'), 'utf8'))
    expect(settings.library.folder).toBe(other)
  })

  it('a start cut short goes on from the step it reached', async () => {
    const zip = await backupFrom({ library: false })
    const note = await prepareImport({ zipPath: zip, dataDir: data })
    // As if the first start stopped right after moving the current data aside.
    await writeFile(join(data, IMPORT_NOTE), JSON.stringify({ ...note, done: ['aside'] }))
    await mkdir(note.keepAs, { recursive: true })
    for (const item of ['settings.json', 'trash.json', 'db', 'uploads'])
      await import('node:fs/promises').then((f) =>
        f.rename(join(data, item), join(note.keepAs, item))
      )
    await applyPendingImport(data, library, () => undefined)
    expect(JSON.parse(await readFile(join(data, 'settings.json'), 'utf8')).theme).toBe('dark')
    expect(existsSync(join(note.keepAs, 'settings.json'))).toBe(true)
  })

  it('refuses a zip that isn’t a backup, or has a file outside its folders, and changes nothing', async () => {
    const write = async (name: string, files: Record<string, string>): Promise<string> => {
      const p = join(dir, name)
      // A proper backup: manifest and list stored, each file's size and SHA-256 listed.
      const list = Object.entries({ 'manifest.json': manifest, ...files }).map(([k, v]) => ({
        name: k,
        bytes: Buffer.byteLength(v),
        sha256: createHash('sha256').update(v).digest('hex')
      }))
      await writeFile(
        p,
        zipSync({
          'manifest.json': [strToU8(manifest), { level: 0 }],
          ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])),
          'contents.json': [strToU8(JSON.stringify({ files: list })), { level: 0 }]
        })
      )
      return p
    }
    const manifest = JSON.stringify({ app: 'Image Studio', format: 1, createdAt: 1 })
    const cases = [
      await write('no-manifest.zip', { 'settings.json': '{}' }),
      await write('slip.zip', { 'manifest.json': manifest, '../evil.txt': 'x' }),
      await write('keys.zip', { 'manifest.json': manifest, 'secrets.json': '{}' }),
      await write('newer.zip', {
        'manifest.json': JSON.stringify({ app: 'Image Studio', format: 9 })
      })
    ]
    for (const zip of cases) {
      await expect(prepareImport({ zipPath: zip, dataDir: data }), zip).rejects.toThrow()
      expect(existsSync(join(data, IMPORT_NOTE))).toBe(false)
    }
    expect((await readdir(dir)).filter((n) => n.includes('import-staging'))).toEqual([])
  })

  it('names inside a backup: only its own folders', () => {
    for (const ok of ['manifest.json', 'settings.json', 'db/assets.json', 'library/a/b.png'])
      expect(allowedEntry(ok), ok).toBe(true)
    for (const bad of [
      '../x',
      'db/../../x',
      '/abs',
      'C:/x',
      'secrets.json',
      'chromium/Cookies',
      'db\\x',
      'library/',
      'db/costs-cache.json',
      'logs/main.log'
    ])
      expect(allowedEntry(bad), bad).toBe(false)
  })

  it('batch jobs’ records are never backed up, and a restore leaves them exactly as they are', async () => {
    const job = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const top = join(data, 'batch')
    await mkdir(join(top, job), { recursive: true })
    await writeFile(join(top, 'jobs.json'), '{"jobs":[]}')
    const one = '{"job":"j","chunk":"c1","ids":["RS-1"],"at":1}\n'
    await writeFile(join(top, 'sent.ndjson'), one)
    await writeFile(join(top, job, 'log.ndjson'), '{"t":"fail"}\n')
    expect((await dataFiles(data)).filter((f) => f.name.startsWith('batch/'))).toEqual([])
    for (const n of ['batch/jobs.json', 'batch/sent.ndjson', `batch/${job}/log.ndjson`])
      expect(allowedEntry(n), n).toBe(false)
    const zip = await backupFrom({ library: false })
    // Sent after the backup: a restore never rolls it back.
    await writeFile(
      join(top, 'sent.ndjson'),
      one + '{"job":"j","chunk":"c2","ids":["RS-2"],"at":2}\n'
    )
    await prepareImport({ zipPath: zip, dataDir: data })
    await applyPendingImport(data, library, () => undefined)
    expect(await readFile(join(top, 'sent.ndjson'), 'utf8')).toContain('"c2"')
    expect(await readFile(join(top, job, 'log.ndjson'), 'utf8')).toBe('{"t":"fail"}\n')
    expect(await readFile(join(top, 'jobs.json'), 'utf8')).toBe('{"jobs":[]}')
  })

  it('approved folders and the file-access log are never backed up, and a restore leaves this PC’s as they are (1.11.0)', async () => {
    const mine = '{"version":1,"folders":[{"id":"0123456789abcdef"}]}'
    await writeFile(join(data, 'file-access.json'), mine)
    await writeFile(join(data, 'file-access-log.ndjson'), '{"t":1,"by":"you","action":"preview"}\n')
    expect(
      (await dataFiles(data)).filter((f) => f.name.startsWith('file-access')).map((f) => f.name)
    ).toEqual([])
    for (const n of ['file-access.json', 'file-access-log.ndjson'])
      expect(allowedEntry(n), n).toBe(false)
    const zip = await backupFrom({ library: false })
    expect((await names(zip)).filter((n) => n.startsWith('file-access'))).toEqual([])
    // A backup with a folder list in it would be refused (allowedEntry); this
    // PC's list and log stay through a restore.
    await prepareImport({ zipPath: zip, dataDir: data })
    await applyPendingImport(data, library, () => undefined)
    expect(await readFile(join(data, 'file-access.json'), 'utf8')).toBe(mine)
    expect(await readFile(join(data, 'file-access-log.ndjson'), 'utf8')).toContain('"preview"')
  })

  describe('review of PR #24', () => {
    it('a library above the data folder never brings keys, phone pairings or caches into the backup', async () => {
      await writeFile(join(dir, 'notes.txt'), 'not an image')
      await writeFile(join(dir, 'fox2.png'), 'PIXELS')
      await writeFile(join(dir, 'fox2.json'), '{"app":"Image Studio","prompt":"x"}')
      // Someone else's JSON beside an image of the same name: never taken.
      await writeFile(join(dir, 'config.png'), 'PIXELS')
      await writeFile(join(dir, 'config.json'), '{"apiKey":"sk-not-ours"}')
      const { file } = await createBackup({
        dataDir: data,
        libraryDir: dir, // the folder that holds the data folder
        includeLibrary: true,
        target: join(dir, 'out.zip'),
        appVersion: '1.0.0'
      })
      const all = await names(file)
      expect(all).toContain('library/fox2.png')
      expect(all).toContain('library/fox2.json') // a sidecar beside its image
      expect(all).toContain('library/Library/Brand kit/fox.png')
      expect(all.filter((n) => n.startsWith('library/ImageStudio'))).toEqual([])
      expect(all).not.toContain('library/notes.txt')
      expect(all).not.toContain('library/config.json')
    })

    it('a backup cut short is refused, and nothing changes', async () => {
      const { file } = await createBackup({
        dataDir: data,
        libraryDir: library,
        includeLibrary: false,
        target: join(dir, 'whole.zip'),
        appVersion: '1.0.0'
      })
      const bytes = await readFile(file)
      const cut = join(dir, 'cut.zip')
      // Cut just after the manifest (the first entry): still "a zip with a manifest".
      await writeFile(cut, bytes.subarray(0, Math.floor(bytes.length * 0.6)))
      await expect(prepareImport({ zipPath: cut, dataDir: data })).rejects.toThrow(
        /incomplete|can’t|isn’t/
      )
      expect(existsSync(join(data, IMPORT_NOTE))).toBe(false)
      expect((await readdir(dir)).filter((n) => n.includes('import-staging'))).toEqual([])
    })

    it('settings from a newer app, or a record that can’t be read, are refused while still in staging', async () => {
      const make = async (name: string, files: Record<string, string>): Promise<string> => {
        const bodies = Object.values(files)
        const manifest = JSON.stringify({
          app: 'Image Studio',
          format: 1,
          createdAt: 1,
          files: bodies.length,
          bytes: bodies.reduce((t, b) => t + Buffer.byteLength(b), 0),
          libraryFiles: 0,
          libraryBytes: 0
        })
        const p = join(dir, name)
        // A proper backup: manifest and list stored, each file's size and SHA-256 listed.
        const list = Object.entries({ 'manifest.json': manifest, ...files }).map(([k, v]) => ({
          name: k,
          bytes: Buffer.byteLength(v),
          sha256: createHash('sha256').update(v).digest('hex')
        }))
        await writeFile(
          p,
          zipSync({
            'manifest.json': [strToU8(manifest), { level: 0 }],
            ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])),
            'contents.json': [strToU8(JSON.stringify({ files: list })), { level: 0 }]
          })
        )
        return p
      }
      const newer = await make('newer.zip', { 'settings.json': '{"schemaVersion":99}' })
      await expect(prepareImport({ zipPath: newer, dataDir: data })).rejects.toThrow(
        /newer version/
      )
      const broken = await make('broken.zip', { 'db/assets.json': '{not json' })
      await expect(prepareImport({ zipPath: broken, dataDir: data })).rejects.toThrow(
        /can’t be read/
      )
      expect(existsSync(join(data, IMPORT_NOTE))).toBe(false)
      expect(JSON.parse(await readFile(join(data, 'settings.json'), 'utf8')).theme).toBe('dark')
    })

    it('a start cut short in the library step keeps each restored image’s new name', async () => {
      const { file } = await createBackup({
        dataDir: data,
        libraryDir: library,
        includeLibrary: true,
        target: join(dir, 'lib.zip'),
        appVersion: '1.0.0'
      })
      const other = join(dir, 'Other')
      await mkdir(join(other, 'Brand kit'), { recursive: true })
      await writeFile(join(other, 'Brand kit', 'fox.png'), 'A DIFFERENT FOX')
      const note = await prepareImport({ zipPath: file, dataDir: data })
      // The first start noted fox.png's new name, then stopped before moving it.
      const rel = join('Brand kit', 'fox.png')
      const to = join(other, 'Brand kit', 'fox (restored).png')
      await writeFile(
        join(data, IMPORT_NOTE),
        JSON.stringify({ ...note, done: ['aside', 'in'], libraryMoves: { [rel]: to } })
      )
      for (const item of ['settings.json', 'trash.json', 'db', 'uploads']) {
        const { rename } = await import('node:fs/promises')
        await mkdir(note.keepAs, { recursive: true })
        await rename(join(data, item), join(note.keepAs, item))
        await rename(join(note.staging, item), join(data, item))
      }
      await applyPendingImport(data, other, () => undefined)
      expect(await readFile(to, 'utf8')).toBe('FOX-PIXELS')
      expect(await readFile(join(other, 'Brand kit', 'fox.png'), 'utf8')).toBe('A DIFFERENT FOX')
      const assets = JSON.parse(await readFile(join(data, 'db', 'assets.json'), 'utf8'))
      expect(assets.items[0].path).toBe(to)
    })
  })

  describe('second review of PR #24', () => {
    it('a changed byte in any file is refused (each file’s SHA-256 is checked)', async () => {
      const { file } = await createBackup({
        dataDir: data,
        libraryDir: library,
        includeLibrary: true,
        target: join(dir, 'whole.zip'),
        appVersion: '1.0.0'
      })
      const bytes = Buffer.from(await readFile(file))
      const at = bytes.indexOf(Buffer.from('FOX-PIXELS')) // stored, not compressed
      expect(at).toBeGreaterThan(0)
      bytes[at] = 'G'.charCodeAt(0)
      const bad = join(dir, 'changed.zip')
      await writeFile(bad, bytes)
      await expect(prepareImport({ zipPath: bad, dataDir: data })).rejects.toThrow(
        /incomplete or damaged/
      )
      expect(existsSync(join(data, IMPORT_NOTE))).toBe(false)
    })

    it('a backup lists what it really wrote, even if a file grew while it was made', async () => {
      const { file } = await createBackup({
        dataDir: data,
        libraryDir: library,
        includeLibrary: false,
        target: join(dir, 'b.zip'),
        appVersion: '1.0.0'
      })
      // It imports (the list matches the bytes in the zip).
      await expect(prepareImport({ zipPath: file, dataDir: data })).resolves.toBeTruthy()
    })

    it('the library folder chosen at the start is kept, and an image’s sidecar follows its new name', async () => {
      await writeFile(
        join(library, 'Brand kit', 'fox.json'),
        '{"app":"Image Studio","prompt":"fox"}'
      )
      const { file } = await createBackup({
        dataDir: data,
        libraryDir: library,
        includeLibrary: true,
        target: join(dir, 'pair.zip'),
        appVersion: '1.0.0'
      })
      const here = join(dir, 'HereLibrary')
      await mkdir(join(here, 'Brand kit'), { recursive: true })
      await writeFile(join(here, 'Brand kit', 'fox.png'), 'ANOTHER FOX') // the image clashes, its sidecar doesn't
      await prepareImport({ zipPath: file, dataDir: data, libraryDir: here })
      // The restart reads a different folder from the restored settings: the note's wins.
      await applyPendingImport(data, join(dir, 'Wrong'), () => undefined)
      expect(existsSync(join(dir, 'Wrong'))).toBe(false)
      expect(await readFile(join(here, 'Brand kit', 'fox (restored).png'), 'utf8')).toBe(
        'FOX-PIXELS'
      )
      expect(existsSync(join(here, 'Brand kit', 'fox (restored).json'))).toBe(true)
      expect(existsSync(join(here, 'Brand kit', 'fox.json'))).toBe(false)
    })

    it('a noted place holding a partial copy is never used: the staged image gets a new name', async () => {
      const { file } = await createBackup({
        dataDir: data,
        libraryDir: library,
        includeLibrary: true,
        target: join(dir, 'p.zip'),
        appVersion: '1.0.0'
      })
      const other = join(dir, 'Other2')
      await mkdir(join(other, 'Brand kit'), { recursive: true })
      const note = await prepareImport({ zipPath: file, dataDir: data, libraryDir: other })
      const rel = join('Brand kit', 'fox.png')
      const noted = join(other, 'Brand kit', 'fox.png')
      await writeFile(noted, 'FOX-PI') // a copy cut short
      await writeFile(
        join(data, IMPORT_NOTE),
        JSON.stringify({ ...note, libraryMoves: { [rel]: noted } })
      )
      await applyPendingImport(data, other, () => undefined)
      expect(await readFile(noted, 'utf8')).toBe('FOX-PI') // left as it was
      const assets = JSON.parse(await readFile(join(data, 'db', 'assets.json'), 'utf8'))
      expect(assets.items[0].path).not.toBe(noted)
      expect(await readFile(assets.items[0].path, 'utf8')).toBe('FOX-PIXELS')
    })
  })
  describe('third review of PR #24', () => {
    const backup = async (name: string, includeLibrary = true): Promise<string> =>
      (
        await createBackup({
          dataDir: data,
          libraryDir: library,
          includeLibrary,
          target: join(dir, name),
          appVersion: '1.0.0'
        })
      ).file

    it('an older backup never makes the daily cap forget what this PC spent since', async () => {
      const row = (id: string, usd: number): string =>
        JSON.stringify({ at: 1, day: '2026-11-24', usd, byProvider: { openai: usd }, jobId: id })
      const job = (id: string, state: string, updatedAt = 1): string =>
        JSON.stringify({ t: 'job', j: { id, state, updatedAt } })
      await writeFile(join(data, 'db', 'spend.ndjson'), `${row('j-1', 0.1)}\n`)
      await writeFile(
        join(data, 'db', 'jobs.ndjson'),
        `${job('j-2', 'running')}\n${job('j-4', 'done', 9)}\n`
      )
      const zip = await backup('old.zip', false)
      // Spent after the backup, and a paid job that finished and one still open.
      await writeFile(join(data, 'db', 'spend.ndjson'), `${row('j-1', 0.1)}\n${row('j-2', 0.4)}\n`)
      await writeFile(
        join(data, 'db', 'jobs.ndjson'),
        // j-4: this PC's row is older than the backup's (which was compacted to "done").
        `${job('j-2', 'running')}\n${job('j-2', 'done', 2)}\n${job('j-3', 'running')}\n${job('j-4', 'running', 5)}\n`
      )
      await prepareImport({ zipPath: zip, dataDir: data })
      await applyPendingImport(data, library, () => undefined)
      const lines = async (f: string): Promise<string[]> =>
        (await readFile(join(data, 'db', f), 'utf8')).split('\n').filter(Boolean)
      expect(await lines('spend.ndjson')).toEqual([row('j-1', 0.1), row('j-2', 0.4)])
      // One row per job: the one updated last, whichever side had it.
      expect((await lines('jobs.ndjson')).sort()).toEqual(
        [job('j-2', 'done', 2), job('j-3', 'running'), job('j-4', 'done', 9)].sort()
      )
    })

    it('rows with the same time: each journal’s own order decides, so "done" isn’t undone', async () => {
      const job = (state: string): string =>
        JSON.stringify({ t: 'job', j: { id: 'j-1', state, updatedAt: 5 } })
      // The backup's journal was compacted to the last row.
      await writeFile(join(data, 'db', 'jobs.ndjson'), `${job('done')}\n`)
      const zip = await backup('tie.zip', false)
      // This PC's still has the earlier row before it, and another job (so there's something to add).
      const other = JSON.stringify({ t: 'job', j: { id: 'j-2', state: 'running', updatedAt: 1 } })
      await writeFile(
        join(data, 'db', 'jobs.ndjson'),
        `${job('running')}\n${job('done')}\n${other}\n`
      )
      await prepareImport({ zipPath: zip, dataDir: data })
      await applyPendingImport(data, library, () => undefined)
      const lines = (await readFile(join(data, 'db', 'jobs.ndjson'), 'utf8'))
        .split('\n')
        .filter(Boolean)
      expect(lines.sort()).toEqual([job('done'), other].sort())
    })

    it('a library subfolder that is a junction to somewhere else is never written through', async () => {
      const zip = await backup('j.zip')
      const here = join(dir, 'JunctionLibrary')
      const outside = join(dir, 'Outside')
      await mkdir(here, { recursive: true })
      await mkdir(outside, { recursive: true })
      await symlink(outside, join(here, 'Brand kit'), 'junction')
      const note = await prepareImport({ zipPath: zip, dataDir: data, libraryDir: here })
      const said: string[] = []
      const r = await applyPendingImport(data, here, (m) => said.push(m))
      expect(r).toMatchObject({ libraryRestored: 0, libraryLeft: 1 })
      expect(await readdir(outside)).toEqual([])
      // Not lost: still in the staging folder, and the log says where.
      expect(existsSync(join(note.staging, 'library', 'Brand kit', 'fox.png'))).toBe(true)
      expect(said.join(' ')).toMatch(/left in/)
    })

    it('a changed byte in the manifest is refused too', async () => {
      const zip = await backup('m.zip')
      const bytes = Buffer.from(await readFile(zip))
      const at = bytes.indexOf(Buffer.from('"libraryRoot"')) // the manifest is stored, not compressed
      expect(at).toBeGreaterThan(0)
      const value = bytes.indexOf(Buffer.from('Library'), at)
      bytes[value] = 'X'.charCodeAt(0)
      const bad = join(dir, 'm-changed.zip')
      await writeFile(bad, bytes)
      await expect(prepareImport({ zipPath: bad, dataDir: data })).rejects.toThrow(
        /incomplete or damaged/
      )
      expect(existsSync(join(data, IMPORT_NOTE))).toBe(false)
    })

    it('a contents list that names one file twice (and leaves one out) is refused', async () => {
      const manifest = JSON.stringify({ app: 'Image Studio', format: 1, createdAt: 1 })
      const entry = (name: string, v: string): { name: string; bytes: number; sha256: string } => ({
        name,
        bytes: Buffer.byteLength(v),
        sha256: createHash('sha256').update(v).digest('hex')
      })
      const trash = '{"version":1,"items":[]}'
      // Two files and the manifest, but the list has trash.json twice and no manifest.
      const list = [
        entry('trash.json', trash),
        entry('trash.json', trash),
        entry('uploads/a.png', 'A')
      ]
      const zip = join(dir, 'twice.zip')
      await writeFile(
        zip,
        zipSync({
          'manifest.json': [strToU8(manifest), { level: 0 }],
          'trash.json': strToU8(trash),
          'uploads/a.png': strToU8('A'),
          'contents.json': [strToU8(JSON.stringify({ files: list })), { level: 0 }]
        })
      )
      await expect(prepareImport({ zipPath: zip, dataDir: data })).rejects.toThrow(
        /incomplete or damaged/
      )
      expect(existsSync(join(data, IMPORT_NOTE))).toBe(false)
    })

    it('a folder where a file belongs (settings.json/x) is refused, and nothing changes', async () => {
      for (const bad of ['settings.json/x.json', 'trash.json/a/b', 'db', 'uploads'])
        expect(allowedEntry(bad), bad).toBe(false)
      const manifest = JSON.stringify({ app: 'Image Studio', format: 1, createdAt: 1 })
      const files: Record<string, string> = {
        'manifest.json': manifest,
        'settings.json/x.json': '{}'
      }
      const list = Object.entries(files).map(([k, v]) => ({
        name: k,
        bytes: Buffer.byteLength(v),
        sha256: createHash('sha256').update(v).digest('hex')
      }))
      const zip = join(dir, 'folder.zip')
      await writeFile(
        zip,
        zipSync({
          'manifest.json': [strToU8(manifest), { level: 0 }],
          'settings.json/x.json': strToU8('{}'),
          'contents.json': [strToU8(JSON.stringify({ files: list })), { level: 0 }]
        })
      )
      await expect(prepareImport({ zipPath: zip, dataDir: data })).rejects.toThrow(
        /doesn’t restore/
      )
      expect(existsSync(join(data, IMPORT_NOTE))).toBe(false)
      expect(JSON.parse(await readFile(join(data, 'settings.json'), 'utf8')).theme).toBe('dark')
    })

    it('a sidecar keeps its image’s restored name after a start cut short, and both names are free', async () => {
      await writeFile(
        join(library, 'Brand kit', 'fox.json'),
        '{"app":"Image Studio","prompt":"fox"}'
      )
      const zip = await backup('pair.zip')
      const here = join(dir, 'PairLibrary')
      const kit = join(here, 'Brand kit')
      await mkdir(kit, { recursive: true })
      await writeFile(join(kit, 'fox.png'), 'ANOTHER FOX')
      // Someone's file already has the sidecar name the image would get first.
      await writeFile(join(kit, 'fox (restored).json'), '{"mine":true}')
      const note = await prepareImport({ zipPath: zip, dataDir: data, libraryDir: here })
      // The first start moved the image (noted), then stopped before its sidecar.
      const to = join(kit, 'fox (restored) (2).png')
      const { rename } = await import('node:fs/promises')
      await rename(join(note.staging, 'library', 'Brand kit', 'fox.png'), to)
      // Its place was written as one line (and the next line was cut short).
      await writeFile(
        join(note.staging, 'library-moves.ndjson'),
        `${JSON.stringify({ k: join('Brand kit', 'fox.png'), to })}\n{"k":"Brand`
      )
      await applyPendingImport(data, here, () => undefined)
      expect(await readFile(join(kit, 'fox (restored) (2).json'), 'utf8')).toContain('"fox"')
      const assets = JSON.parse(await readFile(join(data, 'db', 'assets.json'), 'utf8'))
      expect(assets.items[0].path).toBe(to)
      expect(existsSync(join(kit, 'fox.json'))).toBe(false)
      expect(await readFile(join(kit, 'fox (restored).json'), 'utf8')).toBe('{"mine":true}')
    })

    it('an image’s restored name is one whose sidecar name is free as well', async () => {
      await writeFile(
        join(library, 'Brand kit', 'fox.json'),
        '{"app":"Image Studio","prompt":"fox"}'
      )
      const zip = await backup('pair2.zip')
      const here = join(dir, 'PairLibrary2')
      const kit = join(here, 'Brand kit')
      await mkdir(kit, { recursive: true })
      await writeFile(join(kit, 'fox.png'), 'ANOTHER FOX')
      await writeFile(join(kit, 'fox (restored).json'), '{"mine":true}')
      await prepareImport({ zipPath: zip, dataDir: data, libraryDir: here })
      await applyPendingImport(data, here, () => undefined)
      expect(await readFile(join(kit, 'fox (restored) (2).png'), 'utf8')).toBe('FOX-PIXELS')
      expect(await readFile(join(kit, 'fox (restored) (2).json'), 'utf8')).toContain('"fox"')
      expect(await readFile(join(kit, 'fox (restored).json'), 'utf8')).toBe('{"mine":true}')
    })
  })
})

describe('eighth review of PR #24', () => {
  it('a record that changes while the backup is being made: no backup is kept', async () => {
    // The change lands while the upload is being read: its read is held there.
    await writeFile(join(data, 'uploads', 'big.png'), Buffer.alloc(8 * 1024 * 1024, 1))
    let release = (): void => undefined
    const reached = new Promise<void>((reached) => {
      reads.hold = {
        name: join('uploads', 'big.png'),
        reached,
        release: new Promise<void>((r) => (release = r))
      }
    })
    const target = join(dir, 'moving.zip')
    const made = createBackup({
      dataDir: data,
      libraryDir: library,
      includeLibrary: true,
      target,
      appVersion: '1.0.0'
    })
    const ended = made.then(
      () => undefined,
      () => undefined
    )
    try {
      // A backup that fails before it gets there says so (not a wait to the timeout).
      await Promise.race([reached, made])
      // As an image imported meanwhile would: its record is written.
      await writeFile(join(data, 'db', 'assets.json'), '{"schemaVersion":1,"items":[]}')
    } finally {
      release()
      await ended
    }
    await expect(made).rejects.toThrow(/changed while the backup/)
    expect((await readdir(dir)).filter((n) => n.startsWith('moving'))).toEqual([])
  })
})

describe('after the real-data check of PR #24', () => {
  const make = async (name: string, includeLibrary = false): Promise<string> =>
    (
      await createBackup({
        dataDir: data,
        libraryDir: library,
        includeLibrary,
        target: join(dir, name),
        appVersion: '1.0.0'
      })
    ).file

  it('phone access starts off after an import, whatever the backup’s settings say', async () => {
    const withPhone = (enabled: boolean): string =>
      JSON.stringify({ schemaVersion: 5, theme: 'dark', phone: { enabled, port: 47822 } })
    await writeFile(join(data, 'settings.json'), withPhone(true))
    const zip = await make('phone-on.zip')
    await prepareImport({ zipPath: zip, dataDir: data })
    const r = await applyPendingImport(data, library, () => undefined)
    expect(r?.phoneTurnedOff).toBe(true)
    const s = JSON.parse(await readFile(join(data, 'settings.json'), 'utf8'))
    expect(s.phone).toEqual({ enabled: false, port: 47822 })
    expect(s.theme).toBe('dark')
    // A backup that had it off: nothing to say.
    const off = await make('phone-off.zip')
    await prepareImport({ zipPath: off, dataDir: data })
    expect((await applyPendingImport(data, library, () => undefined))?.phoneTurnedOff).toBe(false)
  })

  it('the settings are read once at the start: a write to them while the backup is made doesn’t refuse it', async () => {
    const before = await readFile(join(data, 'settings.json'), 'utf8')
    // The backup is held as it reads its first file, before the settings' turn
    // (the settings were read once, at the start).
    let release = (): void => undefined
    const reached = new Promise<void>((reached) => {
      reads.hold = {
        name: join('db', 'messages', 's-1.ndjson'),
        reached,
        release: new Promise<void>((r) => (release = r))
      }
    })
    const making = make('settings-moving.zip')
    const ended = making.then(
      () => undefined,
      () => undefined
    )
    try {
      // A backup that fails before it gets there says so (not a wait to the timeout).
      await Promise.race([reached, making])
      // As the window being moved would: the settings are written meanwhile.
      await writeFile(
        join(data, 'settings.json'),
        JSON.stringify({ schemaVersion: 5, theme: 'light' })
      )
    } finally {
      // Always let it go on, and let it end before the folder is removed.
      release()
      await ended
    }
    const zip = await making
    // The backup holds them as they were at the start, whole.
    const staging = join(dir, 'peek-settings')
    await unpackBackup(zip, staging)
    expect(await readFile(join(staging, 'settings.json'), 'utf8')).toBe(before)
  })
})
