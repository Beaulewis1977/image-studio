// The app quits when its main window closes, whatever hidden helper windows
// are still open (real-data check of PR #20: after an SVG was drawn, the SVG
// window kept a windowless app running, holding the single-instance lock).

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { onSecondInstance, QuitGate, tieToMainWindow } from '../src/main/app-windows'

function fakeWindow(destroyed = false) {
  const listeners: Record<string, (() => void)[]> = {}
  return {
    on: vi.fn((e: string, f: () => void) => {
      ;(listeners[e] ??= []).push(f)
    }),
    emit: (e: string) => listeners[e]?.forEach((f) => f()),
    isDestroyed: vi.fn(() => destroyed),
    isMinimized: vi.fn(() => true),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn()
  }
}

describe('the main window is the app', () => {
  it('closing it closes every hidden window and quits, even when one fails to close', () => {
    const win = fakeWindow()
    const thumbs = { close: vi.fn() }
    const svg = {
      close: vi.fn(() => {
        throw new Error('already gone')
      })
    }
    const later = { close: vi.fn() }
    const quit = vi.fn()
    const warn = vi.fn()
    tieToMainWindow(win, [thumbs, svg, later], quit, warn)
    expect(quit).not.toHaveBeenCalled()
    win.emit('closed')
    expect(thumbs.close).toHaveBeenCalledOnce()
    expect(svg.close).toHaveBeenCalledOnce()
    expect(later.close).toHaveBeenCalledOnce()
    expect(quit).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith('Closing a hidden window: already gone')
  })

  it('a second start shows the window; with it gone (closing), the quit goes on', () => {
    const win = fakeWindow()
    const quit = vi.fn()
    expect(onSecondInstance(win, { quitting: false, quit })).toBe('shown')
    expect(win.restore).toHaveBeenCalled()
    expect(win.show).toHaveBeenCalled()
    expect(win.focus).toHaveBeenCalled()
    expect(quit).not.toHaveBeenCalled()
    expect(onSecondInstance(fakeWindow(true), { quitting: true, quit })).toBe('quit')
    expect(onSecondInstance(fakeWindow(true), { quitting: false, quit })).toBe('quit')
    expect(onSecondInstance(undefined, { quitting: true, quit })).toBe('quit')
    expect(quit).toHaveBeenCalledTimes(3)
    // Quitting: its window is only hidden; it's never brought back.
    const hidden = fakeWindow()
    expect(onSecondInstance(hidden, { quitting: true, quit })).toBe('quit')
    expect(hidden.show).not.toHaveBeenCalled()
  })

  // Review of PR #20: the handler is set before the window is made; a second
  // start then quit the first one, and both ended with no window.
  it('a second start while the app is still starting (no window yet) never quits it', () => {
    const quit = vi.fn()
    expect(onSecondInstance(undefined, { quitting: false, quit })).toBe('starting')
    expect(quit).not.toHaveBeenCalled()
  })

  it('quit requests while the quit steps run are held off until they let the app leave', () => {
    const gate = new QuitGate()
    const e = () => ({ preventDefault: vi.fn() })
    const first = e()
    expect(gate.beforeQuit(first)).toBe(true)
    expect(first.preventDefault).toHaveBeenCalled()
    expect(gate.quitting).toBe(true)
    // The last window closing (window-all-closed → app.quit()) mid-quit.
    const stray = e()
    expect(gate.beforeQuit(stray)).toBe(false)
    expect(stray.preventDefault).toHaveBeenCalled()
    gate.leave()
    const last = e()
    expect(gate.beforeQuit(last)).toBe(false)
    expect(last.preventDefault).not.toHaveBeenCalled()
  })
})

describe('every hidden window is tied to the main window (src/main/index.ts)', () => {
  const root = join(import.meta.dirname, '..', 'src', 'main')
  const files = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n)
      return statSync(p).isDirectory() ? files(p) : /\.ts$/.test(n) ? [p] : []
    })
  const index = readFileSync(join(root, 'index.ts'), 'utf8')

  it('each class that makes a BrowserWindow is closed with the main window', () => {
    const owners = files(root)
      .filter((p) => !p.endsWith('index.ts'))
      .filter((p) => readFileSync(p, 'utf8').includes('new BrowserWindow('))
      .flatMap((p) => [...readFileSync(p, 'utf8').matchAll(/export class (\w+)/g)].map((m) => m[1]))
    expect(owners.sort()).toEqual(['SvgRenderWindow', 'ThumbWorker'])
    const tied = /tieToMainWindow\(\s*win,\s*\[([^\]]*)\]/.exec(index)?.[1] ?? ''
    for (const cls of owners) {
      const v = new RegExp(`const (\\w+) = new ${cls}\\(`).exec(index)?.[1]
      expect(v, `${cls} is made in index.ts`).toBeTruthy()
      expect(
        tied.split(',').map((s) => s.trim()),
        `${cls} (${v})`
      ).toContain(v)
    }
  })

  it('the main window’s close quits the app (not only the last window’s)', () => {
    expect(index).toMatch(/tieToMainWindow\(\s*win,[^)]*\(\) => app\.quit\(\)/)
    expect(index).toMatch(
      /onSecondInstance\(mainWindow, \{ quitting: quitGate\.quitting, quit: \(\) => app\.quit\(\) \}\)/
    )
    expect(index).toMatch(/quitGate\.beforeQuit\(e\)/)
  })
})
