// The hidden window that draws SVGs (Phase 7b): SVG → PNG/JPEG at any size,
// and an animated SVG's frames for ffmpeg. Built like the thumbnail window
// (gallery/thumb-worker.ts): offscreen, never shown, sandboxed, no Node,
// context isolation, its own in-memory session in which every request is
// refused, no permissions, no navigation and no new windows. It's given the
// SVG text after sanitizing (svg-safe.ts), and its page has a CSP with no
// scripts. A window is never bigger than the screen's work area, so a large
// picture is captured in tiles and put back together (svg-tiles.ts).
//
// One window, kept between renders and resized for each (a second window in
// the same session failed to load, checked with Electron 45); one render at a
// time. Stop or a failure closes it; the next render makes a new one.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow, ipcMain, nativeImage, screen, session, type IpcMainEvent } from 'electron'
import { log } from '../core/logger'
import { noSpellcheck } from '../core/spellcheck'
import {
  MAX_SVG_FRAME_BYTES,
  stitch,
  svgFrameName,
  tilesFor,
  type CaptionJob,
  type CaptionRenderer,
  type SvgFrameRenderer
} from './svg-tiles'

const STEP_TIMEOUT_MS = 20_000

export class SvgRenderWindow implements SvgFrameRenderer, CaptionRenderer {
  private queue: Promise<unknown> = Promise.resolve()
  private win: BrowserWindow | undefined
  private ready: Promise<void> | undefined
  private sessionReady = false
  /** Closed for good (the main window closed, or the app is quitting): never opened again. */
  private closed = false

  constructor(private readonly preloadDir: string) {}

  private session(): Electron.Session {
    const ses = session.fromPartition('svg-render', { cache: false })
    if (!this.sessionReady) {
      ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: d.url !== 'about:blank' }))
      noSpellcheck(ses)
      ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
      ses.setPermissionCheckHandler(() => false)
      this.sessionReady = true
    }
    return ses
  }

  /** The next message on `channel` from the window (or why not). */
  private next(win: BrowserWindow, channel: string): Promise<Record<string, unknown>> {
    const p = new Promise<Record<string, unknown>>((resolve, reject) => {
      const done = (fn: () => void): void => {
        clearTimeout(timer)
        ipcMain.removeListener(channel, on)
        win.removeListener('closed', closed)
        fn()
      }
      const on = (e: IpcMainEvent, v: unknown): void => {
        if (win.isDestroyed() || e.sender.id !== win.webContents.id) return
        done(() => resolve((v ?? {}) as Record<string, unknown>))
      }
      const closed = (): void => done(() => reject(new Error('The SVG window closed.')))
      const timer = setTimeout(
        () => done(() => reject(new Error('Drawing the SVG took too long.'))),
        STEP_TIMEOUT_MS
      )
      ipcMain.on(channel, on)
      win.once('closed', closed)
    })
    // Never an unhandled rejection: each is awaited where it matters.
    p.catch(() => undefined)
    return p
  }

  private async open(): Promise<BrowserWindow> {
    // A render still finishing as the app closes never brings the window back.
    if (this.closed) throw new Error('The app is closing.')
    if (this.win && !this.win.isDestroyed() && this.ready) {
      await this.ready
      return this.win
    }
    const win = new BrowserWindow({
      show: false,
      width: 64,
      height: 64,
      useContentSize: true,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      skipTaskbar: true,
      webPreferences: {
        offscreen: true,
        preload: join(this.preloadDir, 'svg-render.cjs'),
        session: this.session(),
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
    win.webContents.on('render-process-gone', () => this.drop())
    this.win = win
    const ready = this.next(win, 'svg:ready')
    this.ready = win.loadURL('about:blank').then(() => ready.then(() => undefined))
    try {
      await this.ready
    } catch (err) {
      this.drop()
      throw err
    }
    return win
  }

  private drop(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = undefined
    this.ready = undefined
  }

  /** One render at a time. */
  frames(...a: Parameters<SvgFrameRenderer['frames']>): Promise<string[]> {
    const run = this.queue.then(() => this.render(...a))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async render(
    svg: string,
    width: number,
    height: number,
    timesMs: number[],
    dir: string,
    signal: AbortSignal,
    background?: string
  ): Promise<string[]> {
    if (signal.aborted) throw new Error('Stopped.')
    const win = await this.open()
    // Stop: the window goes (its capture stops), and the next render makes a new one.
    const stop = (): void => this.drop()
    signal.addEventListener('abort', stop)
    let ok = false
    try {
      const area = screen.getPrimaryDisplay().workAreaSize
      const tiles = tilesFor(width, height, Math.min(area.width, 2048), Math.min(area.height, 2048))
      win.setContentSize(tiles[0].width, tiles[0].height)
      const loaded = this.next(win, 'svg:loaded')
      win.webContents.send('svg:load', { id: 1, svg, width, height, background })
      const l = await loaded
      if (typeof l.error === 'string') throw new Error(l.error)
      const paths: string[] = []
      let written = 0
      for (const [i, t] of timesMs.entries()) {
        const parts: { tile: (typeof tiles)[number]; pixels: Uint8Array; stride: number }[] = []
        let single: Electron.NativeImage | null = null
        for (const tile of tiles) {
          if (signal.aborted) throw new Error('Stopped.')
          const seeked = this.next(win, 'svg:seeked')
          win.webContents.send('svg:seek', { id: 1, t, x: tile.x, y: tile.y })
          await seeked
          let img = await win.webContents.capturePage({
            x: 0,
            y: 0,
            width: tile.width,
            height: tile.height
          })
          const got = img.getSize()
          // A display scale other than 100 % captures more pixels: back to the size asked for.
          if (got.width !== tile.width || got.height !== tile.height)
            img = img.resize({ width: tile.width, height: tile.height, quality: 'best' })
          if (tiles.length === 1) single = img
          else parts.push({ tile, pixels: img.toBitmap(), stride: img.getSize().width * 4 })
        }
        const png = single
          ? single.toPNG()
          : nativeImage
              .createFromBitmap(Buffer.from(stitch(width, height, parts)), { width, height })
              .toPNG()
        // Never more than this on disk, whatever the recipe allowed.
        written += png.length
        if (written > MAX_SVG_FRAME_BYTES)
          throw new Error('The frames would take too much disk space: make it smaller or shorter.')
        const p = join(dir, svgFrameName(i + 1))
        await writeFile(p, png, { flag: 'wx' })
        paths.push(p)
      }
      ok = true
      return paths
    } catch (err) {
      throw signal.aborted ? new Error('Stopped.') : err
    } finally {
      signal.removeEventListener('abort', stop)
      // After a failure, a fresh window next time.
      if (!ok) this.drop()
    }
  }

  /**
   * A caption as a transparent PNG, drawn by the window (canvas, Windows'
   * fonts, emoji from Windows' emoji font), wrapped and made smaller to fit
   * the frame (caption-layout.ts). One render at a time, like frames.
   */
  caption(job: CaptionJob, signal: AbortSignal): Promise<Uint8Array> {
    const run = this.queue.then(() => this.drawCaption(job, signal))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async drawCaption(job: CaptionJob, signal: AbortSignal): Promise<Uint8Array> {
    if (signal.aborted) throw new Error('Stopped.')
    const win = await this.open()
    const stop = (): void => this.drop()
    signal.addEventListener('abort', stop)
    let ok = false
    try {
      const drawn = this.next(win, 'svg:captioned')
      win.webContents.send('svg:caption', { id: 1, ...job })
      const r = await drawn
      if (typeof r.error === 'string') throw new Error(r.error)
      const url = typeof r.png === 'string' ? r.png : ''
      const prefix = 'data:image/png;base64,'
      if (!url.startsWith(prefix)) throw new Error('The caption couldn’t be drawn.')
      const png = new Uint8Array(Buffer.from(url.slice(prefix.length), 'base64'))
      // A PNG of at most the frame's size, nothing else.
      const size = nativeImage.createFromBuffer(Buffer.from(png)).getSize()
      if (!size.width || size.width > job.frameWidth || size.height > job.frameHeight)
        throw new Error('The caption couldn’t be drawn at that size.')
      ok = true
      return png
    } catch (err) {
      throw signal.aborted ? new Error('Stopped.') : err
    } finally {
      signal.removeEventListener('abort', stop)
      if (!ok) this.drop()
    }
  }

  jpeg(png: Uint8Array, quality: number): Uint8Array {
    return new Uint8Array(
      nativeImage.createFromBuffer(Buffer.from(png)).toJPEG(Math.max(1, Math.min(100, quality)))
    )
  }

  /**
   * The main window closed, or the app is quitting: the window closes for
   * good (a render under way fails, and nothing is kept).
   */
  close(): void {
    this.closed = true
    if (this.win && !this.win.isDestroyed()) log.info('Closed the SVG window')
    this.drop()
  }
}
