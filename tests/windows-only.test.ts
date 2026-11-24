// CI runs the unit tests in two sets (tests/windows-only.ts): every file that
// needs Windows must be in the Windows set, or it would run only on Linux,
// where a junction is a plain symlink and a win32 branch never runs.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { unitSet, WINDOWS_ONLY } from './windows-only'

const ROOT = join(import.meta.dirname, '..')
const SELF = 'tests/windows-only.test.ts'
const NEEDS_WINDOWS = /['"]junction['"]|process\.platform/

describe('the Windows-only unit tests', () => {
  it('list every file that makes a junction or asks the platform', () => {
    const files = readdirSync(join(ROOT, 'tests'))
      .filter((n) => n.endsWith('.test.ts') && !n.endsWith('.browser.test.ts'))
      .map((n) => `tests/${n}`)
      .filter((f) => f !== SELF)
    const needing = files.filter((f) => NEEDS_WINDOWS.test(readFileSync(join(ROOT, f), 'utf8')))
    expect(needing.length).toBeGreaterThan(0)
    expect(needing.filter((f) => !WINDOWS_ONLY.includes(f))).toEqual([])
  })

  it('are files that exist, listed once', () => {
    for (const f of WINDOWS_ONLY) expect(existsSync(join(ROOT, f)), f).toBe(true)
    expect(new Set(WINDOWS_ONLY).size).toBe(WINDOWS_ONLY.length)
  })

  it('are chosen by STUDIO_UNIT_SET', () => {
    expect(unitSet({})).toBe('all')
    expect(unitSet({ STUDIO_UNIT_SET: '' })).toBe('all')
    expect(unitSet({ STUDIO_UNIT_SET: 'portable' })).toBe('portable')
    expect(unitSet({ STUDIO_UNIT_SET: 'windows' })).toBe('windows')
    expect(() => unitSet({ STUDIO_UNIT_SET: 'linux' })).toThrow(/STUDIO_UNIT_SET/)
  })
})
