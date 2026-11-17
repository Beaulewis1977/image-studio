// Image Studio's main process: the window, its security, the app's data and
// the OpenAI client. Window setup adapted from Claude Session Dashboard (MIT,
// Copyright (c) 2026 Beau Lewis).

import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, safeStorage, session, shell } from 'electron'
import type { AppInfo, ThemePref } from '@shared/types'
import { startFakeOpenAI, type FakeOpenAI } from '@tools/fake-openai/server'
import { log, setLogDir } from './core/logger'
import { isDevServerUrl } from './core/app-url'
import {
  checkApiBase,
  installFetchGuard,
  OPENAI_BASE,
  rendererRequestAllowed
} from './core/net-guard'
import { setOutgoingFilter, toRenderer } from './outgoing'
import { setAppPage } from './ipc-guard'
import { registerIpc } from './ipc'
import { OpenAIClient } from './openai/client'
import { createFetcher } from './openai/http'
import { Database } from './services/db'
import { defaultLibraryDir, ensureLibrary } from './services/library'
import { ModelsService } from './services/models'
import { SecretsService, type KeyBox } from './services/secrets'
import { SettingsService } from './services/settings'
import { TrashService } from './services/trash'
import { FIXTURES_KEY, fixturesKeyBox, fixturesLayout, prepareFixtures } from './fixtures'
import { createFixturesDisplay, fixturesDisplayRules } from './fixtures/display'

// Windows looks for a program in the current folder before PATH; this
// documented opt-out turns that off for this process and any it starts.
if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'

const FIXTURES = process.argv.includes('--fixtures') || process.env.STUDIO_FIXTURES === '1'
const appRoot = app.getAppPath()
// In the packaged app (read-only app.asar), fixtures get a folder of their own
// next to the real data folder, never inside it.
const layout = FIXTURES
  ? fixturesLayout(appRoot, process.env, join(app.getPath('appData'), 'ImageStudio-Fixtures'))
  : undefined

// All of the app's own data (including Chromium's cache) lives in
// %APPDATA%\ImageStudio, or .fixtures-data/appdata in fixtures mode.
const dataDir = layout ? layout.dataDir : join(app.getPath('appData'), 'ImageStudio')
const logsDir = join(dataDir, 'logs')
app.setPath('userData', dataDir)
app.setPath('sessionData', join(dataDir, 'chromium'))

const APP_ID = 'com.beaulewis.image-studio'
const CHROME = {
  light: { bg: '#f6f6f7', symbol: '#3f3f46' },
  dark: { bg: '#111113', symbol: '#d4d4d8' }
}
const RENDERER_INDEX = join(__dirname, '../renderer/index.html')

let mainWindow: BrowserWindow | undefined
/** The API base for this run, set once at startup (the guarded fetch reads it). */
let apiBase: string | null = null

function resolvedTheme(): 'light' | 'dark' {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
}

function applyTheme(theme: ThemePref, resolved?: 'light' | 'dark'): void {
  nativeTheme.themeSource = theme
  const r = resolved ?? resolvedTheme()
  const w = mainWindow
  if (!w || w.isDestroyed()) return
  w.setBackgroundColor(CHROME[r].bg)
  if (process.platform !== 'darwin') {
    try {
      w.setTitleBarOverlay({ color: CHROME[r].bg, symbolColor: CHROME[r].symbol, height: 44 })
    } catch {
      // Not supported on this platform/window.
    }
  }
}

/**
 * The window's own requests: only the app's files and the dev server. The
 * page gets no web permissions (camera, notifications…) and no spellcheck
 * (its dictionaries would be downloaded).
 */
function lockSession(): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  const ses = session.defaultSession
  ses.webRequest.onBeforeRequest((details, cb) => {
    const ok = rendererRequestAllowed(details.url, devUrl)
    if (!ok) log.warn(`Blocked a window request to ${details.url.slice(0, 80)}`)
    cb({ cancel: !ok })
  })
  ses.setSpellCheckerEnabled(false)
  ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
  ses.setPermissionCheckHandler(() => false)
}

/** The window never navigates away or opens other windows (OpenAI links go to the browser). */
function lockNavigation(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\/([a-z0-9-]+\.)*openai\.com\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!isDevServerUrl(url, process.env.ELECTRON_RENDERER_URL)) e.preventDefault()
  })
}

async function main(): Promise<void> {
  if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? APP_ID : `${APP_ID}.dev`)
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', () => {
    const w = mainWindow
    if (!w || w.isDestroyed()) return
    if (w.isMinimized()) w.restore()
    w.show()
    w.focus()
  })

  setLogDir(logsDir)
  // Every fetch in this process is checked against the API base (rule 3).
  installFetchGuard(() => apiBase)
  await app.whenReady()
  lockSession()
  log.info(`Image Studio ${app.getVersion()} starting${FIXTURES ? ' (fixtures mode)' : ''}`)

  let fake: FakeOpenAI | undefined
  if (layout) {
    await prepareFixtures(layout, { empty: process.env.STUDIO_FIXTURES_EMPTY === '1' })
    fake = await startFakeOpenAI()
    apiBase = checkApiBase(fake.base, true)
    setOutgoingFilter(
      createFixturesDisplay(fixturesDisplayRules(layout.root, appRoot, app.getPath('home')))
    )
  } else {
    apiBase = checkApiBase(OPENAI_BASE, false)
  }

  const settings = new SettingsService(join(dataDir, 'settings.json'), [dataDir])
  await settings.load()
  const libraryDir = (): string =>
    layout
      ? layout.libraryDir
      : (settings.value.library.folder ?? defaultLibraryDir(app.getPath('pictures')))
  const roots = (): string[] => [dataDir, libraryDir()]

  const encryptionAvailable = layout
    ? true
    : await safeStorage.isAsyncEncryptionAvailable().catch(() => false)
  const keyBox: KeyBox = layout
    ? fixturesKeyBox
    : {
        available: () => encryptionAvailable,
        encrypt: (t) => safeStorage.encryptStringAsync(t),
        decrypt: async (b) => {
          const r = await safeStorage.decryptStringAsync(b)
          return { result: r.result, shouldReEncrypt: r.shouldReEncrypt }
        }
      }
  const secrets = new SecretsService(join(dataDir, 'secrets.json'), [dataDir], keyBox)
  await secrets.load()
  if (layout && process.env.STUDIO_FIXTURES_EMPTY !== '1' && !secrets.has('api'))
    await secrets.set('api', FIXTURES_KEY)

  const client = new OpenAIClient({
    base: apiBase,
    fetcher: createFetcher(),
    getKey: (kind) => secrets.get(kind),
    userAgent: `ImageStudio/${app.getVersion()}`
  })
  const models = new ModelsService(join(dataDir, 'models-cache.json'), [dataDir], () => client)
  await models.load()

  const db = new Database(dataDir, roots())
  await db.load()
  const trash = new TrashService({ path: join(dataDir, 'trash.json'), roots, db, libraryDir })
  await trash.load()
  await ensureLibrary(libraryDir())
  // Only when you turned on automatic emptying (off by default).
  if (settings.value.data.trashRetentionDays > 0)
    await trash.purgeOlderThan(settings.value.data.trashRetentionDays).catch(() => undefined)

  const info = (): AppInfo => ({
    version: app.getVersion(),
    fixtures: FIXTURES,
    platform: process.platform,
    dataDir,
    libraryDir: libraryDir(),
    logsDir,
    encryptionAvailable: keyBox.available(),
    apiBase: apiBase ?? OPENAI_BASE
  })

  const devUrl = process.env.ELECTRON_RENDERER_URL
  setAppPage(RENDERER_INDEX, devUrl)
  registerIpc({
    info,
    fixtures: FIXTURES,
    dataDir,
    logsDir,
    libraryDir,
    settings,
    secrets,
    models,
    client: () => client,
    db,
    trash,
    window: () => mainWindow,
    applyTheme
  })

  // The window hears whenever the models state changes, so its controls never stay "busy".
  models.onChange(() => {
    const w = mainWindow
    if (!w || w.isDestroyed()) return
    w.webContents.send(
      'models:changed',
      toRenderer({ models: models.state(), connection: models.lastConnection() })
    )
  })

  // The models list (free) refreshes in the background when a key is saved.
  if (secrets.has('api')) void models.refresh()

  let quitting = false
  app.on('before-quit', (e) => {
    if (quitting) return
    e.preventDefault()
    quitting = true
    void (async () => {
      await Promise.all([
        settings.flush(),
        secrets.flush(),
        models.flush(),
        db.flush(),
        trash.flush()
      ]).catch(() => undefined)
      await fake?.close().catch(() => undefined)
      await log.flush()
      app.quit()
    })()
  })

  nativeTheme.themeSource = settings.value.theme
  createWindow()

  function createWindow(): void {
    const theme = resolvedTheme()
    const bounds = settings.value.window
    const win = new BrowserWindow({
      width: bounds?.width ?? 1360,
      height: bounds?.height ?? 860,
      x: bounds?.x,
      y: bounds?.y,
      minWidth: 900,
      minHeight: 600,
      show: false,
      title: 'Image Studio',
      backgroundColor: CHROME[theme].bg,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: CHROME[theme].bg, symbolColor: CHROME[theme].symbol, height: 44 },
      icon: join(appRoot, 'resources', 'icon.png'),
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false
      }
    })
    mainWindow = win
    if (bounds?.maximized) win.maximize()
    win.once('ready-to-show', () => win.show())
    lockNavigation(win)
    const saveBounds = (): void => {
      if (win.isDestroyed()) return
      const maximized = win.isMaximized()
      const b = maximized ? win.getNormalBounds() : win.getBounds()
      try {
        settings.update({ window: { width: b.width, height: b.height, x: b.x, y: b.y, maximized } })
      } catch {
        // An odd size (e.g. off-screen) isn't worth an error.
      }
    }
    win.on('resized', saveBounds)
    win.on('moved', saveBounds)
    win.on('maximize', saveBounds)
    win.on('unmaximize', saveBounds)
    // A mouse's Back / Forward buttons arrive as app commands on Windows.
    win.on('app-command', (_e, cmd) => {
      if (cmd === 'browser-backward') win.webContents.send('app:navigate', 'back')
      else if (cmd === 'browser-forward') win.webContents.send('app:navigate', 'forward')
    })
    if (devUrl) void win.loadURL(devUrl)
    else void win.loadFile(RENDERER_INDEX)
  }

  app.on('window-all-closed', () => app.quit())
}

void main().catch((err: unknown) => {
  log.error('Startup failed', err as Error)
  app.exit(1)
})
