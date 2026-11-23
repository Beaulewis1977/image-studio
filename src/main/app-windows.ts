// The main window is the app: when it closes, the app quits, whatever hidden
// helper windows are still open (the thumbnail worker, the SVG drawing
// window). Before this, the SVG window (Phase 7b) kept the app running with
// no window after an SVG had been drawn: no quit steps, the phone still
// served, the single-instance lock held, and starting the app again did
// nothing (real-data check of PR #20). Pure: Electron's objects come in.

/** A hidden helper window's owner (closing it twice is fine). */
export interface Closable {
  close(): void
}

/** The parts of a BrowserWindow used here. */
export interface WindowLike {
  on(event: 'closed', listener: () => void): unknown
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
}

/**
 * When the main window closes: every helper window closes (one that fails
 * doesn't stop the others) and the app quits.
 */
export function tieToMainWindow(
  win: Pick<WindowLike, 'on'>,
  helpers: readonly Closable[],
  quit: () => void,
  warn: (message: string) => void = () => undefined
): void {
  win.on('closed', () => {
    for (const h of helpers) {
      try {
        h.close()
      } catch (err) {
        warn(`Closing a hidden window: ${(err as Error)?.message ?? String(err)}`)
      }
    }
    quit()
  })
}

/**
 * The app was started again: its window comes to the front. Still starting
 * (no window yet): nothing to do, the window shows when it's ready (quitting
 * then would end both starts with no window; review of PR #20). Its window
 * gone: the app is closing (closing the window quits it), so the quit goes on
 * and the new start isn't left waiting on a windowless app.
 */
export function onSecondInstance(
  win: WindowLike | undefined,
  o: { quitting: boolean; quit: () => void }
): 'shown' | 'starting' | 'quit' {
  // Quitting (its window is hidden, not gone, while the quit steps run): never shown again.
  if (o.quitting) {
    o.quit()
    return 'quit'
  }
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return 'shown'
  }
  if (!win) return 'starting'
  o.quit()
  return 'quit'
}

/**
 * The app's before-quit: the first quit request runs the quit steps; any
 * other while they run (the last window closing, a second start) is held off
 * until the steps let the app leave, so they're never cut short.
 */
export class QuitGate {
  private state: 'running' | 'quitting' | 'leaving' = 'running'

  /** True when this request starts the quit (the caller runs the steps). */
  beforeQuit(e: { preventDefault(): void }): boolean {
    if (this.state === 'leaving') return false
    e.preventDefault()
    if (this.state === 'quitting') return false
    this.state = 'quitting'
    return true
  }

  /** The steps are done: the next quit request ends the app. */
  leave(): void {
    this.state = 'leaving'
  }

  get quitting(): boolean {
    return this.state !== 'running'
  }
}
