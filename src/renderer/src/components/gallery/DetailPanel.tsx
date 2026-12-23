// The gallery's detail panel (Phase 4): one image's full record. Its
// preview, favorite and stars, tags and collections (editable), the prompt
// and revised prompt (copy), where it came from (origin, the tool and add-on
// for tool outputs), the models and options, the cost, the file, the chat it
// came from (click to open it at that message), and its versions (lineage).

import { SvgCodeDialog, TooComplexLine } from '../media/SvgCode'
import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  Copy,
  FolderOpen,
  Code,
  ImageOff,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Search,
  Star,
  Trash2,
  X,
  Film,
  FileText,
  Sparkles
} from 'lucide-react'
import type { ImageDetail, ImagePatch } from '@shared/api'
import { inLibrary, type LineageTree as Tree } from '@shared/edits'
import { formatBytes } from '@shared/format'
import { optionValueLabel } from '@shared/options'
import { describeFile } from '@shared/documents'
import { originLabel } from '@shared/gallery'
import { isCodeDrawing, keptCheckLine } from '@shared/chat'
import { api, errorMessage } from '@/lib/api'
import { costBreakdown, formatCost } from '@/lib/cost'
import { modelLabel, providerLabel, useCatalog } from '@/lib/models'
import { openSession, useApp } from '@/lib/store'
import { WhatWasSent } from '../chat/WhatWasSent'
import type { Asset } from '@shared/entities'
import { fromAsset, imageUrl, sendToComposer } from '@/lib/attachments'
import { reloadLists } from '@/lib/store'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { renameImage, trashImages, useGallery } from '@/lib/gallery'
import { LineageTree } from '@/components/edit/LineageTree'
import { TagEditor, CollectionPicker } from './Labels'
import { ConvertPanel } from '../media/ConvertPanel'
import { animateInComposer } from '@/lib/animate'
import { onPhone } from '@/lib/platform'

export function DetailPanel({
  id,
  onClose,
  onOpenViewer,
  onSelectVersion,
  footer
}: {
  id: string
  onClose: () => void
  onOpenViewer: (id: string) => void
  /** A version in the lineage tree was picked. */
  onSelectVersion: (id: string) => void
  /** More actions (rename, export, Trash: the file operations). */
  footer?: (d: ImageDetail) => ReactNode
}) {
  const catalog = useCatalog()
  const [d, setD] = useState<ImageDetail | null>(null)
  const renaming = useGallery((s) => s.renamingId === id)
  const startRename = (): void => useGallery.getState().set({ renamingId: id })
  /** Ends this image's editing (not another image's, opened since). */
  const stopRename = (): void => {
    if (useGallery.getState().renamingId !== id) return
    useGallery.getState().set({ renamingId: null })
    document.querySelector<HTMLElement>('[data-gallery-grid]')?.focus()
  }
  const [tree, setTree] = useState<Tree | null>(null)
  const [converting, setConverting] = useState(false)
  const [code, setCode] = useState(false)
  /** Times the picture has loaded (an SVG's drawing check is known then). */
  const [loaded, setLoaded] = useState(0)

  useEffect(() => {
    let live = true
    const fetch = (): Promise<void> =>
      Promise.all([api.imageDetail(id), api.lineage(id).catch(() => null)]).then(
        ([detail, lineage]) => {
          if (!live) return
          setD(detail)
          setTree(lineage && lineage.count > 1 ? lineage : null)
        },
        () => undefined
      )
    void fetch()
    const off = api.onGalleryChanged(() => void fetch())
    return () => {
      live = false
      off()
    }
  }, [id])

  const update = async (patch: ImagePatch): Promise<void> => {
    try {
      await api.updateImages([id], patch)
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  if (!d)
    return (
      <aside className="w-[340px] shrink-0 border-l border-border" aria-label="Image details" />
    )
  const a = d.asset
  const copy = (text: string, what: string): void => {
    void api.copyText(text).then(
      () => toast.success(`${what} copied`),
      (e: unknown) => toast.error(errorMessage(e))
    )
  }
  const options = Object.entries(a.options ?? {}).filter(
    ([, v]) => v !== undefined && v !== null && v !== ''
  )

  return (
    <aside
      className="flex w-[340px] shrink-0 flex-col border-l border-border bg-background"
      aria-label="Image details"
      data-detail-panel={a.id}
    >
      <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        {renaming ? (
          <NameEditor
            id={a.id}
            initial={a.name}
            onSave={(name) => renameImage(a.id, name).then((ok) => ok && stopRename())}
            onCancel={stopRename}
          />
        ) : (
          <h2 className="min-w-0 flex-1 truncate text-[14px] font-semibold" data-detail-name>
            {a.name || 'Untitled'}
          </h2>
        )}
        <Button size="icon-xs" variant="ghost" aria-label="Close details" onClick={onClose}>
          <X />
        </Button>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[12.5px]"
        data-nav-scroll="detail"
      >
        {a.media === 'audio' ? (
          // An audio file you added (Phase 9b): played here, nothing to open full size.
          <div className="mb-3 rounded-lg border border-border p-3" data-detail-audio>
            {d.file === 'ok' ? (
              <audio
                src={imageUrl(a.id)}
                controls
                preload="metadata"
                className="w-full"
                aria-label={a.name}
              />
            ) : (
              <span className="text-muted-foreground">
                {d.file === 'offline' ? 'Drive not connected' : 'File missing'}
              </span>
            )}
            <p className="mt-2 text-[11.5px] text-muted-foreground">
              An audio file for a video’s sound: pick it in Convert → Sound.
            </p>
          </div>
        ) : a.media === 'document' ? (
          // A file you attached to discuss (Phase 11): never shown in the app.
          <div className="mb-3 rounded-lg border border-border p-3" data-detail-document>
            <div className="flex items-center gap-2">
              <FileText className="size-5 text-muted-foreground" />
              <span className="truncate">{a.originalName ?? a.name}</span>
            </div>
            <p className="mt-2 text-[11.5px] text-muted-foreground">
              {a.doc ? `${describeFile(a.doc)}. ` : ''}A file you attached to a chat.
            </p>
          </div>
        ) : (
          <button
            type="button"
            className="checkerboard relative mb-3 flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg border border-border"
            onClick={() => d.file === 'ok' && onOpenViewer(a.id)}
            aria-label="Open full size"
            disabled={d.file !== 'ok'}
          >
            {d.file === 'ok' ? (
              <img
                src={
                  a.format === 'svg' && !a.animated ? imageUrl(a.id) : imageUrl(a.id, 'thumb-512')
                }
                alt=""
                className="size-full object-contain"
                onLoad={() => setLoaded((n) => n + 1)}
              />
            ) : (
              <span className="flex flex-col items-center gap-1 text-muted-foreground">
                <ImageOff className="size-6" />
                {d.file === 'offline' ? 'Drive not connected' : 'File missing'}
              </span>
            )}
          </button>
        )}
        <TooComplexLine asset={a} loaded={loaded} />

        {d.file !== 'ok' && (
          <div
            className="mb-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2"
            role="status"
            data-file-state={d.file}
          >
            {d.file === 'offline'
              ? 'The drive this image is on isn’t connected. Reconnect it and the image comes back.'
              : 'The file isn’t where it was saved. It may have been moved or deleted outside the app.'}
            <div className="mt-1 font-mono text-[11px] break-all text-muted-foreground">
              {a.path}
            </div>
            {d.file === 'missing' && (
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => useGallery.getState().set({ locateId: a.id })}
                data-locate
              >
                <Search /> Locate…
              </Button>
            )}
          </div>
        )}

        <div className="mb-3 flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant={a.favorite ? 'secondary' : 'outline'}
            aria-pressed={!!a.favorite}
            onClick={() => void update({ favorite: !a.favorite })}
          >
            <Star className={cn(a.favorite && 'fill-amber-400 text-amber-500')} />
            {a.favorite ? 'Favorite' : 'Add to favorites'}
          </Button>
          {a.media !== 'audio' && a.media !== 'document' && (
            <Button
              size="sm"
              variant="outline"
              disabled={d.file !== 'ok'}
              onClick={() => onOpenViewer(a.id)}
            >
              <Maximize2 /> Full size
            </Button>
          )}
          {!onPhone() && a.media !== 'audio' && a.media !== 'document' && (
            <Button
              size="sm"
              variant="outline"
              disabled={d.file !== 'ok'}
              onClick={() => setConverting(true)}
              data-detail-convert
            >
              <Film /> Convert…
            </Button>
          )}
          {code && <SvgCodeDialog asset={a} onOpenChange={setCode} />}
          {converting && <ConvertPanel ids={[a.id]} open onOpenChange={setConverting} />}
          {a.mime?.includes('svg') && (
            <Button size="sm" variant="outline" onClick={() => setCode(true)} data-detail-code>
              <Code /> View code
            </Button>
          )}
          {a.mime?.includes('svg') && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void animateIn(a)}
              data-detail-animate
            >
              <Sparkles /> Animate…
            </Button>
          )}
          {a.media !== 'audio' && a.media !== 'document' && (
            <Button size="sm" variant="outline" onClick={() => void startChatWith(a.id)}>
              <MessageSquarePlus /> Use in a new chat
            </Button>
          )}
          {/* Only a file in the library folder (1.10.0, round 1 of the review). */}
          {inLibrary(a) && (
            <Button
              size="sm"
              variant="outline"
              disabled={d.file !== 'ok'}
              onClick={() => void api.showImageInFolder(a.id).catch(() => undefined)}
            >
              <FolderOpen /> Show in folder
            </Button>
          )}
        </div>

        <Field label="Rating">
          <div role="radiogroup" aria-label="Rating" className="flex gap-0.5">
            {[1, 2, 3, 4, 5].map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={a.rating === r}
                aria-label={`${r} ${r === 1 ? 'star' : 'stars'}`}
                onClick={() => void update({ rating: a.rating === r ? null : r })}
                className="rounded p-0.5 hover:bg-hover"
              >
                <Star
                  className={cn(
                    'size-4',
                    (a.rating ?? 0) >= r ? 'fill-amber-400 text-amber-500' : 'text-muted-foreground'
                  )}
                />
              </button>
            ))}
          </div>
        </Field>

        <Field label="Tags">
          <TagEditor tags={a.tags ?? []} onChange={(tags) => void update({ setTags: tags })} />
        </Field>

        <Field label="Collections">
          <CollectionPicker
            ids={[a.id]}
            member={new Set(d.collections.map((c) => c.id))}
            chips={d.collections}
          />
        </Field>

        {a.prompt && (
          <Block label="Prompt" onCopy={() => copy(a.prompt!, 'Prompt')}>
            {a.prompt}
          </Block>
        )}
        {a.revisedPrompt && a.revisedPrompt !== a.prompt && (
          <Block
            label="Revised prompt (what the model used)"
            onCopy={() => copy(a.revisedPrompt!, 'Revised prompt')}
          >
            {a.revisedPrompt}
          </Block>
        )}

        <dl className="my-3 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5" data-detail-facts>
          <Fact label="Origin">{originLabel(a)}</Fact>
          {a.kept && (
            <Fact label="Kept">
              <span data-detail-kept>{keptCheckLine(a.kept.checked, a.kept.comparedWith)}</span>
            </Fact>
          )}
          {a.tool && (
            <Fact label="Made by">
              {a.tool.name}
              {a.tool.source.kind === 'app'
                ? ' (the app’s own tool)'
                : ` · ${a.tool.source.kind === 'mcp' ? 'MCP server' : a.tool.source.kind === 'skill' ? 'skill' : 'hosted tool'} ${a.tool.source.addonId}`}
            </Fact>
          )}
          {a.source === 'upload' && a.originalName && (
            <Fact label="Attached as">{a.originalName}</Fact>
          )}
          {a.imageRef && (
            <Fact label={isCodeDrawing(a) ? 'Drawn by' : 'Image model'}>
              {providerLabel(catalog, a.imageRef.provider)} · {modelLabel(catalog, a.imageRef)}
            </Fact>
          )}
          {a.chatRef && (
            <Fact label="Chat model">
              {providerLabel(catalog, a.chatRef.provider)} · {modelLabel(catalog, a.chatRef)}
            </Fact>
          )}
          {a.width && a.height && (
            <Fact label="Size">
              {a.width}×{a.height}
            </Fact>
          )}
          <Fact label="File">
            {a.format.toUpperCase()}
            {a.bytes ? ` · ${formatBytes(a.bytes)}` : ''}
          </Fact>
          {a.media === 'video' && a.durationMs && (
            <Fact label="Length">{Math.round(a.durationMs / 1000)} s</Fact>
          )}
          <Fact label="Created">{new Date(a.createdAt).toLocaleString()}</Fact>
          {a.cost && (
            <Fact label="Cost">
              <span title={costBreakdown(a.cost)}>{formatCost(a.cost)}</span>
            </Fact>
          )}
          {d.project && <Fact label="Project">{d.project.name}</Fact>}
          {d.session && (
            <Fact label="Chat">
              {d.session.title ? (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-left text-primary hover:underline"
                  onClick={() => openSession(d.session!.id, d.session!.messageId)}
                  data-open-chat
                >
                  <MessageSquare className="size-3" />
                  {d.session.title}
                </button>
              ) : (
                <span className="text-muted-foreground">The chat is in the Trash</span>
              )}
            </Fact>
          )}
          {a.pending && <Fact label="Saved">Waiting for the library folder</Fact>}
          <Fact label="Location">
            {/* On the PC the path opens its folder in Explorer, with the file selected. */}
            {onPhone() || d.file !== 'ok' || !inLibrary(a) ? (
              <span
                className="font-mono text-[11px] break-all text-muted-foreground"
                data-detail-path
              >
                {a.path}
              </span>
            ) : (
              <span className="flex items-start gap-1">
                <button
                  type="button"
                  title="Show in folder"
                  onClick={() =>
                    void api
                      .showImageInFolder(a.id)
                      .catch((e: unknown) =>
                        toast.error('Couldn’t open the folder', { description: errorMessage(e) })
                      )
                  }
                  className="min-w-0 text-left font-mono text-[11px] break-all text-primary underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
                  data-detail-path
                >
                  {a.path}
                </button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Copy location"
                  className="-mt-0.5 shrink-0"
                  onClick={() => copy(a.path, 'Location')}
                >
                  <Copy />
                </Button>
              </span>
            )}
          </Fact>
        </dl>

        {options.length > 0 && (
          <details className="mb-3">
            <summary className="cursor-default text-[12px] font-medium">Options</summary>
            <dl className="mt-1.5 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1">
              {options.map(([k, v]) => (
                <Fact key={k} label={k}>
                  {optionValueLabel(k, v)}
                </Fact>
              ))}
            </dl>
          </details>
        )}

        {a.media !== 'document' && a.source !== 'upload' && (
          <details className="mb-3" data-detail-sent>
            <summary className="cursor-default text-[12px] font-medium">What was sent</summary>
            <div className="mt-1.5">
              <WhatWasSent asset={a} readOnly={onPhone()} />
            </div>
          </details>
        )}

        {tree && (
          <div className="mb-3" data-detail-versions>
            <div className="mb-1 text-[12px] font-medium">Versions</div>
            <LineageTree tree={tree} selected={a.id} onSelect={onSelectVersion} autoFocus={false} />
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5 border-t border-border px-4 py-2.5">
        <Button size="sm" variant="outline" onClick={startRename} data-rename>
          <Pencil /> Rename
        </Button>
        {footer?.(d)}
        <Button
          size="sm"
          variant="outline"
          className="ml-auto"
          onClick={() => void trashImages([a.id])}
          data-trash-image
        >
          <Trash2 /> Move to Trash
        </Button>
      </div>
    </aside>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mb-3">
      <div className="mb-1 text-[12px] font-medium">{label}</div>
      {children}
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  )
}

function Block({
  label,
  onCopy,
  children
}: {
  label: string
  onCopy: () => void
  children: ReactNode
}) {
  return (
    <div className="mb-3">
      <div className="mb-1 flex items-center gap-1 text-[12px] font-medium">
        {label}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={onCopy}
        >
          <Copy />
        </Button>
      </div>
      <p className="max-h-40 overflow-y-auto rounded-md bg-surface px-2.5 py-2 leading-relaxed whitespace-pre-wrap">
        {children}
      </p>
    </div>
  )
}

/** A new chat with this image attached (to edit; switch it to a reference in the tray). */
/** Animate… an SVG: in the chat it came from (or a new one), as "Animate SVG". */
async function animateIn(a: Asset): Promise<void> {
  try {
    const own = a.sessionId
      ? useApp.getState().sessions.find((s) => s.id === a.sessionId)
      : undefined
    const sid = own?.id ?? (await api.createSession(null)).id
    animateInComposer(sid, { sourceId: a.id, name: a.name })
    if (!own) await reloadLists()
    openSession(sid)
  } catch (err) {
    toast.error('Couldn’t start the chat', { description: errorMessage(err) })
  }
}

async function startChatWith(id: string): Promise<void> {
  try {
    const a = await api.getAsset(id)
    if (!a) throw new Error('That image isn’t there any more.')
    const s = await api.createSession(null)
    sendToComposer(s.id, fromAsset(a, 'edit'))
    await reloadLists()
    openSession(s.id)
  } catch (err) {
    toast.error('Couldn’t start the chat', { description: errorMessage(err) })
  }
}

/**
 * The panel header's name field (Enter saves, Escape cancels). While this
 * image's rename runs it's read-only and shows the name being saved (Enter
 * and Escape do nothing), even if the panel was closed and opened again in
 * the meantime: a name is never typed only to be dropped, and a rename is
 * never left half-cancelled.
 */
function NameEditor({
  id,
  initial,
  onSave,
  onCancel
}: {
  id: string
  initial: string
  onSave: (name: string) => Promise<unknown>
  onCancel: () => void
}) {
  const saving = useGallery((s) => s.savingNames[id])
  const [draft, setDraft] = useState(() => useGallery.getState().savingNames[id] ?? initial)
  const busy = saving !== undefined
  return (
    <form
      className="min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault()
        // The store's check is synchronous: a second Enter starts nothing.
        if (id in useGallery.getState().savingNames) return
        void onSave(draft)
      }}
    >
      <Input
        autoFocus
        value={saving ?? draft}
        readOnly={busy}
        aria-busy={busy || undefined}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            if (!(id in useGallery.getState().savingNames)) onCancel()
          }
        }}
        aria-label="Image name"
        className="h-7 text-[13px]"
        data-rename-input
      />
    </form>
  )
}
