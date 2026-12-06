// The Trash: what was deleted, until you restore it or delete it for good.
// Deleting for good always asks first, and says exactly what goes (the main
// process only deletes with the one-time token from that preview).

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  BookOpen,
  Film,
  FolderKanban,
  Image,
  Layers,
  Library,
  MessageSquare,
  Palette,
  RotateCcw,
  Trash2,
  TriangleAlert
} from 'lucide-react'
import type { DeletePreview, EntityKind, TrashItem } from '@shared/entities'
import { formatBytes, formatRelative, plural } from '@shared/format'
import { api, errorMessage } from '@/lib/api'
import { reloadLists, useScreenRequest } from '@/lib/store'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { EmptyState, ScreenHeader } from '@/components/EmptyState'

const KIND_ICON: Record<EntityKind, React.ReactNode> = {
  project: <FolderKanban />,
  session: <MessageSquare />,
  image: <Image />,
  collection: <Library />,
  preset: <Palette />,
  recipePreset: <Film />,
  skill: <BookOpen />,
  batchJob: <Layers />
}

function details(item: TrashItem): string {
  const parts: string[] = []
  const chats = item.entries.filter((e) => e.kind === 'session').length
  const images = item.entries.filter((e) => e.kind === 'image').length
  if (item.entries[0]?.kind === 'project' && chats) parts.push(plural(chats, 'chat'))
  if (images) parts.push(plural(images, 'image'))
  const bytes = item.files.reduce((n, f) => n + f.bytes, 0)
  if (bytes) parts.push(formatBytes(bytes))
  return parts.join(' · ')
}

/** Items whose file is on a drive that isn't connected: they stay in the Trash. */
function unavailableToast(what: 'restored' | 'deleted', labels: string[]): void {
  toast.warning(`${plural(labels.length, 'item')} couldn’t be ${what}`, {
    description: `${labels.join(', ')}: the file isn’t available (its drive may be disconnected). It stays in the Trash: reconnect the drive and try again.`,
    duration: 10_000
  })
}

/** Items a permanent delete couldn't remove for another reason: they stay in the Trash. */
function failedDeleteToast(labels: string[]): void {
  toast.error(`${plural(labels.length, 'item')} couldn’t be deleted`, {
    description: `${labels.join(', ')}: the file couldn’t be removed (it may be open in another app, or access was denied). It stays in the Trash: close the app using it and try again. The log has details.`,
    duration: 10_000
  })
}

export function TrashView() {
  const [items, setItems] = useState<TrashItem[] | null>(null)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<{ p: DeletePreview; all: boolean } | null>(null)

  const load = useCallback(async () => {
    const list = await api.listTrash()
    setItems(list)
    setChecked((c) => new Set([...c].filter((id) => list.some((i) => i.id === id))))
  }, [])
  useEffect(() => {
    let alive = true
    void api.listTrash().then((list) => {
      if (alive) setItems(list)
    })
    return () => {
      alive = false
    }
  }, [])

  const restore = async (ids: string[], only?: string[]): Promise<void> => {
    try {
      const r = await api.restoreFromTrash(ids, only)
      await Promise.all([load(), reloadLists()])
      if (r.restored)
        toast.success(`Restored ${plural(r.restored, 'item')}`, {
          description: r.renamed.length
            ? `${plural(r.renamed.length, 'file')} got a new name, as the old one was taken.`
            : undefined
        })
      if (r.unavailable.length) unavailableToast('restored', r.unavailable)
    } catch (e) {
      toast.error('Couldn’t restore', { description: errorMessage(e) })
    }
  }

  const askDelete = async (ids: string[] | 'all'): Promise<void> => {
    try {
      const p = await api.prepareDelete(ids)
      setPreview({ p, all: ids === 'all' })
    } catch (e) {
      toast.error('Couldn’t prepare that', { description: errorMessage(e) })
    }
  }

  // "Empty the Trash…" from the command palette: the same confirmation.
  useScreenRequest(
    (r) => r.kind === 'empty-trash',
    () => void askDelete('all')
  )

  const confirmDelete = async (): Promise<void> => {
    if (!preview) return
    try {
      const r = await api.deleteForever(preview.p.token)
      await Promise.all([load(), reloadLists()])
      if (r.deleted) toast(`Deleted ${plural(r.deleted, 'item')} for good`)
      if (r.unavailable.length) unavailableToast('deleted', r.unavailable)
      if (r.failed.length) failedDeleteToast(r.failed)
      if (r.left)
        toast(`${plural(r.left, 'file')} left on disk`, {
          description:
            'The Trash never deletes a file left in your library because another image used it, or one it can’t prove is the file it moved (no record of its contents, it changed, or something else uses it).'
        })
      if (!r.deleted && !r.unavailable.length && !r.failed.length)
        toast('Nothing was deleted', { description: 'Those items are no longer in the Trash.' })
    } catch (e) {
      toast.error('Nothing was deleted', { description: errorMessage(e) })
    }
  }

  const all = items ?? []
  const allChecked = all.length > 0 && checked.size === all.length
  const sel = [...checked]

  return (
    <main aria-label="Trash" className="flex h-full flex-col bg-background">
      <ScreenHeader
        title="Trash"
        subtitle="Nothing here is deleted until you empty the Trash. Restore puts things back where they were."
        actions={
          all.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void askDelete('all')}
              data-empty-trash
            >
              <Trash2 /> Empty Trash…
            </Button>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto" data-nav-scroll="main">
        {items && all.length === 0 && (
          <EmptyState icon={<Trash2 />} title="The Trash is empty">
            Deleted projects, chats and images wait here, so you can always change your mind.
          </EmptyState>
        )}
        {all.length > 0 && (
          <div className="px-8 py-4">
            <div className="mb-2 flex h-8 items-center gap-3 px-3 text-xs text-muted-foreground">
              <Checkbox
                checked={allChecked ? true : checked.size ? 'indeterminate' : false}
                onCheckedChange={(v) => setChecked(v ? new Set(all.map((i) => i.id)) : new Set())}
                aria-label="Select all"
              />
              {checked.size ? (
                <>
                  <span>{checked.size} selected</span>
                  <Button size="xs" variant="ghost" onClick={() => void restore(sel)}>
                    <RotateCcw /> Restore
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => void askDelete(sel)}
                  >
                    <Trash2 /> Delete forever…
                  </Button>
                </>
              ) : (
                <span>{plural(all.length, 'item')}</span>
              )}
            </div>
            <ul
              className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-card"
              data-trash-list
            >
              {all.map((item) => {
                const kind = item.entries[0]?.kind ?? 'session'
                const on = checked.has(item.id)
                const images = item.entries.filter((e) => e.kind === 'image')
                return (
                  <li key={item.id} data-trash-item={item.id}>
                    <div
                      className={cn('flex items-center gap-3 px-3 py-2.5', on && 'bg-accent-soft')}
                    >
                      <Checkbox
                        checked={on}
                        onCheckedChange={(v) =>
                          setChecked((c) => {
                            const n = new Set(c)
                            if (v) n.add(item.id)
                            else n.delete(item.id)
                            return n
                          })
                        }
                        aria-label={`Select ${item.label}`}
                      />
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground [&_svg]:size-4">
                        {KIND_ICON[kind]}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium">{item.label}</div>
                        <div className="text-2xs text-muted-foreground">
                          Deleted {formatRelative(item.trashedAt)}
                          {details(item) && ` · ${details(item)}`}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void restore([item.id])}
                        data-restore={item.id}
                      >
                        <RotateCcw /> Restore
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Delete ${item.label} forever`}
                        onClick={() => void askDelete([item.id])}
                        data-delete-forever={item.id}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                    {images.length > 1 && (
                      <details className="px-3 pb-2 pl-[60px]" data-trash-images={item.id}>
                        <summary className="cursor-default text-2xs text-muted-foreground">
                          Restore one at a time
                        </summary>
                        <ul className="mt-1 max-h-60 overflow-y-auto">
                          {images.map((e) => (
                            <li
                              key={e.record.id}
                              className="flex items-center gap-2 rounded px-1 py-0.5 text-[12.5px] hover:bg-hover"
                            >
                              <span className="min-w-0 flex-1 truncate">
                                {(e.record as { name?: string }).name || 'Untitled'}
                              </span>
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => void restore([item.id], [e.record.id])}
                                data-restore-image={e.record.id}
                              >
                                <RotateCcw /> Restore
                              </Button>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={!!preview}
        onOpenChange={(o) => !o && setPreview(null)}
        icon={<TriangleAlert className="size-4 text-destructive" />}
        title={preview?.all ? 'Empty the Trash?' : 'Delete for good?'}
        description="This can’t be undone. Files are removed from your disk."
        confirmLabel={preview ? `Delete ${plural(preview.p.items, 'item')}` : 'Delete'}
        destructive
        onConfirm={confirmDelete}
      >
        {preview && (
          <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground" data-delete-preview>
            <li>{plural(preview.p.items, 'item')}</li>
            <li>
              {plural(preview.p.files, 'file')}
              {preview.p.bytes ? ` (${formatBytes(preview.p.bytes)})` : ''}
            </li>
            {preview.p.batchJobs > 0 && (
              <li data-delete-batch-jobs>
                {plural(preview.p.batchJobs, 'batch job')}: only taken off this list. The app keeps
                their small records, and never touches their folders (yours to delete by hand).
              </li>
            )}
          </ul>
        )}
      </ConfirmDialog>
    </main>
  )
}
