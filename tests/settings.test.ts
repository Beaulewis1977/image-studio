// Settings: validation of every change, repairing a damaged settings.json,
// and the Settings page's registry (search, "Changed", reset and Undo).

import { describe, expect, it } from 'vitest'
import {
  applySettingsPatch,
  loadSettings,
  mergeSettings,
  SettingsError
} from '../src/shared/settings-schema'
import {
  APP_DEFAULTS,
  getPath,
  isChanged,
  resetPatch,
  resolveTarget,
  searchSettings,
  SECTIONS,
  SET_ELSEWHERE,
  SETTINGS,
  settingDef,
  undoPatch
} from '../src/shared/settings-registry'
import { settingsAttention } from '../src/shared/settings-attention'
import { buildCatalog } from '../src/main/providers/openai/catalog'
import { catalogInfo, knownInfo } from '../src/main/providers/openai/model-info'
import type { Catalog } from '../src/shared/providers/types'

const known = (): Catalog => ({
  providers: [{ id: 'openai', label: 'OpenAI', kind: 'builtin', hasKey: false }],
  models: knownInfo(
    () => undefined,
    () => false
  )
})
import { DEFAULT_PROVIDER_SPENDING, DEFAULT_SETTINGS, type AppSettings } from '../src/shared/types'

const base = (): AppSettings => structuredClone(DEFAULT_SETTINGS)

describe('settings validation', () => {
  it('merges a group change over the current group', () => {
    const s = applySettingsPatch(base(), { generation: { quality: 'high' } })
    expect(s.generation.quality).toBe('high')
    expect(s.generation.imageModel).toEqual(DEFAULT_SETTINGS.generation.imageModel)
  })
  it('refuses invalid values (nothing saved)', () => {
    expect(() => applySettingsPatch(base(), { generation: { count: 11 } })).toThrow(SettingsError)
    expect(() => applySettingsPatch(base(), { theme: 'neon' })).toThrow(/theme/)
    expect(() => applySettingsPatch(base(), { chat: { model: 'a b' } })).toThrow()
    expect(() => applySettingsPatch(base(), { generation: { size: '1024 x 1024' } })).toThrow()
  })
  it('keeps file name patterns inside the library and unique', () => {
    expect(() => applySettingsPatch(base(), { library: { namePattern: '../{n}' } })).toThrow(
      /inside/
    )
    expect(() => applySettingsPatch(base(), { library: { namePattern: 'C:/x/{n}' } })).toThrow(
      /inside/
    )
    expect(() => applySettingsPatch(base(), { library: { namePattern: '{title}' } })).toThrow(
      /\{n\}/
    )
    expect(
      applySettingsPatch(base(), { library: { namePattern: '{date}/{title} {time}' } }).library
        .namePattern
    ).toBe('{date}/{title} {time}')
  })
  it('ignores prototype keys', () => {
    const merged = mergeSettings(
      base(),
      JSON.parse('{"__proto__":{"polluted":true},"theme":"dark"}')
    )
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(merged.theme).toBe('dark')
  })
  it('repairs a damaged settings.json field by field', () => {
    const s = loadSettings({
      theme: 'dark',
      generation: { quality: 'ultra', count: 3 },
      chat: 7,
      extra: 1
    })
    expect(s.theme).toBe('dark')
    expect(s.generation.quality).toBe(DEFAULT_SETTINGS.generation.quality)
    expect(s.generation.count).toBe(3)
    expect(s.chat).toEqual(DEFAULT_SETTINGS.chat)
    expect((s as unknown as Record<string, unknown>).extra).toBeUndefined()
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS)
  })
})

describe('settings registry', () => {
  it('has unique ids, valid sections and sub-headings', () => {
    const ids = SETTINGS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    const sections = new Set(SECTIONS.map((s) => s.id))
    for (const d of SETTINGS) {
      expect(sections.has(d.section), d.id).toBe(true)
      if (d.sub)
        expect(
          SECTIONS.find((s) => s.id === d.section)?.subsections?.some((u) => u.id === d.sub),
          d.id
        ).toBe(true)
    }
  })
  it('every key path exists, and every setting is on the page or listed elsewhere', () => {
    const claimed = new Set<string>()
    for (const d of SETTINGS)
      for (const k of d.keys ?? []) {
        expect(getPath(APP_DEFAULTS, k), k).not.toBeUndefined()
        claimed.add(k)
      }
    const leaves = (o: Record<string, unknown>, prefix = ''): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? leaves(v as Record<string, unknown>, `${prefix}${k}.`)
          : [`${prefix}${k}`]
      )
    for (const leaf of leaves(DEFAULT_SETTINGS as unknown as Record<string, unknown>)) {
      const top = leaf.split('.')[0]
      // A setting may claim a whole group (a model ref, a model's own options, the daily cap).
      const covered = [...claimed].some((k) => leaf === k || leaf.startsWith(`${k}.`))
      expect(covered || top in SET_ELSEWHERE, leaf).toBe(true)
    }
  })
  it('keys and other never-reset settings stay out of resets', () => {
    expect(settingDef('account.api-key')?.never).toBeTruthy()
    expect(
      resetPatch([settingDef('account.api-key')!], base() as unknown as Record<string, unknown>)
    ).toEqual({})
  })
  it('search finds settings by label, description, keywords and synonyms', () => {
    expect(searchSettings('transparent').map((d) => d.id)).toContain('generation.background')
    expect(searchSettings('sunburst').map((d) => d.id)).toContain('generation.image-model')
    expect(searchSettings('secret').map((d) => d.id)).toContain('account.api-key')
    expect(searchSettings('sora').map((d) => d.id)).toContain('video.status')
    expect(searchSettings('zzz')).toHaveLength(0)
  })
  it('resolves links to sections, sub-headings and settings', () => {
    expect(resolveTarget('generation-output')).toEqual({
      kind: 'sub',
      id: 'generation-output',
      section: 'generation'
    })
    expect(resolveTarget('chat.effort')?.section).toBe('chat')
    expect(resolveTarget('nope')).toBeNull()
  })
  it('reset and Undo patches', () => {
    const changed = applySettingsPatch(base(), { generation: { quality: 'max', count: 4 } })
    const def = settingDef('generation.quality')!
    expect(isChanged(def, changed)).toBe(true)
    const reset = resetPatch([def], changed as unknown as Record<string, unknown>)
    const afterReset = applySettingsPatch(changed, reset)
    expect(afterReset.generation.quality).toBe('auto')
    expect(afterReset.generation.count).toBe(4) // only the reset setting changed
    const undo = undoPatch(
      [def],
      changed as unknown as Record<string, unknown>,
      afterReset as unknown as Record<string, unknown>,
      afterReset as unknown as Record<string, unknown>
    )
    expect(applySettingsPatch(afterReset, undo).generation.quality).toBe('max')
  })
  it('Undo keeps a change made after the reset, and writes nothing the reset didn’t change', () => {
    const r = (v: AppSettings) => v as unknown as Record<string, unknown>
    const changed = applySettingsPatch(base(), {
      generation: { quality: 'high' },
      chat: { systemInstructions: 'Be brief.' }
    })
    const defs = [settingDef('generation.quality')!, settingDef('generation.count')!]
    const afterReset = applySettingsPatch(changed, resetPatch(defs, r(changed)))
    expect(afterReset.generation.quality).toBe('auto')
    // You set Quality again after the reset: Undo leaves it (and Count, which the reset didn't change).
    const edited = applySettingsPatch(afterReset, { generation: { quality: 'low' } })
    expect(undoPatch(defs, r(changed), r(afterReset), r(edited))).toEqual({})
    // Nothing changed since: Undo puts Quality back, and only Quality.
    expect(undoPatch(defs, r(changed), r(afterReset), r(afterReset))).toEqual({
      generation: { ...afterReset.generation, quality: 'high' }
    })
  })
  it('a top-level setting resets too (no parent to skip on)', () => {
    const def = settingDef('general.theme')!
    const other = DEFAULT_SETTINGS.theme === 'dark' ? 'light' : 'dark'
    const changed = applySettingsPatch(base(), { theme: other })
    const reset = resetPatch([def], changed as unknown as Record<string, unknown>)
    expect(reset).toEqual({ theme: DEFAULT_SETTINGS.theme })
  })
  it('a custom endpoint’s budget: Changed, reset with Monthly budgets, and Undo (one per saved endpoint)', () => {
    const budgets = settingDef('billing.budgets')!
    const scope = { endpoints: ['custom-1', 'custom-2'] }
    // A saved spending entry at the provider defaults is not a change.
    const atDefault = applySettingsPatch(base(), {
      spending: {
        ...base().spending,
        providers: {
          ...base().spending.providers,
          'custom-1': structuredClone(DEFAULT_PROVIDER_SPENDING)
        }
      }
    })
    expect(isChanged(budgets, atDefault, scope)).toBe(false)
    // A $10 hard stop on custom-1, and nothing else changed.
    const stop = { enabled: true, usd: 10, hardStop: true }
    const changed = applySettingsPatch(base(), {
      spending: {
        ...base().spending,
        providers: {
          ...base().spending.providers,
          'custom-1': { ...structuredClone(DEFAULT_PROVIDER_SPENDING), budget: stop }
        }
      }
    })
    expect(isChanged(budgets, changed, scope)).toBe(true)
    // Only the saved endpoints count: a removed one's leftover budget doesn't.
    expect(isChanged(budgets, changed, { endpoints: ['custom-2'] })).toBe(false)
    const reset = resetPatch([budgets], changed as unknown as Record<string, unknown>, scope)
    const afterReset = applySettingsPatch(changed, reset)
    expect(afterReset.spending.providers['custom-1']!.budget).toEqual(
      DEFAULT_PROVIDER_SPENDING.budget
    )
    expect(isChanged(budgets, afterReset, scope)).toBe(false)
    const undo = undoPatch(
      [budgets],
      changed as unknown as Record<string, unknown>,
      afterReset as unknown as Record<string, unknown>,
      afterReset as unknown as Record<string, unknown>,
      scope,
      scope
    )
    expect(applySettingsPatch(afterReset, undo).spending.providers['custom-1']!.budget).toEqual(
      stop
    )
    // The endpoint was removed after the reset: Undo writes nothing for it.
    expect(
      undoPatch(
        [budgets],
        changed as unknown as Record<string, unknown>,
        afterReset as unknown as Record<string, unknown>,
        afterReset as unknown as Record<string, unknown>,
        scope,
        { endpoints: ['custom-2'] }
      )
    ).toEqual({})
  })

  it('File access says what the AI may do since 1.12.0: only folders with “The AI may read” on, each access asked on the PC', () => {
    const files = SECTIONS.find((s) => s.id === 'files')!
    expect(files.description).not.toMatch(/can’t use them yet/)
    expect(files.description).toMatch(/The AI may read only the folders with “The AI may read” on/)
    expect(files.description).toMatch(/asks you on the PC first/)
  })
})

describe('status dots', () => {
  const now = new Date('2026-11-17T12:00:00Z')
  const keys = { encryptionAvailable: true, api: null, admin: null, unreadable: [], providers: {} }
  it('flags a chosen model that has shut down, even without a models list', () => {
    const s = applySettingsPatch(base(), {
      generation: { imageModel: { provider: 'openai', model: 'gpt-image-1.5' } }
    })
    const a = settingsAttention({
      settings: s,
      keys,
      connection: null,
      catalog: known(),
      libraryOk: null,
      now: new Date('2026-12-02T08:00:00Z')
    })
    expect(a.generation?.[0].message).toMatch(/Shut down on Dec 1, 2026/)
    expect(a.chat).toBeUndefined()
  })
  it('asks for a key, and flags an unavailable or retiring model', () => {
    expect(
      settingsAttention({
        settings: base(),
        keys,
        connection: null,
        catalog: null,
        libraryOk: null,
        now
      }).account?.[0].target
    ).toBe('account.api-key')
    const catalog: Catalog = {
      providers: [{ id: 'openai', label: 'OpenAI', kind: 'builtin', hasKey: true, fetchedAt: 1 }],
      models: catalogInfo(
        buildCatalog(
          [{ id: 'gpt-image-1.5', created: 0, owned_by: 's', shutdown_date: '2026-12-01' }],
          now
        ),
        () => undefined
      )
    }
    const s = applySettingsPatch(base(), {
      generation: { imageModel: { provider: 'openai', model: 'gpt-image-1.5' } }
    })
    const a = settingsAttention({
      settings: s,
      keys: { ...keys, api: { kind: 'api', masked: 'sk-…', addedAt: 0 } },
      connection: null,
      catalog,
      libraryOk: false,
      now
    })
    expect(a.generation?.[0].message).toMatch(/retires in 14 days/)
    expect(a.chat?.[0].message).toMatch(/isn’t available/)
    expect(a.library).toHaveLength(1)
  })
  it('flags an approved folder that’s paused, not one whose drive is away (Phase 12a)', () => {
    const folder = (name: string, state: 'ok' | 'offline' | 'paused') => ({
      id: name,
      name,
      path: `D:\\${name}`,
      addedAt: 1,
      state,
      ai: false
    })
    const a = settingsAttention({
      settings: base(),
      keys,
      connection: null,
      catalog: null,
      libraryOk: null,
      folders: [folder('Art', 'ok'), folder('Usb', 'offline'), folder('Notes', 'paused')],
      now
    })
    expect(a.files).toEqual([
      {
        message: 'Notes isn’t where it was when you approved it: remove it and add it again.',
        target: 'files.folders'
      }
    ])
  })
})
