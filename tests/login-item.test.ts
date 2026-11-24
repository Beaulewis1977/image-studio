// "Open when I sign in to Windows" (Phase 8, A14): off by default, the real
// exe (the portable one too), and never from `npm run dev` or fixtures.

import { describe, expect, it } from 'vitest'
import { loginItem, managesLoginItem } from '../src/main/login-item'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { loadSettings } from '../src/shared/settings-schema'

describe('opening at sign-in', () => {
  it('is off by default, and an older settings file loads with it off', () => {
    expect(DEFAULT_SETTINGS.openAtLogin).toBe(false)
    const old = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>
    delete old.openAtLogin
    expect(loadSettings(old).openAtLogin).toBe(false)
  })

  it('names the installed exe, or the portable exe itself (not its unpacked copy)', () => {
    const exe = 'C:/Users/x/AppData/Local/Programs/Image Studio/Image Studio.exe'
    expect(loginItem(true, exe, {})).toEqual({ openAtLogin: true, path: exe })
    expect(
      loginItem(false, 'C:/Temp/2abc/Image Studio.exe', {
        PORTABLE_EXECUTABLE_FILE: 'D:/Apps/ImageStudio-Portable-1.0.0.exe'
      })
    ).toEqual({ openAtLogin: false, path: 'D:/Apps/ImageStudio-Portable-1.0.0.exe' })
  })

  it('only the packaged app on Windows changes the startup list', () => {
    expect(managesLoginItem(true, false, 'win32')).toBe(true)
    expect(managesLoginItem(false, false, 'win32')).toBe(false) // npm run dev
    expect(managesLoginItem(true, true, 'win32')).toBe(false) // fixtures
    expect(managesLoginItem(true, false, 'linux')).toBe(false)
  })
})
