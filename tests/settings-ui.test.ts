// Unit test: the Settings page's own state (renderer/lib/settings-ui.ts).
// Sections arrive one at a time (revealed), so what the menu, the section
// headers and the reset dialog say must come from the settings registry and
// the saved settings, never from which sections are on the page yet.

import { beforeEach, describe, expect, it } from 'vitest'
import { canReset, SECTIONS, SETTINGS } from '../src/shared/settings-registry'
import { DEFAULT_SETTINGS, type AppSettings } from '../src/shared/types'
import {
  changedIn,
  FIRST_SECTIONS,
  resettable,
  settingsUi,
  useSettingsUi,
  visibleSettingIds
} from '../src/renderer/src/lib/settings-ui'

const revealed = (): number => useSettingsUi.getState().revealed

beforeEach(() => settingsUi.reset())

describe('sections arrive one at a time', () => {
  it('starts with the first two, adds one per step, and stops at the last', () => {
    expect(FIRST_SECTIONS).toBe(2)
    expect(revealed()).toBe(2)
    let steps = 0
    while (settingsUi.revealNext()) steps++
    expect(revealed()).toBe(SECTIONS.length)
    expect(steps).toBe(SECTIONS.length - FIRST_SECTIONS - 1)
    expect(settingsUi.revealNext()).toBe(false)
    expect(revealed()).toBe(SECTIONS.length)
  })

  it('a search puts every section on at once; clearing it keeps them', () => {
    settingsUi.setQuery('budget')
    expect(revealed()).toBe(SECTIONS.length)
    settingsUi.setQuery('')
    expect(revealed()).toBe(SECTIONS.length)
  })

  it('leaving Settings starts the next visit light again (unless a search is still there)', () => {
    settingsUi.revealNext()
    settingsUi.revealNext()
    settingsUi.hideSections()
    expect(revealed()).toBe(FIRST_SECTIONS)
    useSettingsUi.setState({ query: 'cap' })
    settingsUi.hideSections()
    expect(revealed()).toBe(SECTIONS.length)
  })
})

describe('what the menu and headers say does not depend on the sections on the page', () => {
  const changed = (patch: Partial<AppSettings['spending']>): AppSettings => ({
    ...DEFAULT_SETTINGS,
    spending: { ...DEFAULT_SETTINGS.spending, ...patch }
  })

  it('a changed setting in a section not on the page is counted, and can be reset', () => {
    expect(revealed()).toBe(2)
    const settings = changed({ dailyCap: { enabled: true, usd: 0.25 } })
    const defs = changedIn(settings, 'billing')
    expect(defs.map((d) => d.id)).toEqual(['billing.daily-cap'])
    expect(resettable(defs).reset.map((d) => d.id)).toEqual(['billing.daily-cap'])
    expect(resettable(defs).kept).toEqual([])
    // Nothing is counted in the sections that are unchanged.
    expect(changedIn(settings, 'general')).toEqual([])
    expect(changedIn(DEFAULT_SETTINGS, 'billing')).toEqual([])
    // Still two sections: nothing above needed more.
    expect(revealed()).toBe(2)
  })

  it('the settings that have no reset are listed as kept, not reset', () => {
    const defs = SETTINGS.filter((d) => !canReset(d))
    expect(defs.length).toBeGreaterThan(0)
    const split = resettable(defs)
    expect(split.reset).toEqual([])
    expect(split.kept.length).toBe(defs.length)
  })

  it('search matches come from the registry: every section is counted with two on the page', () => {
    expect(visibleSettingIds('')).toEqual(SETTINGS.map((d) => d.id))
    expect(visibleSettingIds('daily cap')).toContain('billing.daily-cap')
    expect(visibleSettingIds('zzzz-no-such-setting')).toEqual([])
    expect(revealed()).toBe(2)
  })
})
