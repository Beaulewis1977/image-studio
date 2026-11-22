// Settings → Video & animation: ffmpeg (Phase 7). For the PC's window only:
// none of these channels are on the phone's allow-list (phone/rpc.ts), so a
// phone can never download, pick or remove ffmpeg.

import { dialog, type BrowserWindow } from 'electron'
import { handle } from './ipc-guard'
import type { FfmpegTool } from './media/ffmpeg-tool'

export interface MediaIpcDeps {
  ffmpeg: FfmpegTool
  window(): BrowserWindow | undefined
  fixtures: boolean
}

export function registerMediaIpc(d: MediaIpcDeps): void {
  handle('ffmpeg:status', () => d.ffmpeg.status())
  handle('ffmpeg:check', () => d.ffmpeg.check())
  // The window shows the host, size, SHA-256 and license and asks first; this
  // is that OK (nothing is downloaded otherwise).
  handle('ffmpeg:install', () => d.ffmpeg.install())
  handle('ffmpeg:cancel', () => d.ffmpeg.cancel())
  handle('ffmpeg:useOwn', async () => {
    if (d.fixtures) return d.ffmpeg.status()
    const opts: Electron.OpenDialogOptions = {
      title: 'Use your own ffmpeg.exe',
      properties: ['openFile'],
      filters: [{ name: 'ffmpeg.exe', extensions: ['exe'] }]
    }
    const w = d.window()
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    return d.ffmpeg.useOwn(r.filePaths[0])
  })
  // The window asks first ("Remove the app's ffmpeg?").
  handle('ffmpeg:remove', () => d.ffmpeg.remove())
}
