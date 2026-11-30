// Settings → Video & animation: ffmpeg (Phase 7). For the PC's window only:
// none of these channels are on the phone's allow-list (phone/rpc.ts), so a
// phone can never download, pick or remove ffmpeg.

import { isAbsolute } from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import { RecipeError } from '@shared/recipe'
import { handle } from './ipc-guard'
import { isInside } from './core/safe-paths'
import { AUDIO_EXTS } from './media/audio-file'
import type { FfmpegTool } from './media/ffmpeg-tool'
import type { ConvertService } from './media/convert'
import type { TrashService } from './services/trash'

export interface MediaIpcDeps {
  ffmpeg: FfmpegTool
  convert: ConvertService
  /** Deleting a conversion preset moves it to the Trash. */
  trash: TrashService
  window(): BrowserWindow | undefined
  fixtures: boolean
  /** The app's own data (never added as an audio file). */
  dataDir: string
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
  // Conversions: a recipe (checked in the main process), never a command line.
  handle('convert:start', (_e, recipe: unknown) => d.convert.start(recipe))
  handle('convert:cancel', (_e, id: unknown) => {
    if (typeof id === 'string' && id.length <= 80) d.convert.cancel(id)
  })
  handle('convert:list', () => d.convert.list())
  // The panel's images, with an older video's size and length read first.
  handle('convert:prepare', (_e, ids: unknown) => {
    if (
      !Array.isArray(ids) ||
      ids.length > 60 ||
      !ids.every((x) => typeof x === 'string' && /^[\w-]{1,80}$/.test(x))
    )
      throw new Error('Not a list of images.')
    return d.convert.prepareAssets(ids as string[])
  })
  // A quick, small version before the full render (never saved).
  handle('convert:preview', (_e, recipe: unknown, id: unknown) => {
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) throw new Error('Not a preview id.')
    return d.convert.preview(recipe, id)
  })
  handle('convertPresets:list', () => d.convert.presets())
  handle('convertPresets:save', (_e, v: unknown) =>
    d.convert.savePreset((v ?? {}) as Record<string, unknown>)
  )
  handle('convertPresets:trash', (_e, id: unknown) => {
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) throw new Error('Not a preset id.')
    return d.trash.trash('recipePreset', id)
  })
  // "Add audio file…" (Phase 9b): only a file the native dialog returned (never
  // a path from the window), copied into the app's uploads after its checks.
  handle('convert:addAudio', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Add an audio file',
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: [...AUDIO_EXTS] }]
    }
    const w = d.window()
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
    const p = r.canceled ? undefined : r.filePaths[0]
    if (!p) return null
    if (!isAbsolute(p) || isInside(p, d.dataDir)) throw new RecipeError('That file can’t be added.')
    return d.convert.addAudio(p)
  })
  handle('convert:cancelPreview', (_e, id: unknown) => {
    if (typeof id === 'string' && id.length <= 80) d.convert.cancelPreview(id)
  })
}
