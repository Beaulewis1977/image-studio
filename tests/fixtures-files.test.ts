// Fixtures mode's approved sample folders (Phase 12a), in a temp folder: made
// once and never over anything, approved in the fixtures' own data folder
// (outside it), valid for the store's own checks, shown with the sample PC's
// paths, and the big image really is over 40 MP.

import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { realpath } from 'node:fs/promises'
import { inspectImage } from '../src/main/edits/inspect'
import { isLargeImage } from '../src/shared/edits'
import { createPathMasker, fixturesDisplayRules } from '../src/main/fixtures/display'
import { ART_ID, NOTES_ID, prepareSampleFolders } from '../src/main/fixtures/files'
import { FileGuard } from '../src/main/files/guard'
import { FILE_ACCESS_FILE, FolderStore } from '../src/main/files/store'
import { makeTemp, removeTemp } from './helpers'

let root = ''
let data = ''

beforeEach(async () => {
  root = await realpath(await makeTemp('fixtures-files'))
  data = join(root, 'appdata')
})
afterEach(async () => {
  await removeTemp(root)
})

describe('fixtures mode’s sample folders', () => {
  it('two approved folders outside the app data folder, valid for the store', async () => {
    await prepareSampleFolders(root, data, Date.UTC(2026, 11, 17))
    const s: { store?: FolderStore } = {}
    const guard = new FileGuard({
      dataDir: data,
      systemDirs: [],
      folders: () => s.store?.list() ?? []
    })
    s.store = new FolderStore(join(data, FILE_ACCESS_FILE), [data], guard)
    await s.store.load()
    expect(s.store.list().map((f) => [f.id, f.name])).toEqual([
      [ART_ID, 'Art'],
      [NOTES_ID, 'Notes']
    ])
    for (const f of s.store.list()) expect((await guard.status(f)).state).toBe('ok')
    // Phase 12b: the AI may read Notes; Art stays off.
    expect(s.store.aiFolders().map((f) => f.id)).toEqual([NOTES_ID])
    // The key file is there, but never readable through the guard.
    await expect(guard.resolve(ART_ID, ['.env'], 'file')).rejects.toThrow(/never shown or read/)
    await expect(guard.resolve(ART_ID, ['Shared'], 'folder')).rejects.toThrow(/aren’t followed/)
  })

  it('the big image is over 40 MP and small on disk', async () => {
    await prepareSampleFolders(root, data, 0)
    const big = await readFile(join(root, 'files', 'Art', 'big 8k.png'))
    const facts = inspectImage(big)
    expect([facts.width, facts.height]).toEqual([6480, 6480])
    expect(isLargeImage(facts)).toBe(true)
    expect(big.byteLength).toBeLessThan(4 * 1024 * 1024)
  })

  it('made once, never over anything', async () => {
    await prepareSampleFolders(root, data, 1)
    const todo = join(root, 'files', 'Notes', 'todo.txt')
    await writeFile(todo, 'my own edit')
    const list = await readFile(join(data, FILE_ACCESS_FILE), 'utf8')
    const before = (await stat(join(root, 'files', 'Art', 'big 8k.png'))).mtimeMs
    await prepareSampleFolders(root, data, 2)
    expect(await readFile(todo, 'utf8')).toBe('my own edit')
    expect(await readFile(join(data, FILE_ACCESS_FILE), 'utf8')).toBe(list)
    expect((await stat(join(root, 'files', 'Art', 'big 8k.png'))).mtimeMs).toBe(before)
  })

  it('shows the sample PC’s paths', () => {
    const mask = createPathMasker(fixturesDisplayRules(root, 'C:\\nowhere'))
    expect(mask(join(root, 'files', 'Art'))).toBe('C:\\Users\\alex\\Pictures\\Art')
    expect(mask(join(root, 'files', 'Notes', 'todo.txt'))).toBe(
      'C:\\Users\\alex\\Documents\\Notes\\todo.txt'
    )
  })
})
