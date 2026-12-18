// File access's IPC (Phase 12a): the window sends an approved folder's id and
// names only (a path, `..`, a bad SHA-256 or chat id is refused before the
// explorer is asked, and logged as refused: what was tried, never what was
// sent), a folder is approved only through the folder picker
// (never in fixtures mode), none of the channels is on the phone's allow-list,
// and nothing in file access opens a file in another program.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (e: unknown, ...args: unknown[]) => unknown
const handlers = vi.hoisted(() => new Map<string, Handler>())
const electron = vi.hoisted(() => ({
  dialogs: [] as unknown[],
  pick: null as null | { canceled: boolean; filePaths: string[] }
}))

vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: async (...a: unknown[]) => {
      electron.dialogs.push(a.at(-1))
      return electron.pick ?? { canceled: true, filePaths: [] }
    }
  }
}))
vi.mock('../src/main/ipc-guard', () => ({
  handle: (name: string, fn: Handler) => handlers.set(name, fn)
}))

const { registerFilesIpc } = await import('../src/main/ipc-files')
const { FilePreviews } = await import('../src/main/files/ai-previews')
const previews = new FilePreviews()
const { RPC } = await import('../src/main/phone/rpc')

const ID = 'a1b2c3d4e5f60718'
let calls: { name: string; args: unknown[] }[] = []
const explorer = new Proxy(
  {},
  {
    get:
      (_t, name: string) =>
      (...args: unknown[]) => {
        calls.push({ name, args })
        return Promise.resolve({ ok: true })
      }
  }
)

const call = (name: string, ...args: unknown[]): Promise<unknown> =>
  Promise.resolve().then(() => handlers.get(name)!({}, ...args))

function register(fixtures: boolean): void {
  handlers.clear()
  registerFilesIpc({ explorer: explorer as never, previews, window: () => undefined, fixtures })
}

beforeEach(() => {
  calls = []
  electron.dialogs = []
  electron.pick = null
  register(false)
})

describe('file access’s channels', () => {
  it('are the window’s only: none is on the phone’s allow-list', () => {
    const files = [...handlers.keys()]
    expect(files.length).toBeGreaterThan(10)
    expect(files.every((c) => c.startsWith('files:'))).toBe(true)
    expect(Object.values(RPC).filter((m) => m.channel.startsWith('files:'))).toEqual([])
  })

  it('take an approved folder’s id and names, never a path', async () => {
    await call('files:list', ID, ['Cards'])
    expect(calls).toEqual([{ name: 'list', args: [ID, ['Cards']] }])
    for (const [id, names] of [
      ['C:\\Users\\alex\\Pictures', []],
      ['A1B2C3D4E5F60718', []],
      [ID, 'Cards'],
      [ID, ['..', 'secrets.json']],
      [ID, ['C:\\Windows\\win.ini']],
      [ID, ['notes.txt:hidden']],
      [ID, ['Cards', 3]]
    ] as const)
      await expect(call('files:preview', id, names), JSON.stringify([id, names])).rejects.toThrow()
    await expect(call('files:attach', ID, ['a.png'], 'not-a-sha', 's-1')).rejects.toThrow()
    await expect(call('files:attach', ID, ['a.png'], 'a'.repeat(64), '../x')).rejects.toThrow()
    await expect(call('files:search', ID, [], 'x'.repeat(201))).rejects.toThrow()
    await expect(call('files:remove', '../x')).rejects.toThrow()
    await expect(call('files:thumb', ID, ['..'], 256)).rejects.toThrow()
    await expect(call('files:show', ID, ['a', 'b:c'])).rejects.toThrow()
    await call('files:attach', ID, ['a.png'], 'a'.repeat(64), '')
    expect(calls.at(-1)).toEqual({ name: 'attach', args: [ID, ['a.png'], 'a'.repeat(64), ''] })
    // Only the two good calls reached the explorer's work; every refusal is a
    // line in the log with what was tried (nothing it sent).
    expect(calls.filter((c) => c.name !== 'badRequest')).toEqual([
      { name: 'list', args: [ID, ['Cards']] },
      { name: 'attach', args: [ID, ['a.png'], 'a'.repeat(64), ''] }
    ])
    expect(calls.filter((c) => c.name === 'badRequest').map((c) => c.args)).toEqual([
      ...Array.from({ length: 7 }, () => ['preview']),
      ['attach'],
      ['attach'],
      ['search'],
      ['remove'],
      ['thumbnail'],
      ['show']
    ])
  })

  it('“The AI may read” takes an approved folder’s id and on or off only (Phase 12b)', async () => {
    await call('files:setAi', ID, true)
    await call('files:setAi', ID, false)
    for (const [id, on] of [
      ['C:\\Users\\alex\\Pictures', true],
      [ID, 'true'],
      [ID, 1],
      [ID, undefined]
    ] as const)
      await expect(call('files:setAi', id, on), JSON.stringify([id, on])).rejects.toThrow()
    expect(calls.filter((c) => c.name !== 'badRequest')).toEqual([
      { name: 'setAi', args: [ID, true] },
      { name: 'setAi', args: [ID, false] }
    ])
    expect(calls.filter((c) => c.name === 'badRequest').map((c) => c.args)).toEqual(
      Array.from({ length: 4 }, () => ['switch'])
    )
  })

  it('a file card’s content (Phase 12b): by its card id only, while it’s held', async () => {
    const card = '0b1c2d3e-4f50-4617-8899-aabbccddeeff'
    expect(await call('files:aiPreview', card)).toBeNull()
    previews.put(card, { what: 'text', text: 'hello' })
    expect(await call('files:aiPreview', card)).toEqual({ what: 'text', text: 'hello' })
    for (const bad of ['../x', 3, null, `${card}x`, 'C:\\x'])
      await expect(call('files:aiPreview', bad)).rejects.toThrow()
    previews.drop(card)
    expect(await call('files:aiPreview', card)).toBeNull()
  })

  it('approve only through the folder picker, and never in fixtures mode', async () => {
    expect(await call('files:add')).toBeNull()
    expect(electron.dialogs).toEqual([
      { title: 'Approve a folder (read-only)', properties: ['openDirectory', 'dontAddToRecent'] }
    ])
    electron.pick = { canceled: false, filePaths: ['D:\\Art'] }
    await call('files:add')
    expect(calls).toEqual([{ name: 'add', args: ['D:\\Art'] }])
    register(true)
    electron.dialogs = []
    expect(await call('files:add')).toMatchObject({ ok: false })
    expect(electron.dialogs).toEqual([])
  })

  it('nothing in file access opens a file in another program', () => {
    const dir = join(import.meta.dirname, '..', 'src', 'main', 'files')
    const sources = [...readdirSync(dir).map((f) => join(dir, f)), join(dir, '..', 'ipc-files.ts')]
    for (const f of sources) {
      const text = readFileSync(f, 'utf8')
      expect(text, f).not.toMatch(/openPath|openExternal|shell\./)
    }
  })
})
