// The page's own window.close() (Phase 9b, real-data check of PR #28): it goes
// through the app (closed like the title-bar X), so the window's close event
// runs and a clip being made asks first. Electron would otherwise destroy the
// window at once, and "Keep the app open" left the app running windowless.

import { describe, expect, it, vi } from 'vitest'
import { routeWindowClose } from '../src/shared/window-close'
import { VideoQuitGuard } from '../src/main/quit'

describe('closing the window from the page', () => {
  it('asks the app to close it (never closes it itself)', async () => {
    const own = vi.fn()
    const page = { close: own }
    const closeWindow = vi.fn(async () => undefined)
    routeWindowClose(page, closeWindow)
    page.close()
    expect(closeWindow).toHaveBeenCalledTimes(1)
    expect(own).not.toHaveBeenCalled()
  })

  it('a failed request is swallowed (nothing thrown in the page)', async () => {
    const page = { close: () => undefined }
    routeWindowClose(page, async () => {
      throw new Error('gone')
    })
    expect(() => page.close()).not.toThrow()
    await Promise.resolve()
  })

  it('so the close event runs the quit question: Keep leaves the window, Quit anyway quits', async () => {
    // A stand-in for the window: its close event is cancellable, as the X's is.
    let answer = false
    let quits = 0
    const guard = new VideoQuitGuard(
      () => true,
      async () => answer,
      () => quits++
    )
    let destroyed = false
    const win = {
      close: () => {
        if (!guard.allow()) return // the 'close' handler's preventDefault
        destroyed = true
      }
    }
    const page = { close: () => undefined }
    routeWindowClose(page, async () => win.close())
    page.close()
    await vi.waitFor(() => expect(destroyed).toBe(false))
    await new Promise((r) => setTimeout(r, 0))
    expect(quits).toBe(0)
    // Again, and this time Quit anyway.
    answer = true
    page.close()
    await vi.waitFor(() => expect(quits).toBe(1))
  })
})
