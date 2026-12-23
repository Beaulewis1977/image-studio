// What the renderer can ask the main process for: the preload script exposes
// exactly this object as `window.studio`. Keys never cross this boundary:
// only their masked form does. Only the common provider types appear here.

import type { PrintSize } from './print'
import type { PriceTable } from './pricing'
import type { DocFacts } from './documents'
import type { FileCardContent } from './file-tools'
import type {
  AccessLogEntry,
  FilePreview,
  FileResult,
  FolderInfo,
  FolderListing,
  FolderResult,
  SearchResult
} from './files'
import type { Endpoint, EndpointModelsResult, EndpointPatch } from './endpoints'
import type {
  ChatChange,
  Draft,
  Estimate,
  ImageAction,
  KeepInfo,
  KeepOutcome,
  Message,
  PartialPreview,
  SearchHit,
  SendOptions,
  SendOptionsPatch,
  SessionActivity,
  SessionView
} from './chat'
import type {
  Project,
  StylePreset,
  Session,
  RecipePreset,
  TrashItem,
  DeletePreview,
  DeleteResult,
  Asset,
  Collection
} from './entities'
import type {
  FileState,
  GalleryQuery,
  GalleryResult,
  PackedGalleryResult,
  ImageHit,
  ExportOptions,
  ExportPreview,
  ExportResult,
  ImportScan,
  LocateCheck,
  LocateResult,
  RenameEffect,
  RenameResult
} from './gallery'
import type { CopyChange, ImageFacts, LineageTree } from './edits'
import type { Catalog, ErrorInfo, ModelKind, ModelRef, ProviderId } from './providers/types'
import type { BudgetLine, CreditState, Range } from './billing'
import type { CreditSettings } from './types'
import type { ActivityEntry, PairingInfo, PhoneSettings, PhoneStatus } from './phone'
import type { FfmpegStatus } from './ffmpeg'
import type { SkillInfo, SkillInput, SkillsList } from './skills'
import type { ConvertJob, Recipe } from './recipe'
import type {
  BatchJob,
  BatchJobSettings,
  CheckView,
  ChunkPlan,
  ChunkRequest,
  ChunkView,
  ColumnMap,
  CsvPick,
  ImportResult,
  JobSummary,
  PromptPreview,
  RowFilter,
  RowsPage,
  ThumbPage
} from './batch'
import type {
  AppInfo,
  AppSettings,
  ConnectionResult,
  KeyKind,
  KeyStatus,
  StorageUsage,
  ThemePref
} from './types'

/** One image in the gallery's detail panel. */
export interface ImageDetail {
  asset: Asset
  file: FileState
  /** The chat it came from (`title` null: the chat is in the Trash). */
  session?: { id: string; title: string | null; messageId: string | null }
  project?: { id: string; name: string }
  collections: { id: string; name: string }[]
  /** Images made from it (edits, variations…). */
  children: number
}

/** A change to images' records (favorites, ratings, tags, collections). Files aren't touched. */
export interface ImagePatch {
  favorite?: boolean
  /** 1–5, or null to clear. */
  rating?: number | null
  setTags?: string[]
  addTags?: string[]
  removeTags?: string[]
  addCollections?: string[]
  removeCollections?: string[]
}

export interface ModelsState {
  catalog: Catalog | null
  /** The last refresh failed (the catalog shown is the cached one, if any). */
  error?: { kind: string; title: string; message: string }
  refreshing: boolean
}

/** Notes about a provider for Settings (e.g. "2.6 isn't in the chat image tool yet; next check …"). */
export interface ProviderNote {
  provider: string
  title: string
  detail: string
  checkedAt?: number
  nextCheck?: number
}

/** When each provider's capability map and prices were checked, with their sources. */
export interface ProviderDates {
  provider: string
  label: string
  capabilities?: string
  prices: string
  sources: string[]
}

/**
 * An image (or, Phase 11, a text file or PDF) you attached: its copy in the
 * app's data folder, or why it couldn't be attached.
 */
export type AttachResult =
  | {
      ok: true
      asset: Asset
      facts: ImageFacts
      /** A copy without location, made because "Remove location before sending" is on. */
      noLocation?: Asset
      doc?: undefined
    }
  | { ok: true; asset: Asset; doc: DocFacts; facts?: undefined; noLocation?: undefined }
  | { ok: false; name: string; error: string }

/** What a project's page can change (anything left out stays as it is; '' clears a text). */
export type ProjectPatch = Partial<
  Pick<
    Project,
    'name' | 'description' | 'color' | 'icon' | 'instructions' | 'defaults' | 'references'
  >
>

/** One UTC day of OpenAI's Costs API. */
export interface CostBucket {
  start: number
  end: number
  usd: number
}

export interface CostsFetch {
  fetchedAt: number
  from: number
  projectId: string | null
  buckets: CostBucket[]
}

export interface CostsStatus {
  /** An Admin key is saved. */
  available: boolean
  /** Org-wide (the credit's), and Image Studio's project when set. */
  org: CostsFetch | null
  project: CostsFetch | null
  /** The last read failed (what's shown is older). */
  error: ErrorInfo | null
  refreshing: boolean
}

/**
 * A reply you stopped that the app still checks at its provider at every
 * start: its cancel isn't confirmed, or images it finished aren't saved yet
 * (Billing → Still being checked).
 */
export interface PendingCheck {
  jobId: string
  sessionId: string
  sessionTitle: string
  /** The chat is gone (or in the Trash). */
  gone?: boolean
  provider: string
  model: string
  /** When it was sent. */
  at: number
  /** What it held, on the day it was sent only (USD). */
  heldUsd: number
  why: 'cancel' | 'images'
  /** Old enough (7 days) to be marked resolved. */
  canResolve: boolean
}

/** The Billing page's numbers (main process: src/main/billing-summary.ts). */
export interface BillingSummary {
  now: number
  timeZone: string
  month: Range
  totals: {
    month: number
    /** Today against the daily cap (video left out: it has its own budget). */
    today: number
    /** Today's video, its own line (Phase 9b): spent, and held by clips under way. */
    todayVideo: { spent: number; reserved: number }
    byProvider: Record<string, number>
    /** `unsplit`: rows from before 0.5.0 (no split by kind). */
    byCategory: { chat: number; image: number; video: number; unsplit: number }
    /**
     * Requests this month with usage that had no price set, per provider
     * (1.9.0): not counted in any total or budget. Shown only.
     */
    unpriced?: Record<string, number>
  }
  /** This month, day by day (to today). */
  days: { day: string; usd: number }[]
  /** The last 12 months (YYYY-MM). */
  months: { month: string; usd: number }[]
  /** The chats that spent most this month (batch jobs aren't chats: they're in `batchJobs`). */
  topSessions: { id: string; title: string; projectId: string | null; usd: number; gone: boolean }[]
  /**
   * Batch spend this month, per job (1.8.1): every job with spend, most first
   * (never cut short). `state`: in the Trash, removed from it (Empty Trash),
   * or no record of it at all.
   */
  batchJobs: {
    id: string
    name: string
    usd: number
    state: 'shown' | 'trashed' | 'removed' | 'gone'
  }[]
  topProjects: { id: string | null; name: string; usd: number }[]
  credits: {
    provider: string
    label: string
    credit: CreditSettings
    /** uncertainUsd: other apps' spend on the renewal's UTC day, counted in, that may be from before it. */
    state: CreditState & { source: 'app' | 'outside'; uncertainUsd?: number }
  }[]
  budgets: BudgetLine[]
  warnAt: number[]
  costs: CostsStatus | null
  /** OpenAI's number for Image Studio's own project this budget period (when set). */
  projectReported: number | null
  /** Image Studio's own record for OpenAI over the same days. */
  projectLocal: number | null
  /** The first UTC day both count from. */
  projectSince: number | null
}

/** A preset as the window makes or changes it. */
export interface PresetInput {
  id?: string
  name: string
  projectId: string | null
  text: string
  position: 'before' | 'after'
  options?: StylePreset['options']
  /** Phase 14b. */
  references?: StylePreset['references']
  /**
   * Phase 14c: its template. Left out: the stored one stays (a save never
   * drops what it didn't change); null: removed.
   */
  template?: StylePreset['template'] | null
}

/** What a backup would hold (Settings → Data). */
export interface BackupSizeInfo {
  files: number
  bytes: number
  libraryFiles: number
  libraryBytes: number
  libraryTooBig: boolean
}

export interface BackupDone {
  /** The file's name (where you saved it). */
  name: string
  files: number
  bytes: number
}

export interface BackupChoice {
  token: string
  name: string
  manifest: {
    appVersion: string
    createdAt: number
    files: number
    bytes: number
    libraryFiles: number
    libraryBytes: number
  }
}

export interface StudioApi {
  getInfo(): Promise<AppInfo>
  getSettings(): Promise<AppSettings>
  /** Merge and save; resolves to what was saved. Rejects (nothing saved) when invalid. */
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  setTheme(pref: ThemePref, resolved: 'light' | 'dark'): Promise<void>
  /**
   * Let go of decoded pictures the window no longer shows (Chromium keeps every
   * thumbnail it has drawn until the window closes). Synchronous, cheap.
   */
  releaseImageMemory(): void

  keyStatus(): Promise<KeyStatus>
  /**
   * OpenAI: `api` adds a key (Key 1, Key 2…) and uses it; `admin` saves the
   * Admin key (replacing the one saved). Rejects when Windows can't encrypt it.
   */
  setKey(kind: KeyKind, key: string): Promise<KeyStatus>
  /** OpenAI: removes the key in use, or the Admin key. The renderer asks before calling this. */
  removeKey(kind: KeyKind): Promise<KeyStatus>
  /** Encrypt and save a named key for a provider, and use it. */
  addKey(provider: ProviderId, name: string, key: string): Promise<KeyStatus>
  /** Use another of a provider's saved keys. */
  useKey(provider: ProviderId, id: string): Promise<KeyStatus>
  renameKey(provider: ProviderId, id: string, name: string): Promise<KeyStatus>
  /** Remove a saved key from this PC. The renderer asks before calling this. */
  deleteKey(provider: ProviderId, id: string): Promise<KeyStatus>
  /** The provider's models list with its key in use (OpenAI when no provider is given). */
  testConnection(provider?: ProviderId): Promise<ConnectionResult>
  lastConnection(provider?: ProviderId): Promise<ConnectionResult | null>

  /** Your custom OpenAI-compatible endpoints (Phase 10a; PC only). */
  endpoints(): Promise<Endpoint[]>
  /** Add one (its address is checked: HTTPS, or http://localhost; never a built-in provider's). */
  addEndpoint(input: { name: string; base: string }): Promise<Endpoint>
  updateEndpoint(id: string, patch: EndpointPatch): Promise<Endpoint>
  /** Remove one: its host is blocked at once and its keys deleted. The renderer asks first. */
  removeEndpoint(id: string): Promise<Endpoint[]>
  /** Read its models list (free: GET /models). */
  endpointModels(id: string): Promise<EndpointModelsResult>

  /** Every provider with a key, and their models (common types). */
  models(): Promise<ModelsState>
  refreshModels(): Promise<ModelsState>
  providerNotes(): Promise<ProviderNote[]>
  providerDates(): Promise<ProviderDates[]>
  /** You picked a model in a picker (it goes to the top of Recent). */
  pickedModel(kind: ModelKind, ref: ModelRef): Promise<void>
  setFavorite(ref: ModelRef, on: boolean): Promise<AppSettings>

  listProjects(): Promise<Project[]>
  renameProject(id: string, name: string): Promise<Project>
  pinProject(id: string, pinned: boolean): Promise<Project>
  archiveProject(id: string, archived: boolean): Promise<Project>
  /** A new project (first in the sidebar). */
  createProject(name: string, patch?: ProjectPatch): Promise<Project>
  /** Change a project's details, instructions, defaults or reference images. */
  updateProject(id: string, patch: ProjectPatch): Promise<Project>
  /** The sidebar order of projects (these first, in this order). */
  reorderProjects(ids: string[]): Promise<void>
  /** Move a project and its chats (and its presets) to the Trash; images aren't touched. */
  trashProject(id: string): Promise<TrashItem>
  /** The Billing page's numbers. */
  billingSummary(): Promise<BillingSummary>
  /** OpenAI's Costs API numbers (Admin key), as last read. */
  costsStatus(): Promise<CostsStatus>
  /** Read OpenAI's Costs API again (Admin key only). */
  refreshCosts(): Promise<CostsStatus>
  /**
   * The credit balance OpenAI's billing page shows now: Image Studio counts
   * from it until the credit renews (no Admin key needed). Turns the credit on.
   */
  matchBalance(usd: number): Promise<AppSettings>
  /** Replies you stopped that are still checked at their provider at every start. */
  // ─── Back up and import (Settings → Data, Phase 8; the PC only) ───
  backupSize(): Promise<BackupSizeInfo>
  /** Windows' Save dialog, then the backup (null: cancelled). */
  createBackup(includeLibrary: boolean): Promise<BackupDone | null>
  /** Windows' Open dialog; the backup's manifest to confirm (null: cancelled). */
  chooseBackup(): Promise<BackupChoice | null>
  /** Import the backup picked last (its token): the app restarts to finish. */
  importBackup(token: string): Promise<{ keepAs: string }>
  /** Each provider's bundled price table (Phase 8; your prices are in Settings). */
  priceTables(): Promise<PriceTable[]>
  pendingChecks(): Promise<PendingCheck[]>
  /**
   * Stop checking one (only after 7 days): no more read-backs or cancels;
   * its record is kept. Asks first in the UI.
   */
  resolvePendingCheck(jobId: string): Promise<void>
  listPresets(): Promise<StylePreset[]>
  /** Make a preset (no id) or change one. */
  savePreset(p: PresetInput): Promise<StylePreset>
  /** Settings → Style presets → Add starter presets (Phase 14b): only names not in use. */
  addStarterPresets(): Promise<{ added: string[]; skipped: string[] }>
  /** Move a preset to the Trash. */
  trashPreset(id: string): Promise<TrashItem>
  /** Settings → Skills (Phase 14a): every skill, built-in and yours (your files read again). */
  listSkills(): Promise<SkillsList>
  /** Save one of your skills: a new one, or an edit (its name stays). */
  saveSkill(s: SkillInput, mode: 'new' | 'edit'): Promise<SkillInfo>
  setSkillEnabled(name: string, on: boolean): Promise<void>
  /** Copy a skill as yours (`<name>-mine`); a built-in is turned off. */
  duplicateSkill(name: string): Promise<SkillInfo>
  /** Move one of your skills to the Trash (built-ins can't be deleted). */
  trashSkill(name: string): Promise<TrashItem>
  /** A text "What was sent" points to, by its SHA-256 (null when it isn't kept). */
  sentText(sha256: string): Promise<string | null>
  /** Settings → Chat model → Preview instructions: what a new chat (in this project) would be sent now. */
  previewInstructions(projectId: string | null): Promise<string>
  listSessions(): Promise<Session[]>
  /** Which sessions are working, waiting for you, or just finished. */
  sessionActivity(): Promise<Record<string, SessionActivity>>

  createSession(projectId?: string | null): Promise<Session>
  renameSession(id: string, title: string): Promise<Session>
  pinSession(id: string, pinned: boolean): Promise<Session>
  archiveSession(id: string, archived: boolean): Promise<Session>
  moveSession(id: string, projectId: string | null): Promise<Session>
  /**
   * Copy a session: up to `messageId` (branch), or all of it (null:
   * duplicate). `before`: only what came before that message (branching
   * from your own message, whose text goes back in the composer).
   */
  branchSession(id: string, messageId: string | null, before?: boolean): Promise<Session>
  /** The session's own model and option choices. */
  /** Change a chat's own choices: `patch` is merged over them (only what changed is saved). */
  setSessionOptions(id: string, patch: SendOptionsPatch): Promise<Session>
  /** Move a session to the Trash (anything running in it stops first). */
  trashSession(id: string): Promise<TrashItem>
  searchSessions(query: string): Promise<SearchHit[]>

  openChat(sessionId: string): Promise<SessionView>
  /** The options a new message starts with (session → global defaults). */
  sendDefaults(sessionId: string | null): Promise<SendOptions>
  estimate(sessionId: string | null, draft: Draft): Promise<Estimate>
  send(sessionId: string, draft: Draft): Promise<Message>
  stop(sessionId: string): Promise<void>
  /** Stop waiting for a video (its card's Stop; Phase 9b). False: no clip is under way there. */
  stopClip(sessionId: string, messageId: string, key: string): Promise<boolean>
  /**
   * A masked edit's image: keep everything outside the mask (Phase 14c; PC
   * only, free; independent of its chat). `already`: a kept version was there
   * (none made again). Null: the app is closing.
   */
  keepOutsideMask(assetId: string): Promise<KeepOutcome | null>
  /** A card's image: whether it's a masked edit's result, and its kept version (from the gallery). */
  keepInfo(assetId: string): Promise<KeepInfo>
  stopAndSendNow(sessionId: string, messageId: string): Promise<void>
  editQueued(sessionId: string, messageId: string, text: string): Promise<void>
  removeQueued(sessionId: string, messageId: string): Promise<void>
  resumeQueue(sessionId: string): Promise<void>
  /**
   * Your answer to "needs your OK" (a waiting message, or `key`: a tool call
   * in a reply). `card`: the id of the card it was given on (1.10.2): an OK
   * for any other card isn't counted.
   */
  confirm(
    sessionId: string,
    messageId: string,
    key: string | null,
    ok: boolean,
    card?: string
  ): Promise<void>
  retry(sessionId: string, messageId: string): Promise<void>
  /** "Retry anyway" (`card`: as for confirm). */
  confirmRetry(sessionId: string, messageId: string, ok: boolean, card?: string): Promise<void>
  markSeen(sessionId: string): Promise<void>

  getAsset(id: string): Promise<Asset | null>
  /** Pick images to attach (a file dialog). Each is copied into the app's data folder; your files are only read. */
  /** Pick images (or, with 'files', text files and PDFs to discuss: Phase 11) to attach. */
  /** `left`: how many more files this message has room for (of its 10). */
  attachFiles(kind?: 'images' | 'files', left?: number): Promise<AttachResult[]>
  /**
   * Attach a pasted or dropped image, as its bytes (the window never hands
   * the main process a path to read: only the file dialog does).
   */
  attachBytes(bytes: Uint8Array, name?: string): Promise<AttachResult>
  /** A copy without location data (null: it had none). */
  noLocationCopy(assetId: string): Promise<AttachResult | null>
  /** Save a copy made in the window (a PNG copy, or a smaller one), checked first. */
  addImageCopy(assetId: string, bytes: Uint8Array, changes: CopyChange[]): Promise<AttachResult>
  /** Save a mask or markup layer for an image (checked: PNG, transparency, same size). */
  saveLayer(kind: 'mask' | 'markup', assetId: string, bytes: Uint8Array): Promise<Asset>
  /** An image's bytes (for the mask editor and copies made in the window). */
  imageBytes(assetId: string): Promise<Uint8Array>
  /** The estimate for an image card action (Variations, Regenerate, Remove background), with the composer's options. */
  estimateImageAction(
    sessionId: string,
    base: SendOptions,
    action: ImageAction,
    o?: {
      count?: number
      note?: string
      /** Copies you OK'd for its inputs, with a layer scaled to match. */
      copies?: { assetId: string; copyId: string; maskId?: string; markupId?: string }[]
      /** You OK'd the image the app found as a built-in edit's source. */
      confirmInferred?: boolean
    }
  ): Promise<Estimate>
  /** Send an image card action as a Direct message (estimate, gate and daily cap as usual). */
  runImageAction(
    sessionId: string,
    base: SendOptions,
    action: ImageAction,
    o?: {
      count?: number
      note?: string
      /** Copies you OK'd for its inputs, with a layer scaled to match. */
      copies?: { assetId: string; copyId: string; maskId?: string; markupId?: string }[]
      /** You OK'd the image the app found as a built-in edit's source. */
      confirmInferred?: boolean
    }
  ): Promise<Message>
  /** The image's lineage: the tree it belongs to, and the path to it. */
  lineage(assetId: string): Promise<LineageTree | null>
  copyImage(assetId: string): Promise<void>
  /** An SVG's cleaned code, to read (View code; the PC only). `cut`: only its start. */
  svgCode(assetId: string): Promise<{ code: string; cut: boolean }>
  showImageInFolder(assetId: string): Promise<void>
  /** Save a copy elsewhere (a Save dialog). Resolves to where, or null if cancelled. */
  saveImageCopy(assetId: string): Promise<string | null>

  // ─── File access (Phase 12a): your approved folders, read-only, PC only ───
  // The window sends a folder's id and the names below it, never a path; the
  // main process's guard checks every call (src/main/files/guard.ts).
  /** The approved folders, each with where it stands now (the phone: none). */
  fileFolders(): Promise<FolderInfo[]>
  /** Approve a folder (the Windows folder picker). Null: cancelled. */
  approveFolder(): Promise<FolderResult | null>
  /** Remove an approval (your files stay as they are; the window asks first, no Undo). */
  removeFolder(
    folderId: string
  ): Promise<FileResult<{ folder: { id: string; name: string }; saved: boolean }>>
  /**
   * "The AI may read" on or off for an approved folder (Phase 12b). On counts
   * once it's saved; off at once (`saved: false`: it could come back on after
   * a restart).
   */
  setFolderAi(
    folderId: string,
    on: boolean
  ): Promise<FileResult<{ folder: FolderInfo; saved: boolean }>>
  /** One folder's entries (`names`: below the approved folder; [] for itself). */
  listFolder(folderId: string, names: string[]): Promise<FileResult<{ listing: FolderListing }>>
  /** Names containing `query`, in the folder and below (a newer search ends this one). */
  searchFiles(
    folderId: string,
    names: string[],
    query: string
  ): Promise<FileResult<{ result: SearchResult }>>
  /** A WebP thumbnail of an image file (null: none). `force`: an online-only file too. */
  fileThumb(
    folderId: string,
    names: string[],
    size: 256 | 512,
    force?: boolean
  ): Promise<Uint8Array | null>
  /** The preview pane's content. `force`: an online-only file too (it's downloaded). */
  previewFile(
    folderId: string,
    names: string[],
    force?: boolean
  ): Promise<FileResult<{ preview: FilePreview }>>
  /** Attach the previewed file (its SHA-256) as Attach images / Attach a file does. */
  attachFromFolder(
    folderId: string,
    names: string[],
    sha256: string,
    sessionId: string
  ): Promise<AttachResult>
  /** Select a file or folder in Explorer (never opens it). */
  showFileInFolder(folderId: string, names: string[]): Promise<FileResult<object>>
  /** The access log, newest first. */
  fileAccessLog(filter?: {
    folderId?: string
    refusedOnly?: boolean
    /** The AI's lines only (Phase 12b). */
    aiOnly?: boolean
    limit?: number
  }): Promise<AccessLogEntry[]>
  /** Empty the access log (the window asks first). */
  /**
   * A file card's content (Phase 12b): exactly what the AI's file tool would
   * send, while the card waits for your Send or Cancel (null: none now). PC only.
   */
  aiFilePreview(card: string): Promise<FileCardContent | null>
  clearFileAccessLog(): Promise<void>
  /** A line was added to the access log, or it was cleared (the PC's window only). */
  onFileAccessLogChanged(cb: () => void): () => void

  // ─── Gallery (Phase 4) ───
  /** Search and filter the gallery (from the records; no file is opened). */
  queryGallery(q: GalleryQuery): Promise<GalleryResult>
  /**
   * The same answer still packed in columns (the PC window's preload only):
   * the page unpacks it itself, so 20,000 cards don't cross the context
   * bridge as 20,000 objects (src/renderer/src/lib/api.ts).
   */
  queryGalleryPacked?(q: GalleryQuery): Promise<PackedGalleryResult>
  /** The command palette's image search. */
  searchImages(query: string): Promise<ImageHit[]>
  imageDetail(id: string): Promise<ImageDetail | null>
  /** Favorite, rate, tag or collect images. Resolves to how many changed. */
  updateImages(ids: string[], patch: ImagePatch): Promise<number>
  listTags(): Promise<{ tag: string; count: number }[]>
  /** Rename a tag on every image (into an existing one: they merge). */
  renameTag(from: string, to: string): Promise<number>
  /** Take a tag off every image. */
  removeTag(tag: string): Promise<number>
  /** Look at every gallery image's file (missing, or on a drive that isn't connected). Resolves to how many aren't there. */
  checkFiles(): Promise<number>
  checkFile(id: string): Promise<FileState>
  /** Empty the thumbnail cache (the app's own data; they're made again as needed). */
  clearThumbnails(): Promise<number>
  /** Move images to the Trash: one Trash item for all of them (restorable together or one by one). */
  trashImages(ids: string[]): Promise<TrashItem[]>
  /** Move a collection to the Trash (its record only: the images aren't touched). */
  trashCollection(id: string): Promise<TrashItem>
  /** Put one image back from the Trash (from inside a bulk item too). */
  restoreImage(id: string): Promise<{ restored: number; renamed: string[]; unavailable: string[] }>
  /** What renaming this image would do (its file too, or only its name in the app, and why). */
  renameEffect(id: string): Promise<RenameEffect>
  /** Rename an image, and its file (library folder only; never over another file). */
  renameImage(id: string, name: string): Promise<RenameResult>
  /** Choose a file for a missing image (a dialog). Nothing changes yet: resolves to what it is (null: cancelled). */
  locatePick(id: string): Promise<LocateCheck | null>
  /** Use the chosen file (inside the library: linked; outside: copied in, your file only read). */
  locate(id: string, token: string): Promise<LocateResult>
  /** Link others found in the same folder (only those you OK). Resolves to how many. */
  locateOthers(list: { id: string; token: string }[]): Promise<number>
  /** Image files in the library folder the app doesn't know (nothing is changed). */
  scanLibrary(): Promise<ImportScan>
  /** Add the files you chose from a scan (their ids), where they are. Resolves to how many. */
  importFiles(token: string, ids: string[]): Promise<number>
  /** What an export would write (the first images in full; nothing is written). */
  exportPreview(ids: string[], o: ExportOptions): Promise<ExportPreview>
  /** Choose a folder and write copies there (never over a file). null: cancelled. */
  exportImages(ids: string[], o: ExportOptions): Promise<ExportResult | null>
  /** Undo after removing a print size (Phase 14c): adds that one back to the list as it is now. */
  restorePrintSize(size: PrintSize): Promise<AppSettings>
  /** Save for print (Phase 14c): what it would do (nothing is written). */
  printPlan(ids: string[], print?: PrintSize): Promise<PrintItem[]>
  /** Pick the folder (starts in the last one for the first image's project): its token and the names taken there. */
  printFolder(ids: string[]): Promise<{ token: string; folder: string; taken: string[] } | null>
  /** Save into the picked folder; never over a file. */
  printSave(
    folderToken: string,
    ids: string[],
    o: { print?: PrintSize; keepBoth: boolean; cropOk: boolean }
  ): Promise<PrintSaveResult>
  /** Open a file just saved for print in Windows' default app, or show it in its folder. */
  printOpen(token: string): Promise<void>
  printShow(token: string): Promise<void>
  listCollections(): Promise<Collection[]>
  createCollection(name: string): Promise<Collection>
  renameCollection(id: string, name: string): Promise<Collection>
  reorderCollections(ids: string[]): Promise<Collection[]>

  listTrash(): Promise<TrashItem[]>
  /** `unavailable`: items whose file isn't reachable now (a disconnected drive); they stay in the Trash. */
  restoreFromTrash(
    ids: string[],
    /** Only these images from inside the items (the rest stay). */
    only?: string[]
  ): Promise<{ restored: number; renamed: string[]; unavailable: string[] }>
  /** Step one of a permanent delete: what it would remove, and a one-time token. */
  prepareDelete(ids: string[] | 'all'): Promise<DeletePreview>
  /** Step two: only with the token from prepareDelete (expires after 2 minutes). */
  deleteForever(token: string): Promise<DeleteResult>

  chooseLibraryFolder(): Promise<string | null>
  openFolder(which: 'library' | 'data' | 'logs'): Promise<void>
  storageUsage(): Promise<StorageUsage>

  openExternal(url: string): Promise<void>
  copyText(text: string): Promise<void>
  /**
   * Close the window the way its title-bar X does (Phase 9b): the page's own
   * window.close() comes here, so a clip being made still asks first.
   */
  closeWindow(): Promise<void>

  // ─── Phone & remote (Phase 6): the PC's window only, never on the phone's allow-list ───
  phoneStatus(): Promise<PhoneStatus>
  /** Read-only, Confirm on PC, push, ports. */
  phoneUpdate(patch: Partial<PhoneSettings>): Promise<PhoneStatus>
  /** Turn phone access on: the server on 127.0.0.1 and the app's own `tailscale serve` rule. */
  phoneStart(): Promise<PhoneStatus>
  /** Turn it off, and remove only the serve rule the app made. */
  phoneStop(): Promise<PhoneStatus>
  phoneRetryServe(): Promise<PhoneStatus>
  phonePair(): Promise<PairingInfo | { error: string }>
  phoneCancelPair(): Promise<void>
  phoneRevoke(id: string): Promise<void>
  phoneRename(id: string, name: string): Promise<void>
  phoneActivity(): Promise<ActivityEntry[]>
  /** A test message over the live connection; how many got it. */
  phoneSendTest(id?: string): Promise<number>
  phonePushOff(id: string): Promise<void>
  phonePushTest(id: string): Promise<number>
  /** For "Copy diagnostics": no tokens, codes, keys or e-mail. */
  phoneDiagnostics(): Promise<string>
  /** Shows the exact winget command and runs it only after your OK. */
  tailscaleInstall(): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>
  tailscaleLogin(): Promise<{ ok: boolean; opened?: boolean; app?: boolean; error?: string }>
  /** Only Tailscale's sign-in pages and the phone app stores. */
  phoneOpenLink(url: string): Promise<void>
  /** Phone access, pairing or the devices changed. */
  onPhoneChanged(cb: () => void): () => void

  // ─── ffmpeg (Phase 7): the PC's window only, never on the phone's allow-list ───
  ffmpegStatus(): Promise<FfmpegStatus>
  /** Run it once to check it (version, license, encoders). */
  ffmpegCheck(): Promise<FfmpegStatus>
  /** Download the pinned build (after the window showed what and asked). */
  ffmpegInstall(): Promise<FfmpegStatus>
  ffmpegCancel(): Promise<void>
  /** Pick an ffmpeg.exe you already have (null: cancelled). */
  ffmpegUseOwn(): Promise<FfmpegStatus | null>
  /** The app's download is deleted (its own folder only); your own is only forgotten. */
  ffmpegRemove(): Promise<FfmpegStatus>
  onFfmpegChanged(cb: () => void): () => void
  /** Convert on this PC (free): a checked recipe, never a command line. */
  convertStart(recipe: Recipe): Promise<ConvertJob>
  convertCancel(id: string): Promise<void>
  convertJobs(): Promise<ConvertJob[]>
  /** Convert / Edit's images, an older video's size and length read first (with ffmpeg). */
  convertPrepare(ids: string[]): Promise<Asset[]>
  /** A quick, small version (≤ 320 px, the first 3 s), never saved; `id` is the window's own, to stop it. */
  convertPreview(recipe: Recipe, id: string): Promise<{ bytes: Uint8Array; mime: string }>
  convertCancelPreview(id: string): Promise<void>
  /** "Add audio file…": you pick one (the PC's file dialog); a checked copy in the app's uploads, or null. */
  convertAddAudio(): Promise<Asset | null>
  /** Saved conversions (global). Delete moves one to the Trash. */
  convertPresets(): Promise<RecipePreset[]>
  saveConvertPreset(p: {
    id?: string
    name: string
    recipe: Omit<Recipe, 'inputs'>
  }): Promise<RecipePreset>
  trashConvertPreset(id: string): Promise<TrashItem>
  onConvertChanged(cb: (job: ConvertJob) => void): () => void

  /** The models state changed (a refresh started or ended, or a key changed). */
  onModelsChanged(
    cb: (s: { models: ModelsState; connection: ConnectionResult | null }) => void
  ): () => void
  /** An open chat changed (messages arriving, queue, status). */
  onChatChanged(cb: (c: ChatChange) => void): () => void
  /** A partial preview of an image being made (never saved). */
  onPartial(cb: (p: PartialPreview) => void): () => void
  /** The sessions list or the sessions' activity changed. */
  onSessionsChanged(cb: () => void): () => void
  /** Images, collections or the files' states changed (re-query the gallery). */
  onGalleryChanged(cb: () => void): () => void

  /** Windows' Back / Forward (mouse side buttons, keyboard Back key). */
  onNavigate(cb: (dir: 'back' | 'forward') => void): () => void

  // ─── Batch from spreadsheet (Phase 15): the PC only, never the phone ───
  batchJobs(): Promise<JobSummary[]>
  /** A new job: its folder inside the main folder (never an existing one). */
  batchCreate(name: string): Promise<BatchJob>
  /** Template, model, quality (until the first chunk) and WebP copies. */
  batchUpdate(id: string, patch: Partial<BatchJobSettings>): Promise<BatchJob>
  /** The style: a preset's text, copied into the job (null: none). */
  batchUsePreset(id: string, presetId: string | null): Promise<BatchJob>
  /** Pick a CSV (the PC's dialog) and read its header. */
  batchPickCsv(): Promise<CsvPick | null>
  batchImport(id: string, path: string, columns: ColumnMap): Promise<ImportResult>
  batchRows(id: string, filter: RowFilter, page: number): Promise<RowsPage>
  /** The exact requests for the first 3 recipes. */
  batchPreview(id: string): Promise<PromptPreview[]>
  batchPlan(id: string, req: ChunkRequest): Promise<ChunkPlan>
  /** Send a chunk you OK'd (the plan's token). */
  batchSend(id: string, req: ChunkRequest, token: string): Promise<ChunkView>
  /** Cancel at OpenAI (images already made are still charged). */
  batchCancel(id: string, chunkId: string): Promise<ChunkView>
  /** An unknown chunk you checked on OpenAI's site: its bound is no longer held. */
  batchResolve(id: string, chunkId: string): Promise<ChunkView>
  /** Set a stopped job aside: read-only for good; the other jobs send again. */
  batchSetAside(id: string): Promise<BatchJob>
  /** Move a job to the app's Trash (1.8.1): only with nothing open; nothing of it is moved or deleted. */
  batchTrash(id: string): Promise<TrashItem>
  batchChunks(id: string): Promise<ChunkView[]>
  batchThumbs(id: string, page: number): Promise<ThumbPage>
  batchOpenFolder(id: string): Promise<void>
  batchCheck(id: string): Promise<CheckView>
  /** Write results.csv again; resolves to a problem, or null. */
  batchWriteCsv(id: string): Promise<string | null>
  /** Settings → Batch: choose the main folder. */
  batchChooseFolder(): Promise<string | null>
  onBatchChanged(cb: (e: { jobId: string }) => void): () => void
}

/** Save for print (Phase 14c): what one image would get. */
export interface PrintItem {
  id: string
  name: string
  fileName: string
  from: { width: number; height: number }
  to: { width: number; height: number }
  ppi: number
  print?: string
  /** draw: an SVG, drawn at the print's own pixels (1.14.0). */
  how?: 'exact' | 'trim' | 'resize' | 'draw'
  factor?: number
  cut?: { x: number; y: number }
  crop?: boolean
  problem?: string
}

export interface PrintSaveResult {
  saved: { id: string; name: string; token: string }[]
  skipped: { name: string; why: string }[]
}
