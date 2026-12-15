// A settings change is written before it's reported saved (1.9.2, item 9):
// before, update() said "saved" and wrote the file 150 ms later, so a write
// that failed (the disk full, say) was only logged, and the old settings
// (limits and budgets included) came back at the next start.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsError } from '../src/shared/settings-schema'
import { DEFAULT_SETTINGS, type AppSettings } from '../src/shared/types'
import { SettingsService } from '../src/main/services/settings'
import { makeTemp, removeTemp } from './helpers'

let dir: string
beforeEach(async () => {
  dir = await makeTemp('settings-write')
})
afterEach(async () => {
  await removeTemp(dir)
})

/** The settings service's own file store (its write can be made to fail). */
const storeOf = (s: SettingsService) =>
  (s as unknown as { store: { flush(): Promise<void> } }).store
const onDisk = async (path: string): Promise<AppSettings> =>
  JSON.parse(await readFile(path, 'utf8')) as AppSettings

describe('a settings change is on disk before it’s reported saved (1.9.2)', () => {
  it('resolves once the file has it', async () => {
    const path = join(dir, 'settings.json')
    const s = new SettingsService(path, [dir])
    await s.load()
    const saved = await s.update({
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 2 } }
    })
    expect(saved.spending.dailyCap).toEqual({ enabled: true, usd: 2 })
    expect((await onDisk(path)).spending.dailyCap).toEqual({ enabled: true, usd: 2 })
  })

  it('a write that fails: refused, nothing changes (in the app or on disk), and listeners are told', async () => {
    const path = join(dir, 'settings.json')
    const s = new SettingsService(path, [dir])
    await s.load()
    await s.update({
      spending: {
        ...DEFAULT_SETTINGS.spending,
        overall: { enabled: true, usd: 100, hardStop: true }
      }
    })
    const seen: number[] = []
    s.onChange((v) => void seen.push(v.spending.overall.usd))
    vi.spyOn(storeOf(s), 'flush').mockRejectedValueOnce(
      new Error('ENOSPC: no space left on device')
    )
    // Lowering the budget to $20 can't be written.
    await expect(
      s.update({
        spending: { ...s.value.spending, overall: { enabled: true, usd: 20, hardStop: true } }
      })
    ).rejects.toBeInstanceOf(SettingsError)
    expect(s.value.spending.overall.usd).toBe(100)
    // Told of the change, then of it being undone.
    expect(seen).toEqual([20, 100])
    expect((await onDisk(path)).spending.overall.usd).toBe(100)
    // The next start has what the app showed.
    expect((await new SettingsService(path, [dir]).load()).spending.overall.usd).toBe(100)
  })

  it('changes go one at a time: one after a failed one never carries it to disk', async () => {
    const path = join(dir, 'settings.json')
    const s = new SettingsService(path, [dir])
    await s.load()
    vi.spyOn(storeOf(s), 'flush').mockRejectedValueOnce(new Error('EBUSY: locked'))
    const first = s.update({ theme: 'dark' })
    const second = s.update({ onboarded: true })
    await expect(first).rejects.toBeInstanceOf(SettingsError)
    await second
    expect(s.value.theme).toBe(DEFAULT_SETTINGS.theme)
    expect(s.value.onboarded).toBe(true)
    const disk = await onDisk(path)
    expect(disk.theme).toBe(DEFAULT_SETTINGS.theme)
    expect(disk.onboarded).toBe(true)
  })
})
