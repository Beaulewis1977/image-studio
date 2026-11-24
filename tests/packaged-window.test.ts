// The packaged app shows only its own files and has no reload or DevTools
// keys (Phase 8 hardening, S1/S2): an environment variable can't point the
// installed app's window at another page.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const setApplicationMenu = vi.fn()
vi.mock('electron', () => ({
  Menu: {
    setApplicationMenu: (m: unknown) => setApplicationMenu(m),
    buildFromTemplate: (t: unknown) => ({ template: t })
  }
}))

const { devServerUrl } = await import('../src/main/core/app-url')
const { appMenuTemplate, BLOCKED_ROLES, installAppMenu } = await import('../src/main/app-menu')

describe('the dev server address', () => {
  const env = { ELECTRON_RENDERER_URL: 'http://localhost:5173/' }

  it('is used only outside the packaged app', () => {
    expect(devServerUrl(false, env)).toBe('http://localhost:5173/')
    expect(devServerUrl(true, env)).toBeUndefined()
    expect(devServerUrl(true, { ELECTRON_RENDERER_URL: 'https://example.com/' })).toBeUndefined()
    expect(devServerUrl(false, {})).toBeUndefined()
    expect(devServerUrl(false, { ELECTRON_RENDERER_URL: '' })).toBeUndefined()
  })

  it('is read in one place: the main process never reads the variable itself', () => {
    const main = readFileSync(join(import.meta.dirname, '../src/main/index.ts'), 'utf8')
    expect(main).not.toMatch(/process\.env\.ELECTRON_RENDERER_URL/)
    expect(main).toMatch(/devServerUrl\(app\.isPackaged, process\.env\)/)
    expect(main).toMatch(/devTools: !app\.isPackaged/)
  })
})

describe('the packaged app menu', () => {
  const roles = (items: Electron.MenuItemConstructorOptions[]): string[] =>
    items.flatMap((i) => [
      ...(i.role ? [i.role] : []),
      ...(Array.isArray(i.submenu) ? roles(i.submenu) : [])
    ])

  it('keeps editing, zoom and full screen, and has no reload or DevTools', () => {
    const all = roles(appMenuTemplate())
    for (const r of [
      'undo',
      'redo',
      'cut',
      'copy',
      'paste',
      'selectAll',
      'zoomIn',
      'zoomOut',
      'resetZoom',
      'togglefullscreen'
    ])
      expect(all).toContain(r)
    for (const r of BLOCKED_ROLES) expect(all).not.toContain(r)
  })

  it('is installed only in the packaged app (development keeps the default menu)', () => {
    installAppMenu(false)
    expect(setApplicationMenu).not.toHaveBeenCalled()
    installAppMenu(true)
    expect(setApplicationMenu).toHaveBeenCalledOnce()
  })
})
