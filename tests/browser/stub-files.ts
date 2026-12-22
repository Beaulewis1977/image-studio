// The browser tests' file access (Phase 12a): approved folders and their
// files in memory, no disk, no network. A listing or a preview can be held
// (race-free tests): while `listHold` / `previewHold` is set, the call waits
// there (after it's logged) until the test lets it through.

import type { AttachResult, StudioApi } from '../../src/shared/api'
import {
  REFUSED,
  type AccessLogEntry,
  type EntryKind,
  type FileEntry,
  type FilePreview,
  type FolderInfo,
  type FolderResult,
  type SearchHit
} from '../../src/shared/files'

export type StubNode =
  | { kind: 'folder'; modified: number; children: Record<string, StubNode> }
  | {
      kind: Exclude<EntryKind, 'folder'>
      modified: number
      size: number
      /** A text file's text. */
      text?: string
      /** An image's size (over 40 MP: a large image). */
      image?: { width: number; height: number }
      pdf?: boolean
      onlineOnly?: boolean
    }

export interface StubFolder extends FolderInfo {
  tree: Record<string, StubNode>
}

export interface FilesStubState {
  folders: StubFolder[]
  log: AccessLogEntry[]
  /** Who hears that the access log changed (a test calls them). */
  logListeners: (() => void)[]
  /** What the next Add folder… gives: a folder (approved), a refusal, or null (cancelled). */
  nextApprove: { name: string; path: string } | { refuse: string } | null
  /** While set, listFolder waits here (after it's logged). */
  listHold: (() => void)[] | null
  /** While set, previewFile waits here (after it's logged). */
  previewHold: (() => void)[] | null
  /** Names hidden in every listing (keys and credentials). */
  hidden: number
  /** Every attach finds the file changed since its preview (the SHA-256 differs). */
  changed: boolean
  /** A removal's save fails (it stays removed; it could come back after a restart). */
  removeUnsaved?: boolean
  /** A large image's preview picture: bytes that don't show (it never loads). */
  brokenLargePicture?: boolean
  /** Turning "The AI may read" on fails to save (it stays off). */
  aiSaveFails?: boolean
}

/** A 1×1 PNG (every image's preview and thumbnail in the stub). */
const PIXEL = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  ),
  (c) => c.charCodeAt(0)
)

const T = Date.UTC(2026, 11, 10)
const file = (size: number, more: Partial<Extract<StubNode, { size: number }>> = {}): StubNode => ({
  kind: 'file',
  modified: T,
  size,
  ...more
})

/** Two sample folders, as fixtures mode has them. */
export function sampleFolders(): StubFolder[] {
  return [
    {
      id: 'a1b2c3d4e5f60718',
      name: 'Art',
      path: 'C:\\Users\\alex\\Pictures\\Art',
      addedAt: T,
      state: 'ok',
      ai: false,
      tree: {
        'fox.png': file(412_000, { image: { width: 1600, height: 1200 } }),
        'big 8k.png': file(48_000_000, { image: { width: 7680, height: 7680 } }),
        'cloud photo.jpg': file(2_400_000, {
          image: { width: 4000, height: 3000 },
          onlineOnly: true
        }),
        'notes.md': file(120, { text: '# Card ideas\n\n- A fox at dawn\n- A heron\n' }),
        'Old cards.lnk': { kind: 'shortcut', modified: T, size: 1200 },
        Shared: { kind: 'link', modified: T, size: 0 },
        'readme.heic': file(900_000),
        Cards: {
          kind: 'folder',
          modified: T,
          children: { 'card-1.png': file(300_000, { image: { width: 1630, height: 2220 } }) }
        }
      }
    },
    {
      id: '0f1e2d3c4b5a6978',
      name: 'Notes',
      path: 'C:\\Users\\alex\\Documents\\Notes',
      addedAt: T + 1,
      state: 'ok',
      ai: false,
      tree: {
        'todo.txt': file(40, { text: 'Print the fox card\nOrder paper\n' }),
        'recipes.csv': file(60, { text: 'id,title\nRS-1,Soup\n' }),
        'data.json': file(18, { text: '{"cards": 3}' }),
        'brief.pdf': file(204_800, { pdf: true })
      }
    }
  ]
}

export function newFilesStub(withFolders: boolean): FilesStubState {
  return {
    folders: withFolders ? sampleFolders() : [],
    log: [],
    logListeners: [],
    nextApprove: null,
    listHold: null,
    previewHold: null,
    hidden: 0,
    changed: false
  }
}

/** A fake SHA-256 for a file (64 hex), from where it is. */
export function stubSha(folderId: string, names: string[]): string {
  let h = 0
  for (const c of [folderId, ...names].join('/')) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return h.toString(16).padStart(8, '0').repeat(8)
}

const info = (f: StubFolder): FolderInfo => ({
  id: f.id,
  name: f.name,
  path: f.path,
  addedAt: f.addedAt,
  state: f.state,
  ...(f.problem ? { problem: f.problem } : {}),
  ai: f.ai,
  ...(f.aiNote ? { aiNote: f.aiNote } : {})
})

export function filesApi(
  s: FilesStubState,
  log: (name: string, ...args: unknown[]) => void,
  attach: { image: (name: string) => AttachResult; doc: (name: string) => AttachResult }
): Pick<
  StudioApi,
  | 'fileFolders'
  | 'approveFolder'
  | 'removeFolder'
  | 'setFolderAi'
  | 'listFolder'
  | 'searchFiles'
  | 'fileThumb'
  | 'previewFile'
  | 'attachFromFolder'
  | 'showFileInFolder'
  | 'fileAccessLog'
  | 'clearFileAccessLog'
  | 'onFileAccessLogChanged'
> {
  const folder = (id: string): StubFolder | undefined => s.folders.find((f) => f.id === id)
  const refused = (code: keyof typeof REFUSED) => ({
    ok: false as const,
    code,
    error: REFUSED[code]
  })
  /** The node at `names` (null: not there). */
  const nodeAt = (f: StubFolder, names: string[]): StubNode | null => {
    let kids: Record<string, StubNode> = f.tree
    let node: StubNode | null = null
    for (const n of names) {
      node = kids[n] ?? null
      if (!node) return null
      kids = node.kind === 'folder' ? node.children : {}
    }
    return node ?? { kind: 'folder', modified: T, children: f.tree }
  }
  const entry = (name: string, n: StubNode): FileEntry => ({
    name,
    kind: n.kind,
    size: n.kind === 'folder' ? 0 : n.size,
    modified: n.modified,
    ...(n.kind !== 'folder' && n.onlineOnly ? { onlineOnly: true } : {})
  })
  const add = (f: StubFolder): FolderResult => {
    s.folders.push(f)
    s.log.push({
      t: Date.now(),
      by: 'you',
      action: 'approve',
      folderId: f.id,
      folder: f.name,
      path: f.path
    })
    return { ok: true, folder: info(f) }
  }

  return {
    fileFolders: async () => {
      log('fileFolders')
      return s.folders.map(info)
    },
    approveFolder: async () => {
      log('approveFolder')
      const next = s.nextApprove
      s.nextApprove = null
      if (!next) return null
      if ('refuse' in next) return { ok: false, code: 'system', error: next.refuse }
      const id = (Date.now().toString(16) + 'abcdef0123456789').slice(0, 16)
      return add({
        id,
        name: next.name,
        path: next.path,
        addedAt: Date.now(),
        state: 'ok',
        ai: false,
        tree: {}
      })
    },
    removeFolder: async (id) => {
      log('removeFolder', id)
      const f = folder(id)
      if (!f) return refused('not-approved')
      s.folders = s.folders.filter((x) => x.id !== id)
      s.log.push({
        t: Date.now(),
        by: 'you',
        action: 'remove',
        folderId: id,
        folder: f.name,
        path: f.path
      })
      return { ok: true, folder: { id, name: f.name }, saved: !s.removeUnsaved }
    },
    setFolderAi: async (id, on) => {
      log('setFolderAi', id, on)
      const f = folder(id)
      if (!f) return refused('not-approved')
      if (on && s.aiSaveFails)
        return {
          ok: false,
          code: 'failed',
          error: 'It couldn’t be saved, so it stays off. Try again.'
        }
      f.ai = on
      s.log.push({
        t: Date.now(),
        by: 'you',
        action: on ? 'ai-on' : 'ai-off',
        folderId: id,
        folder: f.name
      })
      return { ok: true, folder: info(f), saved: true }
    },
    listFolder: async (id, names) => {
      log('listFolder', id, names)
      if (s.listHold) await new Promise<void>((r) => s.listHold!.push(r))
      const f = folder(id)
      if (!f) return refused('not-approved')
      if (f.state !== 'ok') return { ok: false, code: f.state, error: f.problem ?? REFUSED.paused }
      const n = nodeAt(f, names)
      if (!n) return refused('not-found')
      if (n.kind !== 'folder') return refused('not-a-folder')
      return {
        ok: true,
        listing: {
          folderId: id,
          names,
          entries: Object.entries(n.children).map(([k, v]) => entry(k, v)),
          hidden: s.hidden,
          truncated: false
        }
      }
    },
    searchFiles: async (id, names, query) => {
      log('searchFiles', id, names, query)
      const f = folder(id)
      if (!f) return refused('not-approved')
      const hits: SearchHit[] = []
      const walk = (kids: Record<string, StubNode>, at: string[]): void => {
        for (const [k, v] of Object.entries(kids)) {
          if (k.toLowerCase().includes(query.trim().toLowerCase()) && query.trim())
            hits.push({
              names: [...at, k],
              kind: v.kind,
              size: entry(k, v).size,
              modified: v.modified
            })
          if (v.kind === 'folder') walk(v.children, [...at, k])
        }
      }
      const start = nodeAt(f, names)
      if (start?.kind === 'folder') walk(start.children, names)
      return { ok: true, result: { hits, stopped: false } }
    },
    fileThumb: async (id, names, size, force) => {
      log('fileThumb', id, names, size, force ?? false)
      const f = folder(id)
      const n = f && nodeAt(f, names)
      if (!n || n.kind !== 'file' || !n.image || (n.onlineOnly && !force)) return null
      return PIXEL
    },
    previewFile: async (id, names, force) => {
      log('previewFile', id, names, force ?? false)
      if (s.previewHold) await new Promise<void>((r) => s.previewHold!.push(r))
      const f = folder(id)
      if (!f) return refused('not-approved')
      const n = nodeAt(f, names)
      if (!n || n.kind === 'folder') return refused('not-found')
      if (n.kind === 'shortcut') return refused('shortcut')
      if (n.kind === 'link') return refused('link')
      const sha256 = stubSha(id, names)
      let preview: FilePreview
      if (n.onlineOnly && !force) preview = { kind: 'online', size: n.size }
      else if (n.image)
        preview =
          n.image.width * n.image.height > 40_000_000
            ? {
                kind: 'large',
                thumb: s.brokenLargePicture ? Uint8Array.of(1, 2, 3) : PIXEL,
                mime: 'image/png',
                ...n.image,
                size: n.size,
                sha256
              }
            : { kind: 'image', bytes: PIXEL, mime: 'image/png', ...n.image, size: n.size, sha256 }
      else if (n.text !== undefined)
        preview = {
          kind: 'text',
          text: n.text,
          cut: false,
          chars: n.text.length,
          size: n.size,
          sha256
        }
      else if (n.pdf) preview = { kind: 'pdf', size: n.size, sha256 }
      else preview = { kind: 'none', size: n.size, why: 'No preview for this kind of file.' }
      if (preview.kind !== 'none' && preview.kind !== 'online')
        s.log.push({
          t: Date.now(),
          by: 'you',
          action: 'preview',
          folderId: id,
          folder: f.name,
          names
        })
      return { ok: true, preview }
    },
    attachFromFolder: async (id, names, sha256, sessionId) => {
      log('attachFromFolder', id, names, sha256, sessionId)
      const name = names.at(-1) ?? 'file'
      const f = folder(id)
      if (!f) return { ok: false, name, error: REFUSED['not-approved'] }
      if (s.changed || sha256 !== stubSha(id, names))
        return { ok: false, name, error: REFUSED.mismatch }
      const n = nodeAt(f, names)
      if (!n || n.kind !== 'file') return { ok: false, name, error: REFUSED['not-found'] }
      s.log.push({
        t: Date.now(),
        by: 'you',
        action: 'attach',
        folderId: id,
        folder: f.name,
        names,
        sha256
      })
      return n.image ? attach.image(name) : attach.doc(name)
    },
    showFileInFolder: async (id, names) => {
      log('showFileInFolder', id, names)
      return folder(id) ? { ok: true } : refused('not-approved')
    },
    fileAccessLog: async (filter) => {
      log('fileAccessLog', filter)
      return [...s.log]
        .reverse()
        .filter((e) => !filter?.folderId || e.folderId === filter.folderId)
        .filter((e) => !filter?.refusedOnly || e.action === 'refused')
        .filter((e) => !filter?.aiOnly || e.by === 'ai')
    },
    clearFileAccessLog: async () => {
      log('clearFileAccessLog')
      s.log = []
    },
    onFileAccessLogChanged: (cb) => {
      s.logListeners.push(cb)
      return () => {
        s.logListeners = s.logListeners.filter((l) => l !== cb)
      }
    }
  }
}
