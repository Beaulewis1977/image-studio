// Back up and import (Phase 8, A1). Everything happens in a temp folder: a
// made-up data folder and library, never the real ones. Import is only ever
// tested on such a copy.

import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  allowedEntry,
  applyPendingImport,
  BACKUP_ITEMS,
  createBackup,
  IMPORT_NOTE,
  NEVER_BACKED_UP,
  prepareImport,
  unpackBackup
} from '../src/main/services/backup'
import { makeTemp, removeTemp } from './helpers'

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
    'settings.json': JSON.stringify({ theme: 'dark', library: { folder: library } }),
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
      await writeFile(
        p,
        zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])))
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
})
