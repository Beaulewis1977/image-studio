// One backup or import at a time (PR #24, review 8): while one runs, new paid
// requests are frozen, and a second backup or import is refused, so one
// finishing can't lift the other's freeze. Temp folders only.

import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobJournal } from '../src/main/chat/jobs'
import { makeTemp, removeTemp } from './helpers'
import { pushed, until } from './until'

type Handler = (e: unknown, ...args: unknown[]) => Promise<unknown>
const handlers = new Map<string, Handler>()
const picked = { save: '', open: '' }
vi.mock('electron', () => ({
  app: { getPath: () => '', getVersion: () => '1.0.0' },
  dialog: {
    showSaveDialog: async () => ({ canceled: false, filePath: picked.save }),
    showOpenDialog: async () => ({ canceled: false, filePaths: [picked.open] })
  }
}))
vi.mock('../src/main/ipc-guard', () => ({
  handle: (name: string, fn: Handler) => handlers.set(name, fn)
}))

const { registerBackupIpc } = await import('../src/main/ipc-backup')

let dir = ''
let data = ''
let jobs: JobJournal
let relaunched = 0
/** What the backup asked of the app (freeze, relaunch), as it asks: what the waits below watch. */
let asked: string[] = []
const call = (name: string, ...args: unknown[]): Promise<unknown> =>
  handlers.get(name)!({}, ...args)

beforeEach(async () => {
  dir = await makeTemp('backup-freeze')
  data = join(dir, 'ImageStudio')
  await mkdir(join(data, 'db'), { recursive: true })
  await mkdir(join(data, 'uploads'), { recursive: true })
  await writeFile(join(data, 'settings.json'), '{"schemaVersion":5}')
  // Big enough that a backup is still being written a moment later.
  await writeFile(join(data, 'uploads', 'big.png'), Buffer.alloc(16 * 1024 * 1024, 1))
  jobs = new JobJournal(JobJournal.pathIn(data), () => [data])
  await jobs.load()
  relaunched = 0
  asked = []
  handlers.clear()
  registerBackupIpc({
    dataDir: data,
    libraryDir: () => join(dir, 'Library'),
    window: () => undefined,
    fixtures: true,
    // As in src/main/index.ts (checked below).
    freeze: (why) => {
      asked.push('freeze')
      if (jobs.frozen || jobs.active().length) return false
      jobs.frozen = why
      return true
    },
    unfreeze: () => {
      jobs.frozen = null
    },
    relaunch: () => {
      relaunched++
      asked.push('relaunch')
    }
  })
})
afterEach(async () => {
  await removeTemp(dir)
})

const frozen = async (): Promise<void> => {
  await until(
    'the backup to freeze the app',
    () => {
      if (!jobs.frozen) throw new Error('not frozen yet')
    },
    pushed(asked)
  )
}

describe('one backup or import at a time', () => {
  it('the app’s own freeze is the one tested here', () => {
    const main = readFileSync(join(import.meta.dirname, '../src/main/index.ts'), 'utf8')
    expect(main).toMatch(/if \(jobs\.frozen \|\| jobs\.active\(\)\.length\) return false/)
  })

  it('a second backup while one is being made is refused, and the first one’s freeze stays until it’s done', async () => {
    picked.save = join(dir, 'one.zip')
    const first = call('backup:create', false)
    await frozen()
    picked.save = join(dir, 'two.zip')
    await expect(call('backup:create', false)).rejects.toThrow(/is under way/)
    // The refused one didn't lift the freeze: still nothing paid can start.
    expect(jobs.frozen).toMatch(/backup is being made/)
    await expect(
      jobs.begin({ sessionId: 's', messageId: 'm', op: 'chat', provider: 'openai', model: 'x' })
    ).rejects.toThrow(/backup is being made/)
    await expect(first).resolves.toMatchObject({ name: 'one.zip' })
    expect(jobs.frozen).toBeNull()
  })

  it('an import while a backup is being made is refused; after it, the import freezes until the restart', async () => {
    picked.save = join(dir, 'made.zip')
    await call('backup:create', false)
    picked.open = join(dir, 'made.zip')
    const choice = (await call('backup:chooseImport')) as { token: string }
    picked.save = join(dir, 'again.zip')
    const making = call('backup:create', false)
    await frozen()
    await expect(call('backup:import', choice.token)).rejects.toThrow(/is under way/)
    await making
    expect(jobs.frozen).toBeNull()
    // The refused import kept its pick: now it goes ahead, and stays frozen.
    await expect(call('backup:import', choice.token)).resolves.toBeTruthy()
    expect(jobs.frozen).toMatch(/being imported/)
    await expect(call('backup:create', false)).rejects.toThrow(/is under way/)
    await until(
      'the import to restart the app',
      () => {
        if (!relaunched) throw new Error('not restarted yet')
      },
      pushed(asked)
    )
  })

  it('a paid request under way (one being submitted too) refuses both, and nothing is frozen', async () => {
    await jobs.begin({ sessionId: 's', messageId: 'm', op: 'chat', provider: 'openai', model: 'x' })
    picked.save = join(dir, 'busy.zip')
    await expect(call('backup:create', false)).rejects.toThrow(/is under way/)
    expect(jobs.frozen).toBeNull()
  })

  it('an import that can’t be prepared lifts its freeze', async () => {
    picked.open = join(dir, 'made.zip')
    picked.save = join(dir, 'made.zip')
    await call('backup:create', false)
    const choice = (await call('backup:chooseImport')) as { token: string }
    // The picked file is damaged before the import reads it.
    await writeFile(join(dir, 'made.zip'), 'nope')
    await expect(call('backup:import', choice.token)).rejects.toThrow()
    expect(jobs.frozen).toBeNull()
    expect(relaunched).toBe(0)
  })
})
