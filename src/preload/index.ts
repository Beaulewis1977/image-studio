// The bridge between the window and the main process: exactly the StudioApi
// (src/shared/api.ts), as window.studio. The page gets no Node, no Electron,
// and no keys.

import { contextBridge, ipcRenderer, webFrame } from 'electron'
import type { StudioApi } from '@shared/api'
import { unpackGalleryResult, type PackedGalleryResult } from '@shared/gallery'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(channel, ...args) as Promise<T>

function subscribe<T>(
  channel: string,
  cb: (v: T) => void,
  valid: (v: unknown) => boolean = (v) => !!v && typeof v === 'object'
): () => void {
  const listener = (_e: unknown, v: unknown): void => {
    if (valid(v)) cb(v as T)
  }
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: StudioApi = {
  getInfo: () => invoke('app:info'),
  getSettings: () => invoke('settings:get'),
  updateSettings: (patch) => invoke('settings:update', patch),
  setTheme: (pref, resolved) => invoke('theme:set', pref, resolved),
  releaseImageMemory: () => webFrame.clearCache(),

  keyStatus: () => invoke('keys:status'),
  setKey: (kind, key) => invoke('keys:set', kind, key),
  removeKey: (kind) => invoke('keys:remove', kind),
  addKey: (provider, name, key) => invoke('keys:add', provider, name, key),
  useKey: (provider, id) => invoke('keys:use', provider, id),
  renameKey: (provider, id, name) => invoke('keys:rename', provider, id, name),
  deleteKey: (provider, id) => invoke('keys:delete', provider, id),
  testConnection: (provider) => invoke('providers:test', provider),
  lastConnection: (provider) => invoke('providers:lastConnection', provider),
  endpoints: () => invoke('endpoints:list'),
  addEndpoint: (input) => invoke('endpoints:add', input),
  updateEndpoint: (id, patch) => invoke('endpoints:update', id, patch),
  removeEndpoint: (id) => invoke('endpoints:remove', id),
  endpointModels: (id) => invoke('endpoints:models', id),

  models: () => invoke('models:get'),
  refreshModels: () => invoke('models:refresh'),
  providerNotes: () => invoke('providers:notes'),
  providerDates: () => invoke('providers:dates'),
  pickedModel: (kind, ref) => invoke('pickers:picked', kind, ref),
  setFavorite: (ref, on) => invoke('pickers:favorite', ref, on),

  listProjects: () => invoke('db:projects'),
  renameProject: (id, name) => invoke('projects:rename', id, name),
  pinProject: (id, pinned) => invoke('projects:pin', id, pinned),
  archiveProject: (id, archived) => invoke('projects:archive', id, archived),
  createProject: (name, patch) => invoke('projects:create', name, patch ?? {}),
  updateProject: (id, patch) => invoke('projects:update', id, patch),
  reorderProjects: (ids) => invoke('projects:reorder', ids),
  trashProject: (id) => invoke('projects:trash', id),
  billingSummary: () => invoke('billing:summary'),
  priceTables: () => invoke('billing:priceTables'),
  backupSize: () => invoke('backup:size'),
  createBackup: (includeLibrary) => invoke('backup:create', includeLibrary),
  chooseBackup: () => invoke('backup:chooseImport'),
  importBackup: (token) => invoke('backup:import', token),
  costsStatus: () => invoke('billing:costs'),
  refreshCosts: () => invoke('billing:refreshCosts'),
  matchBalance: (usd) => invoke('billing:matchBalance', usd),
  pendingChecks: () => invoke('billing:pendingChecks'),
  resolvePendingCheck: (jobId) => invoke('billing:resolvePendingCheck', jobId),
  listPresets: () => invoke('presets:list'),
  savePreset: (p) => invoke('presets:save', p),
  addStarterPresets: () => invoke('presets:starters'),
  trashPreset: (id) => invoke('presets:trash', id),
  listSkills: () => invoke('skills:list'),
  saveSkill: (s, mode) => invoke('skills:save', s, mode),
  setSkillEnabled: (name, on) => invoke('skills:enable', name, on),
  duplicateSkill: (name) => invoke('skills:duplicate', name),
  trashSkill: (name) => invoke('skills:trash', name),
  sentText: (sha) => invoke('sent:text', sha),
  previewInstructions: (projectId) => invoke('chat:previewInstructions', projectId),
  listSessions: () => invoke('db:sessions'),
  sessionActivity: () => invoke('sessions:activity'),

  createSession: (projectId) => invoke('sessions:create', projectId ?? null),
  renameSession: (id, title) => invoke('sessions:rename', id, title),
  pinSession: (id, pinned) => invoke('sessions:pin', id, pinned),
  archiveSession: (id, archived) => invoke('sessions:archive', id, archived),
  moveSession: (id, projectId) => invoke('sessions:move', id, projectId),
  branchSession: (id, messageId, before) => invoke('sessions:branch', id, messageId, before),
  setSessionOptions: (id, overrides) => invoke('sessions:options', id, overrides),
  trashSession: (id) => invoke('sessions:trash', id),
  searchSessions: (query) => invoke('sessions:search', query),

  openChat: (sessionId) => invoke('chat:open', sessionId),
  sendDefaults: (sessionId) => invoke('chat:defaults', sessionId),
  estimate: (sessionId, draft) => invoke('chat:estimate', sessionId, draft),
  send: (sessionId, draft) => invoke('chat:send', sessionId, draft),
  stop: (sessionId) => invoke('chat:stop', sessionId),
  stopClip: (sessionId, messageId, key) => invoke('chat:stopClip', sessionId, messageId, key),
  keepOutsideMask: (assetId) => invoke('chat:keepOutsideMask', assetId),
  keepInfo: (assetId) => invoke('chat:keepInfo', assetId),
  stopAndSendNow: (sessionId, messageId) => invoke('chat:stopAndSend', sessionId, messageId),
  editQueued: (sessionId, messageId, text) => invoke('chat:editQueued', sessionId, messageId, text),
  removeQueued: (sessionId, messageId) => invoke('chat:removeQueued', sessionId, messageId),
  resumeQueue: (sessionId) => invoke('chat:resumeQueue', sessionId),
  confirm: (sessionId, messageId, key, ok, card) =>
    invoke('chat:confirm', sessionId, messageId, key, ok, card),
  retry: (sessionId, messageId) => invoke('chat:retry', sessionId, messageId),
  confirmRetry: (sessionId, messageId, ok, card) =>
    invoke('chat:confirmRetry', sessionId, messageId, ok, card),
  markSeen: (sessionId) => invoke('chat:seen', sessionId),

  getAsset: (id) => invoke('assets:get', id),
  attachFiles: (kind?: 'images' | 'files', left?: number) => invoke('attach:pick', kind, left),
  attachBytes: (bytes, name) => invoke('attach:bytes', bytes, name),
  noLocationCopy: (id) => invoke('attach:noLocation', id),
  addImageCopy: (id, bytes, changes) => invoke('attach:copy', id, bytes, changes),
  saveLayer: (kind, id, bytes) => invoke('attach:layer', kind, id, bytes),
  imageBytes: (id) => invoke('assets:bytes', id),
  lineage: (id) => invoke('assets:lineage', id),
  estimateImageAction: (sid, base, action, o) =>
    invoke('chat:estimateAction', sid, base, action, o),
  runImageAction: (sid, base, action, o) => invoke('chat:runAction', sid, base, action, o),
  copyImage: (id) => invoke('assets:copy', id),
  svgCode: (id) => invoke('assets:svgCode', id),
  showImageInFolder: (id) => invoke('assets:show', id),
  saveImageCopy: (id) => invoke('assets:saveCopy', id),

  fileFolders: () => invoke('files:folders'),
  approveFolder: () => invoke('files:add'),
  removeFolder: (id) => invoke('files:remove', id),
  setFolderAi: (id, on) => invoke('files:setAi', id, on),
  listFolder: (id, names) => invoke('files:list', id, names),
  searchFiles: (id, names, query) => invoke('files:search', id, names, query),
  fileThumb: (id, names, size, force) => invoke('files:thumb', id, names, size, force),
  previewFile: (id, names, force) => invoke('files:preview', id, names, force),
  attachFromFolder: (id, names, sha256, sessionId) =>
    invoke('files:attach', id, names, sha256, sessionId),
  showFileInFolder: (id, names) => invoke('files:show', id, names),
  fileAccessLog: (filter) => invoke('files:log', filter),
  clearFileAccessLog: () => invoke('files:clearLog'),
  onFileAccessLogChanged: (cb) =>
    subscribe(
      'files:logChanged',
      () => cb(),
      () => true
    ),
  aiFilePreview: (card) => invoke('files:aiPreview', card),

  queryGallery: (q) => invoke<PackedGalleryResult>('gallery:query', q).then(unpackGalleryResult),
  queryGalleryPacked: (q) => invoke('gallery:query', q),
  searchImages: (query) => invoke('gallery:search', query),
  imageDetail: (id) => invoke('gallery:detail', id),
  updateImages: (ids, patch) => invoke('gallery:update', ids, patch),
  listTags: () => invoke('gallery:tags'),
  renameTag: (from, to) => invoke('gallery:renameTag', from, to),
  removeTag: (tag) => invoke('gallery:removeTag', tag),
  checkFiles: () => invoke('gallery:checkFiles'),
  checkFile: (id) => invoke('gallery:checkFile', id),
  clearThumbnails: () => invoke('thumbs:clear'),
  trashImages: (ids) => invoke('gallery:trash', ids),
  trashCollection: (id) => invoke('collections:trash', id),
  restoreImage: (id) => invoke('trash:restoreImage', id),
  renameEffect: (id) => invoke('gallery:renameEffect', id),
  renameImage: (id, name) => invoke('gallery:rename', id, name),
  locatePick: (id) => invoke('gallery:locatePick', id),
  locate: (id, token) => invoke('gallery:locate', id, token),
  locateOthers: (list) => invoke('gallery:locateOthers', list),
  scanLibrary: () => invoke('gallery:scanLibrary'),
  importFiles: (token, ids) => invoke('gallery:importFiles', token, ids),
  exportPreview: (ids, o) => invoke('gallery:exportPreview', ids, o),
  exportImages: (ids, o) => invoke('gallery:export', ids, o),
  restorePrintSize: (size) => invoke('print:restoreSize', size),
  printPlan: (ids, print) => invoke('print:plan', ids, print),
  printFolder: (ids) => invoke('print:folder', ids),
  printSave: (token, ids, o) => invoke('print:save', token, ids, o),
  printOpen: (token) => invoke('print:open', token),
  printShow: (token) => invoke('print:show', token),
  listCollections: () => invoke('collections:list'),
  createCollection: (name) => invoke('collections:create', name),
  renameCollection: (id, name) => invoke('collections:rename', id, name),
  reorderCollections: (ids) => invoke('collections:reorder', ids),

  listTrash: () => invoke('trash:list'),
  restoreFromTrash: (ids, only) => invoke('trash:restore', ids, only ?? null),
  prepareDelete: (ids) => invoke('trash:prepareDelete', ids),
  deleteForever: (token) => invoke('trash:deleteForever', token),

  chooseLibraryFolder: () => invoke('library:choose'),
  openFolder: (which) => invoke('folder:open', which),
  storageUsage: () => invoke('storage:usage'),

  openExternal: (url) => invoke('shell:openExternal', url),
  copyText: (text) => invoke('clipboard:write', text),
  closeWindow: () => invoke('window:close'),

  phoneStatus: () => invoke('phone:status'),
  phoneUpdate: (patch) => invoke('phone:update', patch),
  phoneStart: () => invoke('phone:start'),
  phoneStop: () => invoke('phone:stop'),
  phoneRetryServe: () => invoke('phone:retryServe'),
  phonePair: () => invoke('phone:pair'),
  phoneCancelPair: () => invoke('phone:cancelPair'),
  phoneRevoke: (id) => invoke('phone:revoke', id),
  phoneRename: (id, name) => invoke('phone:rename', id, name),
  phoneActivity: () => invoke('phone:activity'),
  phoneSendTest: (id) => invoke('phone:sendTest', id ?? null),
  phonePushOff: (id) => invoke('phone:pushOff', id),
  phonePushTest: (id) => invoke('phone:pushTest', id),
  phoneDiagnostics: () => invoke('phone:diagnostics'),
  tailscaleInstall: () => invoke('phone:tailscaleInstall'),
  tailscaleLogin: () => invoke('phone:tailscaleLogin'),
  phoneOpenLink: (url) => invoke('phone:openLink', url),

  onModelsChanged: (cb) => subscribe('models:changed', cb),
  onChatChanged: (cb) => subscribe('chat:changed', cb),
  onPartial: (cb) => subscribe('chat:partial', cb),
  onSessionsChanged: (cb) =>
    subscribe(
      'sessions:changed',
      () => cb(),
      () => true
    ),
  onGalleryChanged: (cb) =>
    subscribe(
      'gallery:changed',
      () => cb(),
      () => true
    ),
  onPhoneChanged: (cb) =>
    subscribe(
      'phone:changed',
      () => cb(),
      () => true
    ),
  ffmpegStatus: () => invoke('ffmpeg:status'),
  ffmpegCheck: () => invoke('ffmpeg:check'),
  ffmpegInstall: () => invoke('ffmpeg:install'),
  ffmpegCancel: () => invoke('ffmpeg:cancel'),
  ffmpegUseOwn: () => invoke('ffmpeg:useOwn'),
  ffmpegRemove: () => invoke('ffmpeg:remove'),
  onFfmpegChanged: (cb) =>
    subscribe(
      'ffmpeg:changed',
      () => cb(),
      () => true
    ),
  convertStart: (recipe) => invoke('convert:start', recipe),
  convertCancel: (id) => invoke('convert:cancel', id),
  convertJobs: () => invoke('convert:list'),
  convertPrepare: (ids) => invoke('convert:prepare', ids),
  convertPreview: (recipe, id) => invoke('convert:preview', recipe, id),
  convertCancelPreview: (id) => invoke('convert:cancelPreview', id),
  convertAddAudio: () => invoke('convert:addAudio'),
  convertPresets: () => invoke('convertPresets:list'),
  saveConvertPreset: (p) => invoke('convertPresets:save', p),
  trashConvertPreset: (id) => invoke('convertPresets:trash', id),
  onConvertChanged: (cb) => subscribe('convert:changed', cb),
  batchJobs: () => invoke('batch:jobs'),
  batchCreate: (name) => invoke('batch:create', name),
  batchUpdate: (id, patch) => invoke('batch:update', id, patch),
  batchUsePreset: (id, presetId) => invoke('batch:usePreset', id, presetId),
  batchPickCsv: () => invoke('batch:pickCsv'),
  batchImport: (id, path, columns) => invoke('batch:import', id, path, columns),
  batchRows: (id, filter, page) => invoke('batch:rows', id, filter, page),
  batchPreview: (id) => invoke('batch:preview', id),
  batchPlan: (id, req) => invoke('batch:plan', id, req),
  batchSend: (id, req, token) => invoke('batch:send', id, req, token),
  batchCancel: (id, chunkId) => invoke('batch:cancel', id, chunkId),
  batchResolve: (id, chunkId) => invoke('batch:resolve', id, chunkId),
  batchSetAside: (id) => invoke('batch:setAside', id),
  batchTrash: (id) => invoke('batch:trash', id),
  batchChunks: (id) => invoke('batch:chunks', id),
  batchThumbs: (id, page) => invoke('batch:thumbs', id, page),
  batchOpenFolder: (id) => invoke('batch:openFolder', id),
  batchCheck: (id) => invoke('batch:check', id),
  batchWriteCsv: (id) => invoke('batch:writeCsv', id),
  batchChooseFolder: () => invoke('batch:chooseFolder'),
  onBatchChanged: (cb) => subscribe('batch:changed', cb),
  onNavigate: (cb) =>
    subscribe<'back' | 'forward'>('app:navigate', cb, (d) => d === 'back' || d === 'forward')
}

contextBridge.exposeInMainWorld('studio', api)
