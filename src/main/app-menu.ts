// The packaged app's application menu. The window has no visible menu bar
// (hidden title bar), but Electron's default menu still answers its keys:
// Ctrl+Shift+I (DevTools) and Ctrl+R (reload, which would drop a reply mid
// stream). The packaged app keeps only the keys people expect from any
// window: editing, zoom and full screen. `npm run dev` keeps Electron's
// default menu (DevTools while developing).

import { Menu, type MenuItemConstructorOptions } from 'electron'

/** Roles the packaged app never has: no reload, no DevTools. */
export const BLOCKED_ROLES = ['reload', 'forceReload', 'toggleDevTools'] as const

export function appMenuTemplate(): MenuItemConstructorOptions[] {
  return [
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    }
  ]
}

/** In the packaged app only; development keeps Electron's default menu. */
export function installAppMenu(packaged: boolean): void {
  if (packaged) Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate()))
}
