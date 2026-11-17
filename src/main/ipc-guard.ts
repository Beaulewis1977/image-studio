// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Every IPC handler is registered through `handle`, which only answers the
// app's own page in the top frame of its window. A frame inside a page, or a
// page the window was somehow navigated to, can't call into the main process.

import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { isAppPage } from './core/app-url'
import { log } from './core/logger'
import { toRenderer } from './outgoing'

let page: { indexFile: string; devUrl?: string } | undefined

/** The renderer's index.html (and the dev server URL in development). Set once at startup. */
export function setAppPage(indexFile: string, devUrl: string | undefined): void {
  page = { indexFile, devUrl }
}

function trusted(e: IpcMainInvokeEvent): boolean {
  const frame = e.senderFrame
  return (
    !!page &&
    !!frame &&
    frame.parent === null &&
    !!BrowserWindow.fromWebContents(e.sender) &&
    isAppPage(frame.url, page.indexFile, page.devUrl)
  )
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Listener = (e: IpcMainInvokeEvent, ...args: any[]) => unknown

export function handle(channel: string, listener: Listener): void {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!trusted(e)) {
      log.warn(`Refused IPC ${channel}: not from the app's own page`)
      throw new Error(`Refused ${channel}: not from the app's own page`)
    }
    return toRenderer(await listener(e, ...args))
  })
}
