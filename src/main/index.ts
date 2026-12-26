// Image Studio's main process: the window, its security, the app's data, the
// providers (OpenAI; the fake second provider only in tests and
// `--fixtures --fake-providers`) and the chat runner. Window setup adapted
// from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).

import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  nativeImage,
  nativeTheme,
  safeStorage,
  session,
  shell
} from 'electron'
import type { ProviderDates } from '@shared/api'
import type { AppInfo, ConnectionResult, ThemePref } from '@shared/types'
import { startFakeOpenAI, type FakeOpenAI } from '@tools/fake-openai/server'
import { solidJpeg } from '@tools/fake-openai/jpeg'
import {
  FAKE_ANTHROPIC_KEY,
  startFakeAnthropic,
  type FakeAnthropic
} from '@tools/fake-anthropic/server'
import { FAKE_GEMINI_KEY, startFakeGemini, type FakeGemini } from '@tools/fake-gemini/server'
import { startFakeCompat, type FakeCompat } from '@tools/fake-compat/server'
import { ChatService } from './chat/service'
import { ImageStore } from './chat/image-store'
import { UploadStore } from './edits/uploads'
import { JobJournal } from './chat/jobs'
import { setProviderLabels, SpendLedger } from './chat/spend'
import { CostsService } from './providers/openai/costs'
import { hideHome, log, setLogDir } from './core/logger'
import { noSpellcheck } from './core/spellcheck'
import { closeWrites } from './core/write-guard'
import { quitApp, VideoQuitGuard } from './quit'
import { onSecondInstance, QuitGate, tieToMainWindow } from './app-windows'
import { devServerUrl, isDevServerUrl } from './core/app-url'
import { installAppMenu } from './app-menu'
import {
  checkApiBase,
  DownloadGrants,
  ToolDownloads,
  installFetchGuard,
  ANTHROPIC_BASE,
  GEMINI_BASE,
  isLoopbackOrigin,
  OPENAI_BASE,
  rendererRequestAllowed,
  type NetPolicy
} from './core/net-guard'
import { toErrorInfo } from '@shared/errors'
import { createFetcher, createStreamFetcher } from './net/http'
import { setOutgoingFilter, toRenderer } from './outgoing'
import { callAsPhone, setAppPage } from './ipc-guard'
import { modelsState, registerIpc } from './ipc'
import { SkillStore } from './skills/store'
import { TextStore } from './skills/texts'
import { OpenAIClient } from './providers/openai/client'
import { ModelsService } from './providers/openai/models-service'
import { OpenAIProvider } from './providers/openai/provider'
import { ANTHROPIC_ID } from './providers/anthropic/capabilities'
import { AnthropicClient } from './providers/anthropic/client'
import { AnthropicModels } from './providers/anthropic/models'
import { AnthropicProvider } from './providers/anthropic/provider'
import { GEMINI_ID } from './providers/gemini/capabilities'
import { GeminiClient } from './providers/gemini/client'
import { GeminiModels } from './providers/gemini/models'
import { GeminiProvider } from './providers/gemini/provider'
import { CompatClient } from './providers/compat/client'
import { CompatProvider } from './providers/compat/provider'
import { bindEndpointKeys, EndpointStore } from './services/endpoints'
import { fixtureEndpoint } from './fixtures/endpoint'
import { PRICE_SOURCES } from './providers/openai/prices'
import { CAPABILITIES_SOURCES } from './providers/openai/capabilities'
import { EffortMemory } from './providers/openai/effort-memory'
import { effortLabel } from '@shared/options'
import { ProviderRegistry } from './providers/registry'
import type { ImageBatchOps, Provider } from './providers/types'
import {
  handleAssetProtocol,
  handleBatchProtocol,
  registerAssetScheme
} from './services/asset-protocol'
import { Database } from './services/db'
import { defaultLibraryDir, ensureLibrary } from './services/library'
import { LEGACY_PROVIDER, SecretsService, type KeyBox } from './services/secrets'
import { SettingsService } from './services/settings'
import { TrashService } from './services/trash'
import { applyPendingImport } from './services/backup'
import { registerBackupIpc } from './ipc-backup'
import { loginItem, managesLoginItem } from './login-item'
import { startTrashRetention } from './services/trash-retention'
import { registerGalleryIpc } from './gallery/ipc'
import { PrintSaveService } from './gallery/print-save'
import { GalleryService } from './gallery/service'
import { FileOps, IMAGE_EXTS, removeAppCopies } from './gallery/files'
import type { Asset } from '@shared/entities'
import { ThumbnailService } from './gallery/thumbs'
import { ThumbWorker } from './gallery/thumb-worker'
import {
  FIXTURES_ADMIN_KEY,
  fixtureCosts,
  FIXTURES_KEY,
  fixturesKeyBox,
  fixturesLayout,
  isPackagedRoot,
  prepareFixtures,
  seedFixtureKey
} from './fixtures'
import { fixtureImageCount } from './fixtures/perf'
import { fixtureChatCount } from './fixtures/long-chat'
import { createFixturesDisplay, fixturesDisplayRules } from './fixtures/display'
import { JsonStore } from './core/json-store'
import { emptyPhoneFile, parsePhoneFile, type PhoneFile } from './phone/devices'
import { PhoneService, webAppFile } from './phone/service'
import { fakeTailscale, TailscaleClient } from './phone/tailscale'
import { webAssets } from './phone/web-assets'
import type { ImageKind } from './phone/server'
import { registerPhoneIpc } from './ipc-phone'
import { registerMediaIpc } from './ipc-media'
import { registerFilesIpc } from './ipc-files'
import { FileGuard, oneDriveFolders, systemFolders } from './files/guard'
import { FolderStore, FILE_ACCESS_FILE } from './files/store'
import { AccessLog, FILE_ACCESS_LOG } from './files/access-log'
import { FileExplorer } from './files/explorer'
import { attachResult } from './edits/attach-result'
import { registerBatchIpc } from './ipc-batch'
import { BatchStore, mainFolderProblem } from './batch/store'
import { BatchService, batchTrashHooks, jobKey, type JobOps } from './batch/service'
import type { BatchJob } from '@shared/batch'
import { BatchResults } from './batch/results'
import { runCheck, type CheckSummary } from './batch/check'
import { seedBatchFixtures } from './fixtures/batch'
import { createOpenAIBatchOps } from './providers/openai/batch'
import { FfmpegTool } from './media/ffmpeg-tool'
import { ConvertService } from './media/convert'
import { SvgRenderWindow } from './media/svg-render'
import { drawTools } from './tools/draw-tools'
import { mediaTools } from './tools/media-tools'
import { fileTools } from './tools/file-tools'
import { FilePreviews } from './files/ai-previews'
import { forDownload, isSvg } from './media/svg-safe'
import { svgToPng } from './media/svg-png'
import { SvgShow } from './media/svg-show'

// Windows looks for a program in the current folder before PATH; this
// documented opt-out turns that off for this process and any it starts.
if (process.platform === 'win32') process.env.NoDefaultCurrentDirectoryInExePath = '1'

const FIXTURES = process.argv.includes('--fixtures') || process.env.STUDIO_FIXTURES === '1'
// The fake second provider (Fakeco): `--fixtures --fake-providers` for
// screenshots, never in the packaged app (its code isn't even packed there).
const FAKE_PROVIDERS =
  FIXTURES &&
  !app.isPackaged &&
  (process.argv.includes('--fake-providers') || process.env.STUDIO_FAKE_PROVIDERS === '1')
const appRoot = app.getAppPath()
// In the packaged app (read-only app.asar), fixtures get a folder of their own
// next to the real data folder, never inside it.
// `--fixture-images=N`: a big fake library for measuring, in its own folder (.fixtures-perf).
const FIXTURE_IMAGES = FIXTURES ? fixtureImageCount(process.argv, process.env) : 0
// `--fixture-chat-messages=N`: one very long chat, for measuring.
const FIXTURE_CHAT = FIXTURES ? fixtureChatCount(process.argv, process.env) : 0
const layout = FIXTURES
  ? fixturesLayout(
      appRoot,
      (FIXTURE_IMAGES || FIXTURE_CHAT) &&
        !process.env.STUDIO_FIXTURES_DIR &&
        !isPackagedRoot(appRoot)
        ? { ...process.env, STUDIO_FIXTURES_DIR: join(appRoot, '.fixtures-perf') }
        : process.env,
      join(app.getPath('appData'), 'ImageStudio-Fixtures')
    )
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
const RENDERER_DIR = join(__dirname, '../renderer')
const RENDERER_INDEX = join(RENDERER_DIR, 'index.html')
/** The dev server (`npm run dev` only; never in the packaged app). */
const DEV_URL = devServerUrl(app.isPackaged, process.env)

let mainWindow: BrowserWindow | undefined
const quitGate = new QuitGate()
/** The API base for this run, set once at startup. */
let apiBase: string | null = null
/** What the main process may connect to (the guarded fetch reads it on every request). */
let policy: NetPolicy | null = null

// The window's images come through studio-asset:// (registered before ready).
registerAssetScheme()

// Chromium's own network stack never fetches anything remote here (the window
// loads only the app's files; API calls are the main process's fetch). Without
// this, Windows' "Automatically detect settings" sends it looking for a proxy
// (WPAD: DHCP and a DNS lookup of "wpad") at every start (rule 3).
app.commandLine.appendSwitch('no-proxy-server')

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
  const devUrl = DEV_URL
  const ses = session.defaultSession
  ses.webRequest.onBeforeRequest((details, cb) => {
    const ok = rendererRequestAllowed(details.url, devUrl, RENDERER_DIR)
    // Shortened after the home folder is hidden, so no part of it is left.
    if (!ok) log.warn(`Blocked a window request to ${hideHome(details.url).slice(0, 80)}`)
    cb({ cancel: !ok })
  })
  noSpellcheck(ses)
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
    if (!isDevServerUrl(url, DEV_URL)) e.preventDefault()
  })
}

/** The library folder in the settings file as it is now (before an import replaces it). */
async function currentLibraryDir(dir: string): Promise<string> {
  try {
    const s = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')) as {
      library?: { folder?: unknown }
    }
    if (typeof s.library?.folder === 'string') return s.library.folder
  } catch {
    // No settings yet: the default folder.
  }
  return defaultLibraryDir(app.getPath('pictures'))
}

async function main(): Promise<void> {
  if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? APP_ID : `${APP_ID}.dev`)
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  // A second start shows this window; while starting, it shows when ready;
  // with it gone (the app is closing), the quit goes on.
  app.on(
    'second-instance',
    () => void onSecondInstance(mainWindow, { quitting: quitGate.quitting, quit: () => app.quit() })
  )

  setLogDir(logsDir)
  // Every fetch in this process is checked against the providers' API bases
  // and granted result downloads (rule 3).
  installFetchGuard(() => policy)
  await app.whenReady()
  lockSession()
  installAppMenu(app.isPackaged)
  log.info(`Image Studio ${app.getVersion()} starting${FIXTURES ? ' (fixtures mode)' : ''}`)

  let fake: FakeOpenAI | undefined
  let fakeGemini: FakeGemini | undefined
  let fakeAnthropic: FakeAnthropic | undefined
  let fakeCompat: FakeCompat | undefined
  let fakeco: { close(): Promise<void> } | undefined
  let geminiBase: string
  let anthropicBase: string
  if (layout) {
    await prepareFixtures(layout, {
      empty: process.env.STUDIO_FIXTURES_EMPTY === '1',
      images: FIXTURE_IMAGES,
      chatMessages: FIXTURE_CHAT
    })
    fake = await startFakeOpenAI({ costs: fixtureCosts(Date.now()), autoBatches: true })
    apiBase = checkApiBase(fake.base, true)
    fakeGemini = await startFakeGemini()
    geminiBase = checkApiBase(fakeGemini.base, true)
    fakeAnthropic = await startFakeAnthropic()
    anthropicBase = checkApiBase(fakeAnthropic.base, true)
    // A custom endpoint to show (Phase 10a): the fake OpenAI-compatible server.
    fakeCompat = await startFakeCompat()
    setOutgoingFilter(
      createFixturesDisplay(fixturesDisplayRules(layout.root, appRoot, app.getPath('home')))
    )
  } else {
    apiBase = checkApiBase(OPENAI_BASE, false)
    geminiBase = checkApiBase(GEMINI_BASE, false, GEMINI_BASE)
    anthropicBase = checkApiBase(ANTHROPIC_BASE, false, ANTHROPIC_BASE)
  }
  // Result downloads: only URLs a provider returned for your job (loopback ones only for the fakes).
  const grants = new DownloadGrants(!!layout)
  // The ffmpeg download: only while an install you agreed to runs (never in fixtures mode).
  const toolDownloads = new ToolDownloads()
  policy = {
    bases: [apiBase, geminiBase],
    anthropic: anthropicBase,
    grants,
    ...(layout ? {} : { tools: toolDownloads })
  }

  // An import you confirmed last time (Settings → Data): finished now, before
  // anything in the data folder is opened. The earlier data is kept beside it.
  // If it can't be finished, nothing is opened (no service may write into a
  // half-swapped folder): the app says so and quits, and tries again next start.
  let imported: Awaited<ReturnType<typeof applyPendingImport>> = null
  try {
    imported = await applyPendingImport(
      dataDir,
      layout ? layout.libraryDir : await currentLibraryDir(dataDir),
      (m) => log.info(m)
    )
  } catch (err) {
    log.error(`Finishing an import: ${(err as Error).message}`)
    dialog.showErrorBox(
      'Image Studio couldn’t finish importing a backup',
      `${(err as Error).message}

Nothing was deleted: your earlier data is in the “…-before-import-…” folder beside the app’s data folder. The app will try to finish the next time it starts.`
    )
    app.exit(1)
    return
  }

  const settings = new SettingsService(join(dataDir, 'settings.json'), [dataDir])
  await settings.load()
  // Windows' startup list follows the setting (the installed or portable app only).
  if (managesLoginItem(app.isPackaged, FIXTURES, process.platform)) {
    const applyLogin = (open: boolean): void => {
      try {
        app.setLoginItemSettings(loginItem(open, process.execPath, process.env))
      } catch (err) {
        log.warn(`Opening at sign-in: ${(err as Error).message}`)
      }
    }
    // Only when Windows and the setting disagree: never touched otherwise.
    const want = settings.value.openAtLogin
    const item = loginItem(want, process.execPath, process.env)
    if (app.getLoginItemSettings({ path: item.path }).openAtLogin !== want) applyLogin(want)
    settings.onChange((s, prev) => {
      if (s.openAtLogin !== prev.openAtLogin) applyLogin(s.openAtLogin)
    })
  }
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
  // Every saved key is kept out of the log and of providers' error text.
  await secrets.registerAll()
  if (layout && process.env.STUDIO_FIXTURES_EMPTY !== '1' && !secrets.has('api'))
    await secrets.set('api', FIXTURES_KEY)
  if (layout && process.env.STUDIO_FIXTURES_EMPTY !== '1' && !secrets.has('admin'))
    await secrets.set('admin', FIXTURES_ADMIN_KEY)
  if (layout && process.env.STUDIO_FIXTURES_EMPTY !== '1') {
    await seedFixtureKey(secrets, GEMINI_ID, 'Personal', FAKE_GEMINI_KEY)
    await seedFixtureKey(secrets, ANTHROPIC_ID, 'Image Studio', FAKE_ANTHROPIC_KEY)
  }

  const clientOpts = {
    base: apiBase,
    fetcher: createFetcher(),
    streamFetcher: createStreamFetcher(),
    userAgent: `ImageStudio/${app.getVersion()}`
  }
  const client = new OpenAIClient({ ...clientOpts, getKey: (kind) => secrets.get(kind) })
  const models = new ModelsService(join(dataDir, 'models-cache.json'), [dataDir], () => client)
  await models.load()
  // openai-tool-models.json (the image tool's 2.6 → 2.5 stand-in, removed in
  // 1.9.2) isn't read any more; a copy on disk is left as it is.
  const efforts = new EffortMemory(join(dataDir, 'openai-efforts.json'), [dataDir])
  await efforts.load()
  const optionMemory = new EffortMemory(join(dataDir, 'openai-options.json'), [dataDir])
  await optionMemory.load()
  const openai = new OpenAIProvider({
    client: () => client,
    models,
    efforts,
    options: optionMemory,
    hasKey: () => secrets.has('api'),
    added: () => settings.value.models.added
  })
  // Google Gemini (Phase 9a): its key in use, its models list, the Interactions API.
  const geminiClient = new GeminiClient({
    base: geminiBase,
    fetcher: createFetcher(),
    streamFetcher: createStreamFetcher(),
    getKey: () => secrets.get('api', GEMINI_ID),
    userAgent: `ImageStudio/${app.getVersion()}`
  })
  const geminiModels = new GeminiModels(
    join(dataDir, 'gemini-models-cache.json'),
    [dataDir],
    () => geminiClient
  )
  await geminiModels.load()
  const gemini = new GeminiProvider({
    client: () => geminiClient,
    models: geminiModels,
    hasKey: () => secrets.has('api', GEMINI_ID),
    added: () => settings.value.models.added
  })
  // Anthropic (1.13.0): its key in use, its models list, the Messages API.
  const anthropicClient = new AnthropicClient({
    base: anthropicBase,
    fetcher: createFetcher(),
    streamFetcher: createStreamFetcher(),
    getKey: () => secrets.get('api', ANTHROPIC_ID),
    userAgent: `ImageStudio/${app.getVersion()}`
  })
  const anthropicModels = new AnthropicModels(
    join(dataDir, 'anthropic-models-cache.json'),
    [dataDir],
    () => anthropicClient
  )
  await anthropicModels.load()
  const anthropic = new AnthropicProvider({
    client: () => anthropicClient,
    models: anthropicModels,
    hasKey: () => secrets.has('api', ANTHROPIC_ID),
    added: () => settings.value.models.added
  })
  // Your custom OpenAI-compatible endpoints (Phase 10a): one provider each,
  // added as you add them; the allow-list reads their bases on each request.
  const endpoints = new EndpointStore(join(dataDir, 'endpoints.json'), [dataDir], !!layout)
  await endpoints.load()
  if (layout && fakeCompat && process.env.STUDIO_FIXTURES_EMPTY !== '1')
    await endpoints.seedFixture(fixtureEndpoint(fakeCompat.base))
  const compat = new Map<string, CompatProvider>()
  const compatOf = (id: string): CompatProvider => {
    const first = endpoints.get(id)!
    const p = new CompatProvider({
      endpoint: () => endpoints.get(id) ?? first,
      client: new CompatClient({
        base: first.base,
        name: () => endpoints.get(id)?.name ?? first.name,
        fetcher: createFetcher(),
        streamFetcher: createStreamFetcher(),
        // Only a key saved for exactly this base (rule: never sent anywhere else).
        getKey: () => secrets.getFor(id, first.base),
        keyOptional: isLoopbackOrigin(first.base),
        userAgent: `ImageStudio/${app.getVersion()}`
      }),
      keySaved: () => secrets.has('api', id),
      live: () => endpoints.live(id),
      grants
    })
    compat.set(id, p)
    return p
  }
  setProviderLabels((id) => endpoints.get(id)?.name)
  // A key saved for another base than its endpoint's (a restored or imported
  // endpoint), or for a removed one, is dropped: you enter it again.
  const bindKeys = (): Promise<void> => bindEndpointKeys(endpoints, secrets)
  await bindKeys()
  const providers: Provider[] = [
    openai,
    gemini,
    anthropic,
    ...endpoints.all().map((e) => compatOf(e.id))
  ]
  if (FAKE_PROVIDERS) {
    // A separate chunk: the packaged app doesn't contain it (electron-builder.yml).
    const fc = await import('@tools/fake-provider-b/index')
    const server = await fc.startFakeco()
    fakeco = server
    providers.push(new fc.FakecoProvider({ base: server.base, key: fc.FAKECO_KEY }))
    policy = {
      bases: [apiBase, geminiBase, checkApiBase(server.base, true)],
      anthropic: anthropicBase,
      grants,
      ...(layout ? {} : { tools: toolDownloads })
    }
  }
  const registry = new ProviderRegistry(providers)
  policy = { ...policy!, userBases: () => endpoints.bases() }
  // An endpoint added, edited or removed: a new one joins the registry; the
  // others tell the pickers their models (or name) changed.
  endpoints.onChange(() => {
    void bindKeys()
    for (const e of endpoints.all()) {
      const p = compat.get(e.id)
      if (p) p.changed()
      else registry.add(compatOf(e.id))
    }
  })
  // Your own prices, from Settings → Billing & budget (read on each use).
  registry.setPriceOverrides((id) => settings.value.spending.providers[id]?.priceOverrides)
  // Your prices for new chat models (1.9.0): the pickers hear when they change.
  registry.setNewModels(() => settings.value.models.added)
  registry.setHidden(() => settings.value.models.hidden)
  settings.onChange((s, prev) => {
    if (JSON.stringify(s.models) !== JSON.stringify(prev.models)) registry.changed()
  })

  const db = new Database(dataDir, roots())
  await db.load()
  const images = new ImageStore({
    dataDir,
    libraryDir,
    library: () => settings.value.library,
    db
  })
  const uploads = new UploadStore({ dataDir, db })
  const jobs = new JobJournal(JobJournal.pathIn(dataDir), roots)
  await jobs.load()
  const spend = new SpendLedger(
    SpendLedger.pathIn(dataDir),
    roots,
    Date.now,
    () => settings.value.spending
  )
  await spend.load()
  // OpenAI's Costs API (Admin key, read-only): org-wide spend for the credit.
  const costs = new CostsService({
    path: join(dataDir, 'db', 'costs-cache.json'),
    roots: [dataDir],
    client: () => client,
    hasAdminKey: () => secrets.has('admin'),
    ledger: spend,
    spending: () => settings.value.spending
  })
  await costs.load()
  costs.start()
  // Image skills (Phase 14a): built in, and yours in the data folder.
  const skills = new SkillStore({
    dataDir,
    off: () => settings.value.skills.off,
    setOff: (off) => {
      settings.update({ skills: { off } })
    }
  })
  await skills.load()
  const texts = new TextStore(dataDir)
  // File access (Phase 12a/12b): made below, used by the chat's file tools once it is.
  const fileAccess: { folders?: FolderStore; explorer?: FileExplorer } = {}
  const filePreviews = new FilePreviews()
  const chat = new ChatService({
    skills,
    texts,
    // 1.10.2: a waiting card binds the app's version (an update asks again).
    appVersion: app.getVersion(),
    // A provider's video, once it's saved (Phase 9b): facts and a poster with ffmpeg.
    describeVideo: (id) => convert.describeVideo(id),
    // The window gets an SVG's pixels only as a PNG the hidden window drew (1.14.0).
    svgPixels: (id, bytes) => svgShow.pixels(id, bytes),
    // Keep outside the mask (Phase 14c): a kept version in the Trash isn't made again.
    trashedAssets: () =>
      trash
        .list()
        .flatMap((t) => t.entries.filter((e) => e.kind === 'image').map((e) => e.record as Asset)),
    // The chat's media tools (Phase 7b): convert_media and animate_svg. The
    // conversion service is made below; the tools only use it when called.
    // The file tools (Phase 12b) likewise: file access is set up below.
    tools: [
      ...mediaTools({
        convert: () => convert,
        ffmpeg: () => ffmpeg,
        checkSvg: (svg) => svgShow.check(svg)
      }),
      // Code drawings (1.14.0).
      ...drawTools({ checkSvg: (svg) => svgShow.check(svg) }),
      ...fileTools({
        folders: () => fileAccess.folders,
        explorer: () => fileAccess.explorer,
        chatTitle: (id) => db.sessions.get(id)?.title,
        kindOf: (id) => registry.get(id)?.info.kind
      })
    ],
    // What file cards show (Phase 12b): memory only, read by the PC's window.
    filePreviews,
    dataDir,
    roots,
    db,
    registry,
    settings: () => settings.value,
    images,
    jobs,
    spend,
    grants,
    uploads
  })
  // What open paid jobs can still cost is held before anything can be sent.
  chat.holdOpen()
  // ffmpeg for conversions (Phase 7): the pinned download you agree to, or your
  // own ffmpeg.exe. Fixtures mode uses the fake one and never downloads.
  const ffmpeg = new FfmpegTool({
    dataDir,
    allowDownload: (d) => toolDownloads.allow(d),
    ...(layout
      ? {
          fixtures: {
            exe: {
              file: process.execPath,
              prefix: [join(appRoot, 'tools', 'fake-ffmpeg', 'ffmpeg.mjs')],
              env: { ELECTRON_RUN_AS_NODE: '1' }
            },
            path: 'C:\\Users\\alex\\AppData\\Roaming\\ImageStudio\\tools\\ffmpeg\\n9.0.2-39-g7adfbe40dc\\bin\\ffmpeg.exe'
          }
        }
      : {})
  })
  await ffmpeg.load()
  // SVGs are drawn by a hidden, sandboxed, offscreen window (Phase 7b).
  const svgRender = new SvgRenderWindow(join(__dirname, '../preload'))
  // Which SVGs may be drawn live (1.14.0): tried first in a hidden window of its own.
  const svgTest = new SvgRenderWindow(join(__dirname, '../preload'), 'svg-test')
  const svgShow = new SvgShow({
    testDraw: (...a) => svgTest.testDraw(...a),
    draw: (svg, width, height) => svgToPng(svgTest, dataDir, svg, width, height),
    asset: (id) => db.assets.get(id),
    record: (id, found) => {
      const a = db.assets.get(id)
      if (a) db.assets.put({ ...a, ...found })
    }
  })
  const convert = new ConvertService({
    dataDir,
    db,
    images,
    ffmpeg,
    svg: svgRender,
    caption: svgRender
  })
  // What a crash left half-done (the app's own convert-tmp only).
  await convert.sweep().catch(() => 0)
  const gallery = new GalleryService({ db })
  const fileOps = new FileOps({
    dataDir,
    libraryDir,
    db,
    // (The Trash is made below; this is only called when you rename.)
    trashedPaths: () => trash.inPlacePaths()
  })
  // Thumbnails: made by a hidden, sandboxed worker window, cached in thumbs\.
  const thumbWorker = new ThumbWorker(join(__dirname, '../preload'))
  const thumbs = new ThumbnailService({
    dataDir,
    fileOf: (id) => images.fileOf(id),
    posterOf: (id) => convert.posterOf(id),
    asset: (id) => db.assets.get(id),
    assets: () => db.assets.list(),
    svgStill: (id, bytes) => svgShow.still(id, bytes),
    render: thumbWorker.render,
    readFile: async (p) => new Uint8Array(await readFile(p)),
    onFileState: (id, s) => gallery.setFileState(id, s)
  })
  // Batch jobs (Phase 15): the job list is read before the Trash (1.8.1), so
  // a Trash operation finished at start (an interrupted Empty Trash,
  // automatic emptying) handles batch jobs too; the service comes later.
  if (layout && !settings.value.batch.folder) {
    await mkdir(join(layout.root, 'batch'), { recursive: true })
    settings.update({
      batch: {
        folder: join(layout.root, 'batch'),
        real: await realpath(join(layout.root, 'batch'))
      }
    })
  }
  const batchStore = new BatchStore(
    dataDir,
    () => settings.value.batch.folder,
    () => settings.value.batch.real ?? null,
    () => [libraryDir()]
  )
  await batchStore.load()
  const batchTrash: { service?: BatchService } = {}
  // The window's Trash count follows batch jobs too (set once the window can hear).
  let trashChanged: () => void = () => undefined
  const trash = new TrashService({
    path: join(dataDir, 'trash.json'),
    roots,
    db,
    libraryDir,
    skills,
    batchJobs: batchTrashHooks(
      batchStore,
      () => batchTrash.service,
      Date.now,
      () => trashChanged()
    ),
    // After a permanent delete you confirmed: a deleted chat's messages file goes
    // too, and for images the app's own data (its copy of an upload or a waiting
    // image, and its thumbnails); a deleted collection leaves its images.
    // Returns how many files it left on disk (the delete check refused them).
    onDeleted: async (entries) => {
      let left = 0
      for (const e of entries)
        if (e.kind === 'session') left += await chat.forgetSession(e.record.id)
      const images = entries.filter((e) => e.kind === 'image').map((e) => e.record as Asset)
      if (images.length) {
        // Anything a live image or another Trash item uses (moved or in place) stays.
        const used = new Set(db.assets.list().map((a) => a.path.toLowerCase()))
        for (const p of trash.inPlacePaths()) used.add(p.toLowerCase())
        for (const i of trash.list()) for (const f of i.files) used.add(f.to.toLowerCase())
        left += (await removeAppCopies(dataDir, images, used)).left
        for (const a of images) left += await thumbs.forget(a.id)
      }
      const gone = new Set(entries.filter((e) => e.kind === 'collection').map((e) => e.record.id))
      if (gone.size)
        db.assets.putMany(
          db.assets
            .list()
            .filter((a) => a.collectionIds?.some((c) => gone.has(c)))
            .map((a) => ({ ...a, collectionIds: a.collectionIds!.filter((c) => !gone.has(c)) }))
        )
      return left
    }
  })
  await trash.load()
  // Renames the app stopped in the middle of: the record and the file are put in step.
  await fileOps
    .recoverRenames()
    .catch((err: unknown) => log.warn(`Recovering renames: ${(err as Error).message}`))
  await ensureLibrary(libraryDir())
  // Older images learn which library folder they're in (before you can choose another).
  await images.rememberLibraryRoots().catch(() => undefined)
  // Only when you turned on automatic emptying (off by default): now, and
  // every few hours while the app stays open.
  const stopRetention = await startTrashRetention({
    days: () => settings.value.data.trashRetentionDays,
    purge: (days) => trash.purgeOlderThan(days),
    warn: (m) => log.warn(m)
  })
  handleAssetProtocol(
    (id) => images.fileOf(id),
    (id, bytes, px) => svgShow.forShow(id, bytes, px),
    (id, size) => thumbs.get(id, size)
  )

  // Batch from spreadsheet (Phase 15): its own jobs, log and budget; never
  // the chat list, the gallery or the phone. Open chunks are held again
  // before anything can be sent.
  if (layout && process.env.STUDIO_FIXTURES_EMPTY !== '1')
    await seedBatchFixtures(
      batchStore,
      join(layout.root, 'batch'),
      join(layout.root, 'recipes-sample.csv'),
      (shade) => solidJpeg(1600, 1200, shade),
      secrets.keyRef(LEGACY_PROVIDER)
    ).catch((err: unknown) => log.warn(`Batch fixtures: ${(err as Error).message}`))
  const batchOps = createOpenAIBatchOps(() => client)
  // One job, one key: each job's requests go with its own key only (its id
  // and fingerprint recorded with its first chunk), through a client of its own.
  const batchOpsByKey = new Map<string, ImageBatchOps>()
  const batchOpsFor = (job: BatchJob): JobOps => {
    const r = jobKey(job, (fp) => secrets.keyRef(LEGACY_PROVIDER, fp))
    if ('problem' in r) return { ops: null, problem: r.problem }
    const k = r.key
    let ops = batchOpsByKey.get(k.fp)
    if (!ops) {
      const own = new OpenAIClient({
        ...clientOpts,
        getKey: (kind) =>
          kind === 'api' ? secrets.getByFp(LEGACY_PROVIDER, k.fp) : Promise.resolve(null)
      })
      ops = createOpenAIBatchOps(() => own)
      batchOpsByKey.set(k.fp, ops)
    }
    return { ops, key: k }
  }
  let batchNotify: (jobId: string) => void = () => undefined
  const batchChecks = new Map<string, CheckSummary>()
  const batchResults = new BatchResults({
    store: batchStore,
    spend,
    opsFor: batchOpsFor,
    dataDir,
    ffmpeg: () => ffmpeg.exe(),
    changed: (id) => batchNotify(id),
    saved: async (job) => {
      batchChecks.set(job.id, await runCheck(batchStore, job))
    }
  })
  const batch = new BatchService({
    store: batchStore,
    spend,
    opsFor: batchOpsFor,
    spending: () => settings.value.spending,
    dataDir,
    frozen: () => (jobs.frozen ? 'A backup or an import is running: wait until it’s done.' : null),
    changed: (id) => batchNotify(id),
    results: (j, c) => batchResults.process(j, c),
    ...(layout ? { pollMs: 3_000 } : {})
  })
  batchTrash.service = batch
  // A job marked as in the Trash with no Trash item (the app closed between
  // the two writes, or an older Trash came back from a backup) is back on the Batch page.
  await batchStore
    .untrashOrphans(new Set(trash.list().map((i) => i.id)))
    .catch((err: unknown) => log.warn(`Batch jobs and the Trash: ${(err as Error).message}`))
  await batch.resume()
  // results.csv again from each job's log (it may have missed the last images).
  void batchResults
    .resume()
    .catch((err: unknown) => log.warn(`Batch results.csv: ${(err as Error).message}`))
  // The Batch page's thumbnails: only masters a job recorded, through its
  // folder rule, and only with the bytes recorded.
  // A job in the Trash or removed from it is treated as unknown (1.8.1).
  handleBatchProtocol((jobId, recipeId) => batchStore.thumbFile(jobId, recipeId))

  const info = (): AppInfo => ({
    version: app.getVersion(),
    fixtures: FIXTURES,
    platform: process.platform,
    dataDir,
    libraryDir: libraryDir(),
    logsDir,
    encryptionAvailable: keyBox.available(),
    apiBase: apiBase ?? OPENAI_BASE,
    fakeProviders: FAKE_PROVIDERS,
    ...(imported
      ? { imported: { keptAs: basename(imported.keptAs), phoneTurnedOff: imported.phoneTurnedOff } }
      : {})
  })

  const dates = (): ProviderDates[] => [
    {
      provider: openai.info.id,
      label: openai.info.label,
      capabilities: openai.checked.capabilities,
      prices: openai.checked.prices,
      sources: [...CAPABILITIES_SOURCES, ...PRICE_SOURCES]
    },
    ...registry
      .all()
      .filter((p) => p !== openai)
      .map((p) => ({
        provider: p.info.id,
        label: p.info.label,
        prices: p.prices().checked,
        sources: p.prices().sources
      }))
  ]

  /** A connection test for a provider other than OpenAI: its models list, read again. */
  const connectionOf = async (p: Provider | undefined): Promise<ConnectionResult> => {
    const at = Date.now()
    if (!p?.hasKey())
      return {
        ok: false,
        at,
        error: { kind: 'invalid_key', title: 'No key', message: 'Add a key first.' }
      }
    await p.refreshModels().catch(() => undefined)
    const error = p.modelsError()
    return error
      ? {
          ok: false,
          at,
          error: { kind: String(error.kind), title: error.title, message: error.message }
        }
      : { ok: true, at, modelCount: p.models().length }
  }

  const devUrl = DEV_URL
  setAppPage(RENDERER_INDEX, devUrl)
  registerIpc({
    skills,
    info,
    fixtures: FIXTURES,
    dataDir,
    logsDir,
    libraryDir,
    settings,
    secrets,
    endpoints: {
      store: endpoints,
      models: async (id) => {
        const p = compat.get(id)
        if (!p) return { ok: false, title: 'Not found', message: 'That endpoint isn’t there.' }
        try {
          return { ok: true, ids: await p.listRemote() }
        } catch (err) {
          const info = toErrorInfo(err, 'The models list couldn’t be read')
          return { ok: false, title: info.title, message: info.message }
        }
      }
    },
    account: {
      test: (provider) =>
        provider === openai.info.id
          ? models.testConnection()
          : connectionOf(registry.get(provider)),
      last: (provider) => (provider === openai.info.id ? models.lastConnection() : null),
      notes: () => [
        ...openai.effortStatus().map((e) => ({
          provider: openai.info.id,
          title: `${e.model}: reasoning effort “${effortLabel(e.effort)}”`,
          detail:
            'OpenAI refused this effort for the model, so the Chat picker doesn’t offer it and uses the nearest allowed one. It’s offered again after the next check.',
          checkedAt: e.refusedAt,
          nextCheck: e.nextCheck
        })),
        ...openai.optionStatus().map((o) => ({
          provider: openai.info.id,
          title: `${o.model}: option “${o.effort}”`,
          detail:
            'OpenAI refused this image option for the model, so the app doesn’t send it (it shows as unavailable). It’s sent again after the next check.',
          checkedAt: o.refusedAt,
          nextCheck: o.nextCheck
        }))
      ],
      dates
    },
    registry,
    chat,
    db,
    uploads,
    trash,
    spend,
    costs,
    batchJobs: () => batchStore.list(),
    window: () => mainWindow,
    applyTheme
  })

  // Save for print (Phase 14c): fixtures mode never picks a real folder.
  const printSave = new PrintSaveService({
    db,
    dataDir,
    roots: [dataDir],
    fileOf: (id) => images.fileOf(id),
    ffmpeg: () => ffmpeg.exe(),
    svg: svgRender,
    removeLocation: () => settings.value.edits.removeLocation,
    exportMeta: () => settings.value.library.export,
    pickFolder: async (defaultPath) => {
      if (layout) return join(layout.root, 'print')
      const opts = {
        title: 'Save for print to folder',
        defaultPath: defaultPath ?? app.getPath('pictures'),
        properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[]
      }
      const w = mainWindow
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    openPath: (p) => shell.openPath(p),
    showItem: (p) => shell.showItemInFolder(p)
  })

  registerGalleryIpc({
    gallery,
    thumbs,
    files: fileOps,
    trash,
    libraryDir,
    exportDeps: { db, fileOf: (id) => images.fileOf(id) },
    print: printSave,
    pickExportFolder: async () => {
      // Fixtures mode never picks a real folder: its exports go next to its sample data.
      if (layout) return join(layout.root, 'exports')
      const opts = {
        title: 'Export to folder',
        defaultPath: app.getPath('pictures'),
        properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[]
      }
      const w = mainWindow
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    pickImage: async (title, defaultPath) => {
      const opts = {
        title,
        defaultPath,
        properties: ['openFile'] as 'openFile'[],
        filters: [{ name: 'Images', extensions: IMAGE_EXTS }]
      }
      const w = mainWindow
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    }
  })

  // ─── The phone companion (Phase 6): off by default, Tailscale only ───
  const phoneStore = new JsonStore<PhoneFile>(
    join(dataDir, 'phone.json'),
    [dataDir],
    emptyPhoneFile,
    {
      parse: parsePhoneFile
    }
  )
  await phoneStore.load()
  const rendererDir = join(__dirname, '../renderer')
  const icons = new Map<string, Buffer>()
  const appIcon = (size: number, maskable: boolean): Buffer | undefined => {
    const k = `${size}:${maskable}`
    if (!icons.has(k)) {
      const img = nativeImage.createFromPath(join(appRoot, 'resources', 'icon.png'))
      if (img.isEmpty()) return undefined
      icons.set(k, img.resize({ width: size, height: size, quality: 'best' }).toPNG())
    }
    return icons.get(k)
  }
  const phoneImage = async (
    id: string,
    kind: ImageKind
  ): Promise<{ body: Buffer; type: string; name?: string } | undefined> => {
    const thumb = kind === 'thumb-256' || kind === 'thumb-512'
    if (thumb) {
      const p = await thumbs.get(id, kind === 'thumb-512' ? 512 : 256).catch(() => null)
      if (p) return { body: await readFile(p), type: 'image/webp' }
    }
    // Only images the app knows, from inside its own folders (as studio-asset://).
    const f = await images.fileOf(id)
    if (!f) return undefined
    // An SVG has no thumbnail: its own file, cleaned, as below (1.10.0: the
    // phone's image screen always asks for a thumbnail). Anything else: none.
    if (thumb && !isSvg(f)) return undefined
    const raw = await readFile(f.path).catch(() => null)
    // An SVG the phone shows: only one that may be drawn live, as on the PC
    // (1.14.0); Save to phone still gets the file itself.
    if (raw && isSvg(f) && kind !== 'download') {
      const svg = await svgShow.forShow(id, raw, thumb ? 512 : undefined).catch(() => undefined)
      return svg ? { body: Buffer.from(svg), type: 'image/svg+xml' } : undefined
    }
    // An SVG goes cleaned (older ones weren't when saved): like a PC export.
    const body = raw ? forDownload(raw, f.mime) : null
    return body
      ? { body: Buffer.from(body), type: f.mime, name: db.assets.get(id)?.name }
      : undefined
  }
  const phone = new PhoneService({
    store: phoneStore,
    settings: () => settings.value.phone,
    saveSettings: async (next) => {
      settings.update({ phone: next })
    },
    call: callAsPhone,
    image: phoneImage,
    // A video's own file and size: its byte ranges are streamed, never read whole.
    video: async (id) => {
      const f = await images.fileOf(id)
      if (!f || !f.mime.startsWith('video/')) return undefined
      const st = await stat(f.path).catch(() => null)
      return st?.isFile() ? { path: f.path, size: st.size, type: f.mime } : undefined
    },
    upload: (bytes, name, imagesOnly) =>
      callAsPhone('attach:bytes', [bytes, name, imagesOnly ? 'images' : undefined]),
    layer: (kind, id, bytes) => callAsPhone('attach:layer', [kind, id, bytes]),
    copy: (id, bytes, changes) => callAsPhone('attach:copy', [id, bytes, changes]),
    web: webAssets(rendererDir, appIcon),
    webAppFile: webAppFile(rendererDir),
    // Fixtures mode never runs the real Tailscale: a fake answers.
    tailscale: layout ? fakeTailscale({}) : new TailscaleClient(),
    keys: keyBox,
    appVersion: app.getVersion(),
    fixtures: FIXTURES,
    scrub: () => ({
      hide: [dataDir, libraryDir(), app.getPath('home'), ...(layout ? [layout.root, appRoot] : [])]
    })
  })
  // Web Push may POST only to endpoints a paired phone gave (core/net-guard.ts).
  const withPush = (p: NetPolicy): NetPolicy => ({
    ...p,
    pushEndpoints: () => phone.registry.pushEndpoints()
  })
  policy = withPush(policy ?? { bases: [apiBase, geminiBase], anthropic: anthropicBase, grants })
  registerBatchIpc({
    store: batchStore,
    service: batch,
    moveToTrash: (id) => trash.trash('batchJob', id),
    results: batchResults,
    lines: batchOps,
    presets: () => db.presets.list(),
    window: () => mainWindow,
    fixtures: FIXTURES,
    // The main folder and its real path, recorded when it's chosen.
    setFolder: async (folder) => {
      // Never inside the app's data folder or the image library.
      const bad = await mainFolderProblem(folder, [dataDir, libraryDir()])
      if (bad) throw new Error(bad)
      settings.update({ batch: { folder, real: await realpath(folder) } })
    },
    checks: batchChecks
  })
  registerMediaIpc({
    ffmpeg,
    convert,
    trash,
    window: () => mainWindow,
    fixtures: FIXTURES,
    dataDir
  })
  registerBackupIpc({
    dataDir,
    libraryDir,
    window: () => mainWindow,
    fixtures: FIXTURES,
    freeze: (why) => {
      // One at a time: a backup or an import already under way keeps its freeze.
      // (Batch records aren't in backups: an import never touches them.)
      if (jobs.frozen || jobs.active().length) return false
      jobs.frozen = why
      return true
    },
    unfreeze: () => {
      jobs.frozen = null
    },
    relaunch: () => {
      app.relaunch()
      app.quit()
    }
  })
  registerPhoneIpc({
    phone,
    window: () => mainWindow,
    fixtures: FIXTURES,
    openExternal: (url) => shell.openExternal(url)
  })
  // File access (Phase 12a): your approved folders, read-only, PC only. In
  // fixtures mode the sample folders live outside AppData (no system folders
  // to keep out there, and no folder of yours is ever picked).
  const fileFolders: { store?: FolderStore } = {}
  const fileGuard = new FileGuard({
    dataDir,
    systemDirs: layout ? [] : systemFolders(process.env),
    folders: () => fileFolders.store?.list() ?? []
  })
  const folderStore = new FolderStore(
    join(dataDir, FILE_ACCESS_FILE),
    [dataDir],
    fileGuard,
    Date.now,
    // The AI never reads a folder in OneDrive (Phase 12b; none in fixtures mode).
    layout ? [] : oneDriveFolders(process.env)
  )
  fileFolders.store = folderStore
  await folderStore.load()
  const accessLog = new AccessLog(join(dataDir, FILE_ACCESS_LOG), [dataDir])
  void accessLog.trim()
  const fileExplorer = new FileExplorer({
    guard: fileGuard,
    folders: folderStore,
    log: accessLog,
    render: thumbWorker.render,
    attach: (bytes, name, documents) =>
      attachResult(uploads, settings.value.edits.removeLocation, name, () =>
        uploads.add(bytes, name, documents)
      ),
    showInFolder: (p) => shell.showItemInFolder(p),
    chatTitle: (id) => db.sessions.get(id)?.title
  })
  fileAccess.folders = folderStore
  fileAccess.explorer = fileExplorer
  registerFilesIpc({
    explorer: fileExplorer,
    previews: filePreviews,
    window: () => mainWindow,
    fixtures: FIXTURES
  })

  const send = (channel: string, value: unknown): void => {
    const w = mainWindow
    if (!w || w.isDestroyed()) return
    w.webContents.send(channel, toRenderer(value))
  }
  ffmpeg.onChange(() => send('ffmpeg:changed', null))
  // This window only (nothing of the access log ever goes to the phone).
  accessLog.onChange(() => send('files:logChanged', null))
  batchNotify = (jobId) => send('batch:changed', { jobId })
  trashChanged = () => send('sessions:changed', null)
  batch.start()
  convert.onChange((j) => send('convert:changed', j))
  gallery.onChange(() => {
    send('gallery:changed', null)
    phone.notify('gallery')
  })
  // The window hears whenever the models state changes, so its controls never stay "busy".
  registry.onChange(() => {
    send('models:changed', { models: modelsState(registry), connection: models.lastConnection() })
    phone.notify('models')
  })
  chat.onChange((c) => {
    send('chat:changed', c)
    phone.chatChanged(c)
  })
  chat.onPartial((p) => {
    send('chat:partial', p)
    phone.partial(p)
  })
  chat.onSessions(() => {
    send('sessions:changed', null)
    phone.notify('sessions')
    // A chat waiting for an OK while a phone is connected: the PC's taskbar
    // button flashes (only the PC can OK most things).
    const waiting = phone.activityChanged(chat.activities())
    const w = mainWindow
    if (waiting.length && phone.anyConnected() && w && !w.isDestroyed() && !w.isFocused())
      w.flashFrame(true)
  })
  images.onChange(() => {
    send('sessions:changed', null)
    phone.notify('sessions')
  })
  phone.on('changed', () => send('phone:changed', null))

  // The models list (free) refreshes in the background when a key is saved.
  if (secrets.has('api')) void models.refresh()
  if (secrets.has('api', GEMINI_ID)) void geminiModels.refresh()
  if (secrets.has('api', ANTHROPIC_ID)) void anthropicModels.refresh()
  // A provider's key in use changed (added, switched, removed): its models
  // list is for the old key, so it's dropped and read again with the new one.
  secrets.onChange((provider) => {
    if (provider === openai.info.id) {
      models.clear()
      if (secrets.has('api')) void models.refresh()
    } else if (provider === gemini.info.id) gemini.keyChanged()
    else if (provider === anthropic.info.id) anthropic.keyChanged()
    else compat.get(provider)?.changed()
  })
  // Paid jobs that were under way when the app closed carry on; images waiting
  // for the library folder move there when it's back.
  void chat
    .recover()
    .catch((err: unknown) => log.warn(`Recovering jobs: ${(err as Error).message}`))
  void images.retryPending().catch(() => undefined)

  // While a clip is being made, closing the window or quitting asks first.
  const videoQuit = new VideoQuitGuard(
    () => chat.videoBusy(),
    async (message) => {
      const opts = {
        type: 'warning' as const,
        buttons: ['Quit anyway', 'Keep the app open'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        message
      }
      const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
      const r = w ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts)
      return r.response === 0
    },
    () => app.quit()
  )

  // The first quit request runs the steps below; others while they run (the
  // last window closing, a second start) wait for them (app-windows.ts).
  app.on('before-quit', (e) => {
    // A clip being made is lost if the app quits (Phase 9b): it asks first.
    if (!quitGate.quitting && !videoQuit.allow()) {
      e.preventDefault()
      return
    }
    if (!quitGate.beforeQuit(e)) return
    // Nothing new is sent from this moment (before the phone or anything else closes).
    chat.beginClose()
    stopRetention()
    // At most QUIT_LIMIT_MS (quit.ts); file writes under way finish first.
    void quitApp({
      hide: () => {
        for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.hide()
      },
      run: async () => {
        // Conversions are stopped at once (ffmpeg killed, their folders
        // removed), alongside the phone's shutdown: removing the serve rule
        // can take longer than the whole quit may (review of PR #20), and a
        // forced exit must never leave ffmpeg running. Nothing half-made is
        // kept, and convert-tmp is swept at the next start anyway.
        const conversions = convert.close().catch(() => undefined)
        // Stop serving the phone first (and remove the app's own serve rule).
        await phone.shutdown().catch(() => undefined)
        await conversions
        await chat.close().catch(() => undefined)
        await printSave.close()
        images.stop()
        thumbWorker.close()
        svgRender.close()
        svgTest.close()
        await Promise.all([
          settings.flush(),
          secrets.flush(),
          models.flush(),
          efforts.flush(),
          optionMemory.flush(),
          db.flush(),
          trash.flush(),
          endpoints.flush(),
          // File access (Phase 12a): only a change not saved yet (a removal
          // whose save failed); nothing changed, nothing is written.
          folderStore.flush()
        ]).catch(() => undefined)
        await fake?.close().catch(() => undefined)
        await fakeco?.close().catch(() => undefined)
        await fakeGemini?.close().catch(() => undefined)
        await fakeAnthropic?.close().catch(() => undefined)
        await fakeCompat?.close().catch(() => undefined)
      },
      closeWrites,
      warn: (m) => log.warn(m),
      exit: (forced) => {
        // The log's last lines, briefly (the disk may be what's stuck).
        void Promise.race([
          log.flush().catch(() => undefined),
          new Promise((res) => setTimeout(res, 1_000))
        ]).then(() => {
          quitGate.leave()
          if (forced) app.exit(0)
          else app.quit()
        })
      }
    })
  })

  nativeTheme.themeSource = settings.value.theme
  createWindow()
  // Phone access comes back on if it was on when the app closed.
  void phone
    .autoStart()
    .catch((err: unknown) => log.warn(`Phone access: ${(err as Error).message}`))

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
        spellcheck: false,
        devTools: !app.isPackaged
      }
    })
    mainWindow = win
    // Closing the window while a clip is being made asks first (it quits the app).
    win.on('close', (e) => {
      if (!quitGate.quitting && !videoQuit.allow()) e.preventDefault()
    })
    // This window is the app: once it closes, the hidden thumbnail and SVG
    // windows close too and the app quits (neither may keep it running).
    tieToMainWindow(
      win,
      [thumbWorker, svgRender, svgTest],
      () => app.quit(),
      (m) => log.warn(m)
    )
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
