// The page's own window.close() (Phase 9b): Electron destroys a window whose
// page calls it at once, without the window's close event, so a clip being
// made couldn't ask first (and "Keep the app open" left the app windowless).
// It goes through the app instead, closed the way the title-bar X closes it.

export function routeWindowClose(
  target: { close: () => void },
  closeWindow: () => Promise<void>
): void {
  target.close = () => {
    void closeWindow().catch(() => undefined)
  }
}
