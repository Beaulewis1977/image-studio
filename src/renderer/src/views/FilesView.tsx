// The Files page (Phase 12a): your approved folders, read-only, on the PC
// only. The folders on the left; the open folder's entries (or a search's
// hits, by name) in the middle as a list or a grid; the selected file's
// preview and its actions on the right. Attaches go to the chat in the
// "Attach to" box (the chat you had open last, the one whose composer opened
// this page, or a new chat). Nothing here writes, renames, moves or deletes
// anything, and nothing opens a file in another program: the main process's
// guard checks every call (src/main/files/guard.ts).

import { useEffect, useMemo, useState } from 'react'
import {
  ChevronRight,
  FolderOpen,
  FolderLock,
  RefreshCw,
  Search,
  Settings2,
  Undo2
} from 'lucide-react'
import {
  MAX_LIST_ENTRIES,
  type FileResult,
  type FolderInfo,
  type FolderListing,
  type SearchResult
} from '@shared/files'
import { plural } from '@shared/format'
import { api } from '@/lib/api'
import {
  approveFolderFlow,
  forgetThumbs,
  NEW_CHAT,
  refreshFolders,
  samePath,
  showInFolder,
  sortItems,
  stateWords,
  useFilesView,
  useFoldersOnShow,
  type FileItem,
  type FilesSort
} from '@/lib/files'
import { openSettingsTarget } from '@/lib/settings-actions'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { FileList } from '@/components/files/FileList'
import { FilePreviewPane } from '@/components/files/FilePreviewPane'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Tooltip } from '@/components/ui/tooltip'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

const set = useFilesView.setState

/**
 * The chats attaches can go to: the newest few, not archived, and always the
 * chat that opened this page (its composer's From your folders), however old
 * or archived it is.
 */
function useTargets(): { id: string; title: string }[] {
  const sessions = useApp((s) => s.sessions)
  // Its own field: picking another chat in "Attach to" doesn't drop it.
  const opener = useFilesView((s) => s.opener)
  return useMemo(() => {
    const recent = sessions
      .filter((s) => !s.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 12)
    const from =
      opener && opener !== NEW_CHAT && !recent.some((s) => s.id === opener)
        ? sessions.find((s) => s.id === opener)
        : undefined
    return [...(from ? [from] : []), ...recent].map((s) => ({
      id: s.id,
      title: s.title || 'New chat'
    }))
  }, [sessions, opener])
}

function AttachTo() {
  const targets = useTargets()
  const target = useTarget()
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-muted-foreground">Attach to</span>
      <Select value={target} onValueChange={(t) => set({ target: t })}>
        <SelectTrigger aria-label="Attach to" className="h-8 w-56 text-xs" data-attach-to>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NEW_CHAT}>A new chat</SelectItem>
          {targets.map((t) => (
            <SelectItem key={t.id} value={t.id}>
              {t.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

/** The chat attaches go to now: the one picked, else the chat you had open last, else a new chat. */
function useTarget(): string {
  const picked = useFilesView((s) => s.target)
  const lastChat = useApp((s) => s.sessionId)
  const targets = useTargets()
  const known = (id: string | null): id is string => !!id && targets.some((t) => t.id === id)
  if (picked === NEW_CHAT || known(picked)) return picked
  return known(lastChat) ? lastChat : NEW_CHAT
}

function FolderRail({
  folders,
  current,
  onPick
}: {
  folders: FolderInfo[]
  current: string | null
  onPick: (f: FolderInfo) => void
}) {
  return (
    <nav
      aria-label="Approved folders"
      className="flex w-56 min-w-[136px] shrink flex-col gap-0.5 border-r border-border p-2"
    >
      {folders.map((f) => (
        <button
          key={f.id}
          type="button"
          onClick={() => onPick(f)}
          className={cn(
            'flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]',
            f.id === current ? 'bg-accent-soft font-medium' : 'hover:bg-secondary/60'
          )}
          aria-current={f.id === current ? 'true' : undefined}
          title={`${f.path}${f.state === 'ok' ? '' : ` (${stateWords(f)})`}`}
          data-rail-folder={f.id}
        >
          <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{f.name}</span>
          {f.state !== 'ok' && (
            <span
              className={cn(
                'size-2 rounded-full',
                f.state === 'paused' ? 'bg-warning' : 'bg-subtle-foreground'
              )}
              aria-label={stateWords(f)}
              role="img"
            />
          )}
        </button>
      ))}
      <div className="mt-auto space-y-1 pt-3 [&>button]:h-auto [&>button]:min-h-8 [&>button]:py-1.5 [&>button]:text-left [&>button]:whitespace-normal">
        <Button
          size="sm"
          variant="ghost"
          className="w-full justify-start"
          onClick={() => void approveFolderFlow()}
        >
          <FolderLock /> Approve a folder…
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="w-full justify-start"
          onClick={() => openSettingsTarget('files.folders')}
        >
          <Settings2 /> Settings → File access
        </Button>
      </div>
    </nav>
  )
}

function Empty() {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center"
      data-files-view
      data-files-empty
    >
      <FolderLock className="size-8 text-muted-foreground" aria-hidden />
      <div className="text-[15px] font-medium">Browse your folders here</div>
      <p className="max-w-md text-[13px] text-muted-foreground">
        Approve a folder to see its images and text files here and attach them to a chat. Read-only:
        the app never writes, renames, moves or deletes anything in it.
      </p>
      <Button size="sm" onClick={() => void approveFolderFlow()}>
        Approve a folder…
      </Button>
    </div>
  )
}

export function FilesView() {
  const folders = useFoldersOnShow()
  const v = useFilesView()
  const target = useTarget()
  const [turn, setTurn] = useState(0)
  const folder = folders?.find((f) => f.id === v.folderId) ?? null
  // The folder you had open was removed (here or in Settings): say so, show nothing of it.
  const gone = !!v.folderId && !!folders && !folder

  // No folder chosen yet: the first one.
  useEffect(() => {
    if (folders?.length && !v.folderId) set({ folderId: folders[0].id, names: [], selected: null })
  }, [folders, v.folderId])
  useEffect(() => {
    if (gone && v.folderId) forgetThumbs(v.folderId)
  }, [gone, v.folderId])

  // The open folder's entries.
  const listKey = folder ? [folder.id, ...v.names, turn].join('\u0000') : ''
  const [listed, setListed] = useState<{
    key: string
    r: FileResult<{ listing: FolderListing }>
  } | null>(null)
  useEffect(() => {
    if (!folder) return
    let live = true
    void api.listFolder(folder.id, v.names).then(
      (r) => {
        if (!live) return
        setListed({ key: listKey, r })
        if (!r.ok) void refreshFolders()
      },
      () => undefined
    )
    return () => {
      live = false
    }
    // listKey holds the folder and the names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey])

  // A search by name (in the open folder and below), a moment after you stop typing.
  const q = v.query.trim()
  const searchKey = folder && q ? [folder.id, ...v.names, q, turn].join('\u0000') : ''
  const [found, setFound] = useState<{
    key: string
    r: FileResult<{ result: SearchResult }>
  } | null>(null)
  useEffect(() => {
    if (!folder || !q) return
    let live = true
    const t = window.setTimeout(() => {
      void api.searchFiles(folder.id, v.names, q).then(
        (r) => live && setFound({ key: searchKey, r }),
        () => undefined
      )
    }, 250)
    return () => {
      live = false
      window.clearTimeout(t)
    }
    // searchKey holds the folder, the names and the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchKey])

  const listing = listed?.key === listKey ? listed.r : null
  const search = q ? (found?.key === searchKey ? found.r : null) : null
  const items: FileItem[] = useMemo(() => {
    if (q) {
      if (!search?.ok) return []
      return sortItems(
        search.result.hits.map((h) => ({
          path: h.names,
          name: h.names.at(-1) ?? '',
          kind: h.kind,
          size: h.size,
          modified: h.modified,
          ...(h.onlineOnly ? { onlineOnly: true } : {}),
          where: h.names.slice(v.names.length, -1).join(' › ') || undefined
        })),
        v.sort
      )
    }
    if (!listing?.ok) return []
    return sortItems(
      listing.listing.entries.map((e) => ({ ...e, path: [...v.names, e.name] })),
      v.sort
    )
  }, [q, search, listing, v.names, v.sort])
  const selected = items.find((i) => samePath(i.path, v.selected)) ?? null

  if (folders === null) return <div className="h-full bg-background" />
  if (!folders.length && !gone) return <Empty />

  const openFolder = (i: FileItem): void => {
    if (i.kind !== 'folder') return
    set({ names: i.path, selected: null, query: '' })
  }
  const up = (): void => {
    if (!v.names.length) return
    set({ names: v.names.slice(0, -1), selected: v.names, query: '' })
  }
  const pick = (f: FolderInfo): void =>
    set({ folderId: f.id, names: [], selected: null, query: '' })
  const failure = gone
    ? 'That folder isn’t approved any more.'
    : folder && folder.state !== 'ok'
      ? (folder.problem ?? stateWords(folder))
      : listing && !listing.ok
        ? listing.error
        : search && !search.ok
          ? search.error
          : null

  return (
    <div className="flex h-full min-h-0 flex-col" data-files-view>
      <header className="flex items-center gap-3 border-b border-border px-4 py-2.5">
        <h1 className="text-[15px] font-semibold">Files</h1>
        <span className="text-xs text-muted-foreground">Read-only</span>
        <div className="ml-auto">
          <AttachTo />
        </div>
      </header>
      {/* A narrow window: the rail and the preview give way (down to 136 and
          192 px) so the list keeps 320 px, its names at least 160 px and the
          search box its own row (Sort and View below it). */}
      <div className="flex min-h-0 flex-1">
        <FolderRail folders={folders} current={v.folderId} onPick={pick} />
        <section className="@container flex min-w-80 flex-1 flex-col">
          <div className="flex items-center gap-2 px-3 pt-2">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Up a folder"
              disabled={!v.names.length}
              onClick={up}
            >
              <Undo2 />
            </Button>
            <nav
              aria-label="Where you are"
              className="flex min-w-0 flex-1 items-center gap-0.5 text-[13px]"
            >
              {[folder?.name ?? '…', ...v.names].map((n, i) => (
                <span key={i} className="flex min-w-0 items-center gap-0.5">
                  {i > 0 && (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  )}
                  <button
                    type="button"
                    className="truncate rounded px-1 hover:bg-secondary/60"
                    onClick={() => set({ names: v.names.slice(0, i), selected: null, query: '' })}
                    aria-current={i === v.names.length ? 'location' : undefined}
                  >
                    {n}
                  </button>
                </span>
              ))}
            </nav>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Refresh"
              onClick={() => setTurn((t) => t + 1)}
            >
              <RefreshCw />
            </Button>
            {folder && (
              <Tooltip content="Show this folder in Explorer">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Show in folder"
                  onClick={() => void showInFolder(folder.id, v.names)}
                >
                  <FolderOpen />
                </Button>
              </Tooltip>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <div className="relative min-w-40 flex-1 @max-[440px]:basis-full">
              <Search
                className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                value={v.query}
                onChange={(e) => set({ query: e.target.value, selected: null })}
                onKeyDown={(e) => e.key === 'Escape' && set({ query: '' })}
                placeholder="Search names here and below"
                aria-label="Search names"
                className="h-8 w-full pl-7 text-xs"
                data-files-search
              />
            </div>
            <Select value={v.sort} onValueChange={(s) => set({ sort: s as FilesSort })}>
              <SelectTrigger aria-label="Sort by" className="h-8 w-28 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="name">Name</SelectItem>
                <SelectItem value="modified">Newest</SelectItem>
                <SelectItem value="size">Largest</SelectItem>
                <SelectItem value="type">Type</SelectItem>
              </SelectContent>
            </Select>
            <Segmented
              ariaLabel="View"
              value={v.layout}
              onChange={(layout) => set({ layout })}
              options={[
                { value: 'list', label: 'List' },
                { value: 'grid', label: 'Grid' }
              ]}
            />
          </div>
          {failure ? (
            <div
              className="m-4 rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-[13px]"
              role="status"
              data-files-problem
            >
              {failure}{' '}
              <button
                type="button"
                className="underline"
                onClick={() => openSettingsTarget('files.folders')}
              >
                Settings → File access
              </button>
            </div>
          ) : !folder ? null : (q ? !search : !listing) ? (
            <div className="p-4 text-xs text-muted-foreground">Loading…</div>
          ) : items.length === 0 ? (
            <div className="p-4 text-[13px] text-muted-foreground" data-files-none>
              {q ? `Nothing named like “${q}” here or below.` : 'This folder is empty.'}
            </div>
          ) : (
            <FileList
              folderId={folder.id}
              items={items}
              layout={v.layout}
              selected={v.selected}
              label={q ? 'Search results' : folder.name}
              onSelect={(i) => set({ selected: i.path })}
              onOpen={openFolder}
              onUp={up}
            />
          )}
          {!failure && folder && (
            <footer
              className="flex flex-wrap gap-x-4 border-t border-border px-3 py-1.5 text-2xs text-muted-foreground"
              data-files-footer
            >
              <span>{plural(items.length, 'item')}</span>
              {!q && listing?.ok && listing.listing.hidden > 0 && (
                <span data-files-hidden>
                  {plural(listing.listing.hidden, 'item')} hidden (keys, credentials, or names the
                  app can’t use)
                </span>
              )}
              {!q && listing?.ok && listing.listing.truncated && (
                <span>Showing the first {MAX_LIST_ENTRIES.toLocaleString()}: use Search.</span>
              )}
              {q && search?.ok && search.result.stopped && (
                <span>The search stopped at its limit: narrow it down.</span>
              )}
            </footer>
          )}
        </section>
        <aside
          className="w-[340px] min-w-48 shrink overflow-y-auto border-l border-border"
          aria-label="Preview"
        >
          {folder && !gone && (
            <FilePreviewPane
              folderId={folder.id}
              item={selected}
              target={target}
              onOpenFolder={openFolder}
            />
          )}
        </aside>
      </div>
    </div>
  )
}
