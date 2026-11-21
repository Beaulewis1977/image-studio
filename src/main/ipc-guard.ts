// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Every IPC handler is registered through `handle`, which only answers the
// app's own page in the top frame of its window. A frame inside a page, or a
// page the window was somehow navigated to, can't call into the main process.
//
// The phone companion (Phase 6) reaches the same handlers in-process through
// `callAsPhone`, only for the channels on its allow-list (phone/rpc.ts). The
// handler sees the phone's event, so `originOf(e)` is 'phone' and the chat
// service gates the request as the phone's. A window can't pretend to be the
// phone: the phone's event is a private object only this module makes.

import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { RequestOrigin } from '@shared/gate'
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

const listeners = new Map<string, Listener>()

/** The event a phone's call carries (no window, no frame). */
const PHONE_EVENT = Object.freeze({ phone: true }) as unknown as IpcMainInvokeEvent

/** Who's asking: the phone companion, or the PC's window. */
export function originOf(e: IpcMainInvokeEvent | undefined): RequestOrigin {
  return e === PHONE_EVENT ? 'phone' : 'pc'
}

export function handle(channel: string, listener: Listener): void {
  listeners.set(channel, listener)
  ipcMain.handle(channel, async (e, ...args) => {
    if (!trusted(e)) {
      log.warn(`Refused IPC ${channel}: not from the app's own page`)
      throw new Error(`Refused ${channel}: not from the app's own page`)
    }
    return toRenderer(await listener(e, ...args))
  })
}

/**
 * Call a handler for the phone (phone/rpc.ts decides which channels may be
 * called). The answer is returned as is: the phone server scrubs it.
 */
export async function callAsPhone(channel: string, args: unknown[]): Promise<unknown> {
  const l = listeners.get(channel)
  if (!l) throw new Error(`No handler for ${channel}`)
  return l(PHONE_EVENT, ...args)
}
