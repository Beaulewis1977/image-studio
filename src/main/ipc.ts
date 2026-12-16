// The IPC handlers behind window.studio (src/shared/api.ts). Every value from
// the renderer is checked here before it's used.

import { randomUUID } from 'node:crypto'
import { copyFile, readFile, stat, writeFile } from 'node:fs/promises'
import { safeSvgBytes } from './media/svg-safe'
import { FFMPEG_LINKS } from '@shared/ffmpeg-pin'
import { basename, extname, isAbsolute } from 'node:path'
import { clipboard, ClipboardItem, dialog, nativeImage, shell, type BrowserWindow } from 'electron'
import type {
  AttachResult,
  ModelsState,
  ProviderDates,
  ProviderNote,
  CostsStatus
} from '@shared/api'
import type { Asset } from '@shared/entities'
import type { CopyChange } from '@shared/edits'
import { copyAsPicture, libraryFile } from './gallery/open-copy'
import { UPSCALE_TARGETS } from '@shared/upscale'
import { pushRecent } from '@shared/picker'
import { restoreSize } from '@shared/print'
import { modelRef, printSizeSchema } from '@shared/settings-schema'
import { refKey, type ModelKind } from '@shared/providers/types'
import type { AppInfo, ConnectionResult, KeyKind, ThemePref } from '@shared/types'
import { providerSpending } from '@shared/types'
import type { ChatService } from './chat/service'
import { lineageTree } from './edits/lineage'
import { UploadError, type Attached, type AttachedDoc, type UploadStore } from './edits/uploads'
import { DOC_EXTENSIONS, MAX_FILES_PER_MESSAGE, tooManyFiles } from '@shared/documents'
import { isInside } from './core/safe-paths'
import {
  checkDraft,
  checkId,
  checkIds,
  checkKey,
  checkOverrides,
  checkPresetInput,
  checkProjectPatch,
  checkRef
} from './chat/validate'
import { log } from './core/logger'
import { externalAllowed } from './core/net-guard'
import { handle, originOf } from './ipc-guard'
import type { EndpointStore } from './services/endpoints'
import type { EndpointModelsResult } from '@shared/endpoints'
import type { ProviderRegistry } from './providers/registry'
import type { Database } from './services/db'
import { storageUsage } from './services/library'
import type { SecretsService } from './services/secrets'
import type { SettingsService } from './services/settings'
import type { TrashService } from './services/trash'
import type { SpendLedger } from './chat/spend'
import { billingSummary } from './billing-summary'
import { guardWrite } from './core/write-guard'
import type { SkillStore } from './skills/store'
import { nameProblem, type SkillInput } from '@shared/skills'

/** The providers' account parts (Settings → Providers & accounts), behind plain functions. */
export interface AccountDeps {
  /** The connection test (the provider's models list) for the key in use. */
  test: (provider: string) => Promise<ConnectionResult>
  last: (provider: string) => ConnectionResult | null
  notes: () => ProviderNote[]
  dates: () => ProviderDates[]
}

/** A provider's own spend numbers (OpenAI's Costs API with the Admin key), read-only. */
export interface CostsReader {
  status(): CostsStatus
  refresh(): Promise<CostsStatus>
  /** What was reported for one UTC day (for "Match my balance"). */
  reportedForDay(t: number): number | undefined
}

/** Your custom endpoints (Phase 10a): PC only (the phone's allow-list has none of these). */
export interface EndpointDeps {
  store: EndpointStore
  /** GET {base}/models (free): the model ids the endpoint lists. */
  models: (id: string) => Promise<EndpointModelsResult>
}

export interface IpcDeps {
  info: () => AppInfo
  fixtures: boolean
  dataDir: string
  logsDir: string
  libraryDir: () => string
  settings: SettingsService
  secrets: SecretsService
  account: AccountDeps
  endpoints: EndpointDeps
  registry: ProviderRegistry
  chat: ChatService
  db: Database
  uploads: UploadStore
  trash: TrashService
  /** Image skills (Phase 14a). */
  skills: SkillStore
  spend: SpendLedger
  costs: CostsReader
  /** Batch jobs (Phase 15), in the Trash or removed from it too (1.8.1): the Billing page's per-job batch spend. */
  batchJobs?: () => readonly { id: string; name: string; trashed?: unknown; removed?: unknown }[]
  window: () => BrowserWindow | undefined
  applyTheme: (pref: ThemePref, resolved: 'light' | 'dark') => void
}

/** The models state for the window: every provider, and the models of those with a key. */
export function modelsState(r: ProviderRegistry): ModelsState {
  const catalog = r.catalog()
  const errored = r.all().find((p) => p.modelsError())
  const error = errored?.modelsError()
  return {
    catalog,
    ...(error
      ? { error: { kind: String(error.kind), title: error.title, message: error.message } }
      : {}),
    refreshing: r.all().some((p) => p.refreshing())
  }
}

const THEMES: ThemePref[] = ['light', 'dark', 'system']
const KINDS: KeyKind[] = ['api', 'admin']
const MODEL_KINDS: ModelKind[] = ['chat', 'image', 'video']

function oneOf<T extends string>(v: unknown, list: readonly T[], name: string): T {
  if (typeof v !== 'string' || !list.includes(v as T)) throw new Error(`Invalid ${name}`)
  return v as T
}

function str(v: unknown, name: string, max = 10_000): string {
  if (typeof v !== 'string' || v.length > max) throw new Error(`Invalid ${name}`)
  return v
}

function skillName(v: unknown): string {
  if (typeof v !== 'string' || nameProblem(v)) throw new Error('Invalid skill')
  return v
}

function checkSkillInput(v: unknown): SkillInput {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const out: SkillInput = {
    name: str(o.name, 'name', 64),
    description: str(o.description, 'description', 1024),
    body: str(o.body, 'instructions', 20_000)
  }
  if (o.version !== undefined && o.version !== null && o.version !== '')
    out.version = str(o.version, 'version', 20)
  return out
}

function ids(v: unknown): string[] {
  if (
    !Array.isArray(v) ||
    v.length > 10_000 ||
    !v.every((x) => typeof x === 'string' && x.length < 200)
  )
    throw new Error('Invalid ids')
  return v as string[]
}

async function isFolder(p: string): Promise<boolean> {
  return stat(p).then(
    (s) => s.isDirectory(),
    () => false
  )
}

/** Bytes from the window (a pasted image, a copy, a layer): at most `max`. */
function bytesArg(v: unknown, max = 64 * 1024 * 1024): Uint8Array {
  if (!(v instanceof Uint8Array) || v.byteLength === 0 || v.byteLength > max)
    throw new Error('Invalid image data')
  return v
}

const COPY_CHANGES: CopyChange[] = ['no-location', 'png', 'smaller']

const optionalId = (v: unknown, name: string): string | null =>
  v === null || v === undefined ? null : checkId(v, name)

/** A provider this run of the app has (fake ones only when they're registered). */
function knownProvider(d: IpcDeps, v: unknown): string {
  if (typeof v !== 'string' || !d.registry.get(v) || d.endpoints.store.get(v)?.removed)
    throw new Error('Unknown provider')
  return v
}

/** One of your custom endpoints (not removed). */
function endpointId(d: IpcDeps, v: unknown): string {
  const e = typeof v === 'string' ? d.endpoints.store.get(v) : undefined
  if (!e || e.removed) throw new Error('That endpoint isn’t there any more.')
  return e.id
}

export function registerIpc(d: IpcDeps): void {
  handle('app:info', () => d.info())
  handle('settings:get', () => d.settings.value)
  handle('settings:update', async (_e, patch: unknown) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch))
      throw new Error('Invalid settings')
    // A library folder (a place the app writes to) must be an existing folder:
    // normally it comes from the folder picker; Undo after a reset puts one back.
    if (
      'library' in patch &&
      patch.library &&
      typeof patch.library === 'object' &&
      'folder' in patch.library
    ) {
      const folder = (patch.library as { folder?: unknown }).folder
      if (folder !== null && folder !== d.settings.value.library.folder) {
        if (d.fixtures) throw new Error('Fixtures mode keeps its own library folder.')
        if (typeof folder !== 'string' || !isAbsolute(folder) || !(await isFolder(folder)))
          throw new Error('Choose the library folder with “Change folder…”.')
      }
    }
    return d.settings.update(patch)
  })
  // Undo after removing a print size: one size added to the list as it is now.
  handle('print:restoreSize', (_e, v: unknown) => {
    const r = printSizeSchema.safeParse(v)
    if (!r.success) throw new Error('Invalid print size')
    const print = d.settings.value.print
    return d.settings.update({
      print: { ...print, sizes: restoreSize(print.sizes, r.data, () => randomUUID()) }
    })
  })
  handle('theme:set', (_e, pref: unknown, resolved: unknown) => {
    d.applyTheme(oneOf(pref, THEMES, 'theme'), oneOf(resolved, ['light', 'dark'] as const, 'theme'))
  })

  // Keys: the main process clears and reloads a provider's models list when
  // its key in use changes (SecretsService.onChange), wherever the change came from.
  handle('keys:status', () => d.secrets.status())
  handle('keys:set', async (_e, kind: unknown, key: unknown) =>
    d.secrets.set(oneOf(kind, KINDS, 'key kind'), str(key, 'key', 600))
  )
  handle('keys:remove', async (_e, kind: unknown) =>
    d.secrets.remove(oneOf(kind, KINDS, 'key kind'))
  )
  handle('keys:add', async (_e, provider: unknown, name: unknown, key: unknown) => {
    const p = knownProvider(d, provider)
    // A custom endpoint's key is saved for its base, and only ever sent there.
    const base = d.endpoints.store.get(p)?.base
    return d.secrets.add(p, str(name, 'key name', 200), str(key, 'key', 600), base)
  })
  handle('keys:use', async (_e, provider: unknown, id: unknown) =>
    d.secrets.use(knownProvider(d, provider), str(id, 'key id', 100))
  )
  handle('keys:rename', async (_e, provider: unknown, id: unknown, name: unknown) =>
    d.secrets.rename(knownProvider(d, provider), str(id, 'key id', 100), str(name, 'key name', 200))
  )
  handle('keys:delete', async (_e, provider: unknown, id: unknown) =>
    d.secrets.delete(knownProvider(d, provider), str(id, 'key id', 100))
  )
  handle('providers:test', (_e, provider: unknown) =>
    d.account.test(provider === undefined ? 'openai' : knownProvider(d, provider))
  )
  handle('providers:lastConnection', (_e, provider: unknown) =>
    d.account.last(provider === undefined ? 'openai' : knownProvider(d, provider))
  )
  // Custom endpoints (Phase 10a). Removing one blocks its host at once, then
  // deletes its keys (the window asks first).
  handle('endpoints:list', () => d.endpoints.store.list())
  handle('endpoints:add', (_e, input: unknown) =>
    d.endpoints.store.add((input ?? {}) as { name: unknown; base: unknown })
  )
  handle('endpoints:update', (_e, id: unknown, patch: unknown) =>
    d.endpoints.store.update(endpointId(d, id), patch)
  )
  handle('endpoints:remove', async (_e, id: unknown) => {
    const eid = endpointId(d, id)
    await d.endpoints.store.remove(eid)
    for (const k of d.secrets.status().providers[eid]?.keys ?? []) await d.secrets.delete(eid, k.id)
    return d.endpoints.store.list()
  })
  handle('endpoints:models', (_e, id: unknown) => d.endpoints.models(endpointId(d, id)))
  handle('models:get', (): ModelsState => modelsState(d.registry))
  handle('models:refresh', async () => {
    await Promise.all(
      d.registry
        .all()
        .filter((p) => p.hasKey())
        .map((p) => p.refreshModels().catch(() => undefined))
    )
    return modelsState(d.registry)
  })
  handle('providers:notes', () => d.account.notes())
  handle('providers:dates', () => d.account.dates())
  handle('pickers:picked', (_e, kind: unknown, ref: unknown) => {
    oneOf(kind, MODEL_KINDS, 'kind')
    const r = checkRef(ref)
    const p = d.settings.value.pickers
    d.settings.update({ pickers: { ...p, recent: pushRecent(p.recent, r) } })
  })
  handle('pickers:favorite', (_e, ref: unknown, on: unknown) => {
    const k = refKey(checkRef(ref))
    const p = d.settings.value.pickers
    const favorites =
      on === true
        ? [...p.favorites.filter((f) => f !== k), k].slice(-100)
        : p.favorites.filter((f) => f !== k)
    return d.settings.update({ pickers: { ...p, favorites } })
  })

  handle('db:projects', () => d.db.projects.list())
  handle('projects:rename', (_e, id: unknown, name: unknown) =>
    d.chat.renameProject(checkId(id, 'project'), str(name, 'name', 500))
  )
  handle('projects:pin', (_e, id: unknown, on: unknown) =>
    d.chat.setProjectPinned(checkId(id, 'project'), on === true)
  )
  handle('projects:archive', (_e, id: unknown, on: unknown) =>
    d.chat.setProjectArchived(checkId(id, 'project'), on === true)
  )
  handle('projects:create', (_e, name: unknown, patch: unknown) =>
    d.chat.createProject(str(name, 'name', 500), checkProjectPatch(patch))
  )
  handle('projects:update', (_e, id: unknown, patch: unknown) =>
    d.chat.updateProject(checkId(id, 'project'), checkProjectPatch(patch))
  )
  handle('projects:reorder', (_e, v: unknown) => d.chat.reorderProjects(checkIds(v, 'project')))
  handle('billing:summary', () =>
    billingSummary({
      ledger: d.spend,
      spending: d.settings.value.spending,
      sessions: d.db.sessions.list(),
      projects: d.db.projects.list(),
      costs: d.costs,
      now: Date.now(),
      batchJobs: d.batchJobs?.() ?? []
    })
  )
  // The bundled price tables (Settings shows your own prices beside them). PC only.
  handle('billing:priceTables', () => d.registry.bundledPrices())
  // PC only (not in the phone's allow-list).
  handle('billing:pendingChecks', () => d.chat.pendingChecks())
  handle('billing:resolvePendingCheck', (_e, id: unknown) =>
    d.chat.resolvePendingCheck(checkId(id, 'job'))
  )
  handle('billing:costs', () => d.costs.status())
  handle('billing:refreshCosts', () => d.costs.refresh())
  handle('billing:matchBalance', async (_e, v: unknown) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1_000_000)
      throw new Error('Enter the balance in dollars (0 or more).')
    // With an Admin key, OpenAI's number for today is read first, so the part
    // of today already in the balance isn't counted again.
    const fresh = d.costs.status().available ? await d.costs.refresh() : null
    const at = Date.now()
    const day = fresh?.org && !fresh.error ? d.costs.reportedForDay(at) : undefined
    const s = d.settings.value.spending
    const ps = providerSpending(s, 'openai')
    const balance = {
      usd: Math.round(v * 100) / 100,
      at,
      ...(day !== undefined ? { openaiDayUsd: day } : {})
    }
    return d.settings.update({
      spending: {
        ...s,
        providers: {
          ...s.providers,
          openai: { ...ps, credit: { ...ps.credit, enabled: true, balance } }
        }
      }
    })
  })
  handle('presets:list', () => d.db.presets.list())
  handle('presets:save', (_e, v: unknown) => d.chat.savePreset(checkPresetInput(v)))
  handle('presets:starters', () => d.chat.addStarterPresets())
  handle('presets:trash', (_e, id: unknown) => d.trash.trash('preset', checkId(id, 'preset')))
  // Settings → Skills (Phase 14a).
  handle('skills:list', async () => {
    await d.skills.load()
    return d.skills.list()
  })
  handle('skills:save', (_e, v: unknown, mode: unknown) =>
    d.skills.save(checkSkillInput(v), oneOf(mode, ['new', 'edit'] as const, 'mode'))
  )
  handle('skills:enable', (_e, name: unknown, on: unknown) => {
    if (typeof on !== 'boolean') throw new Error('Invalid value')
    d.skills.setEnabled(skillName(name), on)
  })
  handle('skills:duplicate', (_e, name: unknown) => d.skills.duplicate(skillName(name)))
  handle('skills:trash', (_e, name: unknown) => d.trash.trash('skill', skillName(name)))
  handle('sent:text', (_e, sha: unknown) => d.chat.texts.get(str(sha, 'text', 64)))
  handle('chat:previewInstructions', (_e, pid: unknown) =>
    d.chat.previewInstructions(pid === null ? null : checkId(pid, 'project'))
  )
  handle('projects:trash', async (_e, id: unknown) => {
    const pid = checkId(id, 'project')
    // Anything running in its chats stops first (as for a chat on its own).
    for (const s of d.db.sessions.list()) if (s.projectId === pid) await d.chat.stopAll(s.id)
    return d.trash.trash('project', pid)
  })
  handle('db:sessions', () => d.db.sessions.list())
  handle('sessions:activity', () => d.chat.activities())
  handle('sessions:create', (_e, projectId: unknown) =>
    d.chat.createSession(optionalId(projectId, 'project'))
  )
  handle('sessions:rename', (_e, id: unknown, title: unknown) =>
    d.chat.renameSession(checkId(id), str(title, 'title', 500))
  )
  handle('sessions:pin', (_e, id: unknown, on: unknown) =>
    d.chat.setPinned(checkId(id), on === true)
  )
  handle('sessions:archive', (_e, id: unknown, on: unknown) =>
    d.chat.setArchived(checkId(id), on === true)
  )
  handle('sessions:move', (_e, id: unknown, projectId: unknown) =>
    d.chat.moveSession(checkId(id), optionalId(projectId, 'project'))
  )
  handle('sessions:branch', (_e, id: unknown, messageId: unknown, before: unknown) =>
    d.chat.branchSession(checkId(id), optionalId(messageId, 'message'), before === true)
  )
  handle('sessions:options', (_e, id: unknown, o: unknown) =>
    d.chat.setOverrides(checkId(id), checkOverrides(o))
  )
  handle('sessions:trash', async (_e, id: unknown) => {
    const sid = checkId(id)
    await d.chat.stopAll(sid)
    return d.trash.trash('session', sid)
  })
  handle('sessions:search', (_e, q: unknown) => d.chat.search(str(q, 'query', 500)))

  handle('chat:open', (_e, sid: unknown) => d.chat.view(checkId(sid)))
  handle('chat:defaults', (_e, sid: unknown) => d.chat.defaults(optionalId(sid, 'session')))
  // From the phone (phone/rpc.ts), these carry its origin: the gate asks as
  // for the phone, and it can't OK what only the PC may.
  handle('chat:estimate', (e, sid: unknown, draft: unknown) =>
    d.chat.estimate(optionalId(sid, 'session'), checkDraft(draft), originOf(e))
  )
  handle('chat:send', (e, sid: unknown, draft: unknown) =>
    d.chat.send(checkId(sid), checkDraft(draft), originOf(e))
  )
  handle('chat:stop', (_e, sid: unknown) => d.chat.stop(checkId(sid)))
  // Stop a video (Phase 9b): its stream closes and it's over (it may still be charged).
  handle('chat:stopClip', (_e, sid: unknown, messageId: unknown, key: unknown) => {
    const k = checkKey(key)
    if (!k) throw new Error('Invalid item')
    return d.chat.stopClip(checkId(sid), checkId(messageId, 'message'), k)
  })
  // Keep outside the mask (Phase 14c): a masked edit's card button (PC only).
  handle('chat:keepOutsideMask', (_e, id: unknown) => d.chat.keepNow(checkId(id, 'image')))
  handle('chat:keepInfo', (_e, id: unknown) => d.chat.keepInfo(checkId(id, 'image')))
  handle('chat:stopAndSend', (_e, sid: unknown, mid: unknown) =>
    d.chat.stopAndSendNow(checkId(sid), checkId(mid, 'message'))
  )
  handle('chat:editQueued', (_e, sid: unknown, mid: unknown, text: unknown) =>
    d.chat.editQueued(checkId(sid), checkId(mid, 'message'), str(text, 'text', 100_000))
  )
  handle('chat:removeQueued', (_e, sid: unknown, mid: unknown) =>
    d.chat.removeQueued(checkId(sid), checkId(mid, 'message'))
  )
  handle('chat:resumeQueue', (_e, sid: unknown) => d.chat.resumeQueue(checkId(sid)))
  handle('chat:confirm', (e, sid: unknown, mid: unknown, key: unknown, ok: unknown) =>
    d.chat.confirm(checkId(sid), checkId(mid, 'message'), checkKey(key), ok === true, originOf(e))
  )
  handle('chat:retry', (e, sid: unknown, mid: unknown) =>
    d.chat.retry(checkId(sid), checkId(mid, 'message'), originOf(e))
  )
  handle('chat:confirmRetry', (e, sid: unknown, mid: unknown, ok: unknown) =>
    d.chat.confirmRetry(checkId(sid), checkId(mid, 'message'), ok === true, originOf(e))
  )
  handle('chat:seen', (_e, sid: unknown) => d.chat.markSeen(checkId(sid)))

  const asset = (id: unknown) => {
    const a = d.db.assets.get(checkId(id, 'image'))
    if (!a) throw new Error('That image isn’t there any more.')
    return a
  }
  handle('assets:get', (_e, id: unknown) => d.db.assets.get(checkId(id, 'image')) ?? null)

  // ─── Attachments (Phase 3): copies in the app's data folder; your files are only read ───
  const attached = async (
    name: string,
    get: () => Promise<Attached | AttachedDoc>
  ): Promise<AttachResult> => {
    try {
      const r = await get()
      // A text file or PDF to discuss (Phase 11).
      if ('doc' in r) return { ok: true, asset: r.asset, doc: r.doc }
      const { asset, facts } = r
      let noLocation: Asset | undefined
      if (facts.location && d.settings.value.edits.removeLocation)
        noLocation = (await d.uploads.withoutLocation(asset.id))?.asset
      return { ok: true, asset, facts, ...(noLocation ? { noLocation } : {}) }
    } catch (err) {
      const message = err instanceof UploadError ? err.message : 'The image couldn’t be attached.'
      if (!(err instanceof UploadError)) log.warn(`Attach failed: ${(err as Error)?.message}`)
      return { ok: false, name: basename(name), error: message }
    }
  }
  // Only paths the native file dialog returned (never one from the window).
  const fromPath = (p: string, documents: boolean): Promise<AttachResult> => {
    // Never the app's own data (keys, records).
    if (!isAbsolute(p) || isInside(p, d.dataDir))
      return Promise.resolve({
        ok: false,
        name: basename(p),
        error: 'That file can’t be attached.'
      })
    return attached(p, () => d.uploads.addFromPath(p, documents))
  }
  handle('attach:pick', async (_e, kind: unknown, left: unknown) => {
    const win = d.window()
    const files = kind === 'files'
    const opts = {
      title: files ? 'Attach files' : 'Attach images',
      properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
      filters: [
        files
          ? { name: 'Text files and PDFs', extensions: DOC_EXTENSIONS }
          : { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'heif'] }
      ]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled) return []
    // Files to discuss: a selection bigger than the message's room (of its 10,
    // counting those already attached) is refused before any is read. Images
    // keep the model's own limit.
    const room =
      typeof left === 'number' && Number.isInteger(left)
        ? Math.max(0, Math.min(left, MAX_FILES_PER_MESSAGE))
        : MAX_FILES_PER_MESSAGE
    const many = files ? tooManyFiles(r.filePaths.length, room) : null
    if (many) return [{ ok: false, name: `${r.filePaths.length} files`, error: many }]
    // "Attach images" takes images only (checked by their bytes).
    const out: AttachResult[] = []
    for (const p of r.filePaths) out.push(await fromPath(p, files))
    return out
  })
  // Pasted or dropped on the PC: images only (documents go through Attach a
  // file, the picker's safe open). The phone's uploads come here too, files included.
  // The phone's "Attach images" says so (kind 'images'): images only there too.
  handle('attach:bytes', (e, bytes: unknown, name: unknown, kind: unknown) => {
    const n = typeof name === 'string' ? name.slice(0, 200) : 'Pasted image'
    const documents = originOf(e) === 'phone' && kind !== 'images'
    return attached(n, () => d.uploads.add(bytesArg(bytes), n, documents))
  })
  handle('attach:noLocation', async (_e, id: unknown) => {
    const a = asset(id)
    try {
      const r = await d.uploads.withoutLocation(a.id)
      return r ? { ok: true, asset: r.asset, facts: r.facts } : null
    } catch (err) {
      return { ok: false, name: a.name, error: (err as Error).message }
    }
  })
  handle('attach:copy', async (_e, id: unknown, bytes: unknown, changes: unknown) => {
    const a = asset(id)
    if (
      !Array.isArray(changes) ||
      !changes.length ||
      !changes.every((c) => COPY_CHANGES.includes(c as CopyChange))
    )
      throw new Error('Invalid copy')
    const ch = [...new Set(changes as CopyChange[])]
    try {
      const r = await d.uploads.addCopy(
        a.id,
        bytesArg(bytes),
        ch,
        a.facts?.location ? ['Location'] : []
      )
      return { ok: true, asset: r.asset, facts: r.facts }
    } catch (err) {
      return { ok: false, name: a.name, error: (err as Error).message }
    }
  })
  handle('attach:layer', async (_e, kind: unknown, id: unknown, bytes: unknown) => {
    const k = oneOf(kind, ['mask', 'markup'] as const, 'layer')
    return d.uploads.saveLayer(k, asset(id).id, bytesArg(bytes))
  })
  handle('assets:bytes', async (_e, id: unknown) => {
    const a = asset(id)
    const b = await d.chat.imageBytes(a.id)
    if (!b) throw new Error('The image isn’t available.')
    return b
  })
  const actionArgs = (base: unknown, action: unknown, o: unknown) => {
    const { text: _t, ...b } = checkDraft({ ...(base as object), text: 'x' })
    void _t
    const a = action as { kind?: unknown; sourceId?: unknown } | null
    const kind = oneOf(
      a?.kind,
      ['variation', 'regenerate', 'background', 'upscale'] as const,
      'action'
    )
    const opts = (o ?? {}) as {
      target?: unknown
      count?: unknown
      note?: unknown
      copies?: unknown
      confirmInferred?: unknown
      imageModel?: unknown
    }
    return {
      base: b,
      action: { kind, sourceId: checkId(a?.sourceId, 'image') },
      o: {
        ...(opts.imageModel !== undefined ? { imageModel: modelRef.parse(opts.imageModel) } : {}),
        ...(opts.target !== undefined
          ? { target: oneOf(opts.target, UPSCALE_TARGETS, 'target') }
          : {}),
        ...(typeof opts.count === 'number' && Number.isInteger(opts.count)
          ? { count: Math.max(1, Math.min(10, opts.count)) }
          : {}),
        ...(typeof opts.note === 'string' ? { note: opts.note.slice(0, 2000) } : {}),
        ...(Array.isArray(opts.copies)
          ? {
              copies: opts.copies
                .slice(0, 16)
                .map(
                  (c: {
                    assetId?: unknown
                    copyId?: unknown
                    maskId?: unknown
                    markupId?: unknown
                  }) => ({
                    assetId: checkId(c?.assetId, 'image'),
                    copyId: checkId(c?.copyId, 'image'),
                    ...(c?.maskId !== undefined ? { maskId: checkId(c.maskId, 'image') } : {}),
                    ...(c?.markupId !== undefined ? { markupId: checkId(c.markupId, 'image') } : {})
                  })
                )
            }
          : {}),
        ...(opts.confirmInferred === true ? { confirmInferred: true } : {})
      }
    }
  }
  handle('chat:estimateAction', (e, sid: unknown, base: unknown, action: unknown, o: unknown) => {
    const x = actionArgs(base, action, o)
    return d.chat.estimateAction(checkId(sid, 'session'), x.base, x.action, x.o, originOf(e))
  })
  handle('chat:runAction', (e, sid: unknown, base: unknown, action: unknown, o: unknown) => {
    const x = actionArgs(base, action, o)
    return d.chat.runAction(checkId(sid, 'session'), x.base, x.action, x.o, originOf(e))
  })
  handle('assets:lineage', (_e, id: unknown) =>
    lineageTree(d.db.assets.list(), checkId(id, 'image'))
  )

  handle('assets:copy', (_e, id: unknown) =>
    copyAsPicture(asset(id), {
      decode: (path) => nativeImage.createFromPath(path),
      write: (png) =>
        clipboard.write([
          new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })
        ])
    })
  )
  // Open with Windows (1.10.0) and Show in folder: by id only, and only an
  // image or video file in its library folder, checked (libraryFile: round 1
  // of the 1.10.0 review; Show in folder had no check before).
  const roots = () => ({ dataDir: d.dataDir, library: d.libraryDir() })
  handle('assets:openFile', async (_e, id: unknown) => {
    const a = asset(id)
    // Fixtures mode shows fake paths only: nothing real is opened.
    if (d.fixtures) return
    const err = await shell.openPath(await libraryFile(a, roots(), 'open'))
    if (err) throw new Error(err)
  })
  handle('assets:show', async (_e, id: unknown) => {
    const a = asset(id)
    // Fixtures mode shows fake paths only: no real folder is opened.
    if (d.fixtures) return
    shell.showItemInFolder(await libraryFile(a, roots(), 'show'))
  })
  handle('assets:saveCopy', async (_e, id: unknown) => {
    const a = asset(id)
    if (d.fixtures) return null
    const win = d.window()
    const ext = extname(a.path).slice(1)
    const opts = {
      title: 'Save a copy',
      defaultPath: basename(a.path),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }]
    }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    // A copy only. Windows' Save dialog asks before replacing a file you picked.
    // An SVG goes out cleaned (no scripts, handlers or outside links).
    if (ext.toLowerCase() === 'svg') {
      const safe = safeSvgBytes(new Uint8Array(await readFile(a.path)))
      if (!safe) throw new Error('That SVG couldn’t be read.')
      await guardWrite(() => writeFile(r.filePath!, safe.bytes))
    } else await guardWrite(() => copyFile(a.path, r.filePath!))
    log.info('Saved a copy of an image')
    return r.filePath
  })

  handle('trash:list', () => d.trash.list())
  handle('trash:restore', (_e, v: unknown, only: unknown) =>
    d.trash.restore(ids(v), only === undefined || only === null ? undefined : ids(only))
  )
  handle('trash:prepareDelete', (_e, v: unknown) =>
    d.trash.prepareDelete(v === 'all' ? 'all' : ids(v))
  )
  handle('trash:deleteForever', (_e, token: unknown) =>
    d.trash.deleteForever(str(token, 'token', 100))
  )

  handle('library:choose', async () => {
    // Fixtures mode shows fake paths only: no real folder is picked there.
    if (d.fixtures) return null
    const win = d.window()
    const opts = {
      title: 'Choose the library folder',
      defaultPath: d.libraryDir(),
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    const folder = r.canceled ? undefined : r.filePaths[0]
    if (!folder) return null
    d.settings.update({ library: { ...d.settings.value.library, folder } })
    log.info('Library folder changed')
    return folder
  })
  handle('folder:open', async (_e, which: unknown) => {
    const w = oneOf(which, ['library', 'data', 'logs'] as const, 'folder')
    const path = w === 'library' ? d.libraryDir() : w === 'data' ? d.dataDir : d.logsDir
    const err = await shell.openPath(path)
    if (err) throw new Error(err)
  })
  handle('storage:usage', () => storageUsage(d.dataDir, d.libraryDir()))

  handle('shell:openExternal', async (_e, url: unknown) => {
    const u = str(url, 'url', 2000)
    if (!externalAllowed(u, d.registry.linkHosts()) && !FFMPEG_LINKS.includes(u))
      throw new Error('Only the providers’ own pages open from here.')
    await shell.openExternal(u)
  })
  handle('clipboard:write', async (_e, text: unknown) => {
    await clipboard.writeText(str(text, 'text', 100_000))
  })
  // The page's window.close(): closed like the X, so the window's close
  // event (the video quit question) runs first.
  handle('window:close', () => {
    const w = d.window()
    if (w && !w.isDestroyed()) w.close()
  })
}
