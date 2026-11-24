// The hidden window that makes thumbnails (Phase 4). Chromium decodes PNG,
// JPEG, WebP and GIF (and, in Phase 9, can take video poster frames), in a
// renderer process of its own, so the main process never blocks on pixels.
//
// Locked down: sandboxed, no Node, context isolation, never shown, its own
// in-memory session in which every request is refused (it gets the bytes over
// IPC, so it needs no network and no file access), no permissions, and it
// never navigates or opens windows. Only its own messages are accepted.

import { join } from 'node:path'
import { BrowserWindow, ipcMain, session, type IpcMainEvent } from 'electron'
import { log } from '../core/logger'
import { noSpellcheck } from '../core/spellcheck'
import type { ThumbRenderer } from './thumbs'

const JOB_TIMEOUT_MS = 20_000

export class ThumbWorker {
  private win: BrowserWindow | undefined
  private ready: Promise<void> | undefined
  private nextId = 1
  private pending = new Map<
    number,
    { resolve: (b: Uint8Array) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >()

  constructor(private readonly preloadDir: string) {
    ipcMain.on('thumb:done', (e, v: unknown) => this.done(e, v))
  }

  private mine(e: IpcMainEvent): boolean {
    return !!this.win && !this.win.isDestroyed() && e.sender.id === this.win.webContents.id
  }

  private start(): Promise<void> {
    if (this.ready && this.win && !this.win.isDestroyed()) return this.ready
    const ses = session.fromPartition('thumb-worker', { cache: false })
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: d.url !== 'about:blank' }))
    noSpellcheck(ses)
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
    ses.setPermissionCheckHandler(() => false)
    const win = new BrowserWindow({
      show: false,
      width: 64,
      height: 64,
      skipTaskbar: true,
      webPreferences: {
        preload: join(this.preloadDir, 'thumbs.cjs'),
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
        webgl: false
      }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.on('render-process-gone', (_e, d) => {
      log.warn(`The thumbnail worker stopped (${d.reason}); it restarts on the next thumbnail`)
      this.fail(new Error('The thumbnail worker stopped'))
      this.win = undefined
      this.ready = undefined
    })
    this.win = win
    this.ready = new Promise<void>((resolve) => {
      const onReady = (e: IpcMainEvent): void => {
        if (!this.mine(e)) return
        ipcMain.removeListener('thumb:ready', onReady)
        resolve()
      }
      ipcMain.on('thumb:ready', onReady)
    })
    void win.loadURL('about:blank')
    return this.ready
  }

  private done(e: IpcMainEvent, v: unknown): void {
    if (!this.mine(e) || !v || typeof v !== 'object') return
    const { id, bytes, error } = v as { id?: unknown; bytes?: unknown; error?: unknown }
    const p = typeof id === 'number' ? this.pending.get(id) : undefined
    if (!p) return
    this.pending.delete(id as number)
    clearTimeout(p.timer)
    if (bytes instanceof Uint8Array && bytes.byteLength && bytes.byteLength < 8 * 1024 * 1024)
      p.resolve(bytes)
    else p.reject(new Error(typeof error === 'string' ? error.slice(0, 300) : 'No thumbnail'))
  }

  private fail(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }

  render: ThumbRenderer = async (bytes, mime, size) => {
    await this.start()
    const win = this.win
    if (!win || win.isDestroyed()) throw new Error('The thumbnail worker isn’t running')
    const id = this.nextId++
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('The thumbnail took too long'))
      }, JOB_TIMEOUT_MS)
      this.pending.set(id, { resolve, reject, timer })
      win.webContents.send('thumb:job', { id, bytes, mime, size })
    })
  }

  close(): void {
    this.fail(new Error('Closing'))
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = undefined
  }
}
