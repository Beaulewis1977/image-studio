// Lineage: an image's version history as a small tree (Phase 3; the gallery
// reuses it in Phase 4). From the root (the first image, or the photo you
// attached) to every image made from it, with how each was made (edit,
// masked edit, variation…). A real tree for screen readers and the keyboard:
// ↑ ↓ move, → opens a branch (or goes to its first image), ← closes it (or
// goes to its parent), Home / End, Enter picks.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, FolderOpen, GitBranch, Images, Loader2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import type { Asset } from '@shared/entities'
import { inLibrary, LINEAGE_LABEL, type LineageNode, type LineageTree as Tree } from '@shared/edits'
import { api, errorMessage } from '@/lib/api'
import { assetUrl } from '@/lib/attachments'
import { imageUrl } from '@/lib/image-url'
import { cn } from '@/lib/utils'
import { revealImage } from '@/lib/gallery'
import { onPhone } from '@/lib/platform'
import { showInPhoneGallery } from '@/lib/phone-nav'
import { useApp } from '@/lib/store'
import { Button } from '../ui/button'
import { Dialog, DialogContent, DialogHeader } from '../ui/dialog'

interface Row {
  node: LineageNode
  level: number
  parent: string | null
  hasKids: boolean
}

function rowsOf(root: LineageNode, collapsed: Set<string>): Row[] {
  const out: Row[] = []
  const walk = (n: LineageNode, level: number, parent: string | null): void => {
    out.push({ node: n, level, parent, hasKids: n.children.length > 0 })
    if (!collapsed.has(n.assetId)) for (const c of n.children) walk(c, level + 1, n.assetId)
  }
  walk(root, 1, null)
  return out
}

const time = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
})

export function LineageTree({
  tree,
  selected,
  onSelect,
  autoFocus = true
}: {
  tree: Tree
  selected: string
  onSelect: (assetId: string) => void
  /** Take the focus when shown (dialogs). Off in the gallery's panel, which leaves it on the grid. */
  autoFocus?: boolean
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const rows = useMemo(() => rowsOf(tree.root, collapsed), [tree, collapsed])
  const [focus, setFocus] = useState(selected)
  const refs = useRef(new Map<string, HTMLLIElement>())
  const onPath = new Set(tree.path)

  // The row last given the focus: only a change moves it. (Not a "first run"
  // flag: StrictMode in npm run dev runs this twice on mount, and the second
  // run took the focus off the gallery grid, so F2 and the keys stopped.)
  const focused = useRef<string | null>(autoFocus ? null : focus)
  useEffect(() => {
    if (focused.current === focus) return
    focused.current = focus
    refs.current.get(focus)?.focus({ preventScroll: false })
  }, [focus])

  const move = (id: string): void => setFocus(id)
  const onKey = (e: React.KeyboardEvent, r: Row, i: number): void => {
    const k = e.key
    if (k === 'ArrowDown' && i < rows.length - 1) move(rows[i + 1].node.assetId)
    else if (k === 'ArrowUp' && i > 0) move(rows[i - 1].node.assetId)
    else if (k === 'Home') move(rows[0].node.assetId)
    else if (k === 'End') move(rows[rows.length - 1].node.assetId)
    else if (k === 'ArrowRight' && r.hasKids) {
      if (collapsed.has(r.node.assetId))
        setCollapsed((c) => new Set([...c].filter((x) => x !== r.node.assetId)))
      else move(r.node.children[0].assetId)
    } else if (k === 'ArrowLeft') {
      if (r.hasKids && !collapsed.has(r.node.assetId))
        setCollapsed((c) => new Set([...c, r.node.assetId]))
      else if (r.parent) move(r.parent)
    } else if (k === 'Enter' || k === ' ') onSelect(r.node.assetId)
    else return
    e.preventDefault()
  }

  return (
    <ul role="tree" aria-label="Versions of this image" className="space-y-0.5" data-lineage-tree>
      {rows.map((r, i) => {
        const n = r.node
        const label = n.kind
          ? LINEAGE_LABEL[n.kind]
          : n.source === 'upload'
            ? 'Your image'
            : 'Original'
        return (
          <li
            key={n.assetId}
            ref={(el) => {
              if (el) refs.current.set(n.assetId, el)
              else refs.current.delete(n.assetId)
            }}
            role="treeitem"
            aria-level={r.level}
            aria-selected={n.assetId === selected}
            aria-expanded={r.hasKids ? !collapsed.has(n.assetId) : undefined}
            aria-label={`${label}: ${n.name}, ${time.format(n.createdAt)}`}
            tabIndex={n.assetId === focus ? 0 : -1}
            onKeyDown={(e) => onKey(e, r, i)}
            onClick={() => {
              setFocus(n.assetId)
              onSelect(n.assetId)
            }}
            data-lineage-node={n.assetId}
            className={cn(
              'flex cursor-pointer items-center gap-2 rounded-md py-1 pr-2 outline-none focus-visible:ring-2 focus-visible:ring-ring',
              n.assetId === selected ? 'bg-accent-soft' : 'hover:bg-hover'
            )}
            style={{ paddingLeft: 4 + (r.level - 1) * 16 }}
          >
            <span
              className={cn(
                'checkerboard size-9 shrink-0 overflow-hidden rounded border',
                onPath.has(n.assetId) ? 'border-primary' : 'border-border'
              )}
            >
              {/* The thumbnail: a still for every version (a video's poster frame). */}
              <img
                src={imageUrl(n.assetId, 'thumb-256')}
                alt=""
                className="size-full object-cover"
              />
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-1 text-[12.5px] font-medium">
                {n.source === 'upload' ? (
                  <Upload className="size-3 text-muted-foreground" />
                ) : n.kind ? (
                  <GitBranch className="size-3 text-muted-foreground" />
                ) : null}
                {label}
              </span>
              <span className="block truncate text-2xs text-muted-foreground">
                {n.name} · {time.format(n.createdAt)}
              </span>
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** "Show lineage": the tree, and the image you pick in it, larger. */
export function LineageDialog({
  assetId,
  open,
  onOpenChange
}: {
  assetId: string
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [tree, setTree] = useState<Tree | null | undefined>(undefined)
  const [selected, setSelected] = useState(assetId)
  const [asset, setAsset] = useState<Asset | null>(null)
  const [error, setError] = useState<string | null>(null)
  const phone = onPhone()
  useEffect(() => {
    if (!open) return
    let live = true
    api.lineage(assetId).then(
      (t) => live && setTree(t),
      (e) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [open, assetId])
  useEffect(() => {
    let live = true
    void api.getAsset(selected).then((a) => live && setAsset(a))
    return () => {
      live = false
    }
  }, [selected])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl" data-lineage-dialog>
        <DialogHeader
          title="Versions"
          description={
            tree ? `${tree.count} image${tree.count === 1 ? '' : 's'} in this family.` : undefined
          }
        />
        {/* A narrow screen (the phone): the tree above the picture. */}
        <div className="grid grid-cols-1 gap-4 px-5 pt-2 pb-5 sm:grid-cols-[260px_1fr]">
          <div className="max-h-[25vh] overflow-y-auto sm:max-h-[60vh]">
            {error ? (
              <p className="text-2xs text-destructive">{error}</p>
            ) : tree === undefined ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            ) : tree ? (
              <LineageTree tree={tree} selected={selected} onSelect={setSelected} />
            ) : (
              <p className="text-2xs text-muted-foreground">No other versions.</p>
            )}
          </div>
          <div className="min-w-0">
            <div className="checkerboard flex max-h-[52vh] items-center justify-center overflow-hidden rounded-lg border border-border">
              {/* A video (a conversion) plays here; an <img> can't show it. */}
              {asset?.id === selected && asset.media === 'video' ? (
                <video
                  key={selected}
                  src={assetUrl(selected)}
                  poster={imageUrl(selected, 'thumb-512')}
                  aria-label={asset.name}
                  controls
                  muted
                  loop
                  playsInline
                  preload="metadata"
                  className="max-h-[52vh] max-w-full object-contain"
                />
              ) : (
                <img
                  // Its on-screen preview, never the full file (round 1 of the
                  // 1.10.0 review: one may be 8K); the viewer shows it full size.
                  src={imageUrl(selected, 'thumb-512')}
                  alt={asset?.prompt ?? asset?.name ?? ''}
                  className="max-h-[52vh] max-w-full object-contain"
                />
              )}
            </div>
            {asset?.id === selected && (
              <div className="mt-2 flex flex-wrap gap-1.5" data-lineage-actions>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void api
                      .saveImageCopy(selected)
                      .catch((e: unknown) =>
                        toast.error('Didn’t work', { description: errorMessage(e) })
                      )
                  }
                >
                  <Download /> {phone ? 'Save to phone…' : 'Save a copy…'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onOpenChange(false)
                    // The phone shows its own Gallery tab (not the PC's gallery).
                    if (phone) return showInPhoneGallery(selected)
                    revealImage(selected, asset.source === 'upload' ? 'upload' : undefined)
                    useApp.getState().set({ view: 'gallery' })
                  }}
                >
                  <Images /> Show in gallery
                </Button>
                {!phone && inLibrary(asset) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void api
                        .showImageInFolder(selected)
                        .catch((e: unknown) =>
                          toast.error('Didn’t work', { description: errorMessage(e) })
                        )
                    }
                  >
                    <FolderOpen /> Show in folder
                  </Button>
                )}
              </div>
            )}
            {asset && (
              <div className="mt-2 space-y-0.5 text-2xs text-muted-foreground" data-lineage-info>
                <div className="font-medium text-foreground">
                  {asset.lineage
                    ? LINEAGE_LABEL[asset.lineage.kind]
                    : asset.source === 'upload'
                      ? 'Your image'
                      : 'Original'}
                  {asset.width ? ` · ${asset.width}×${asset.height}` : ''}
                </div>
                {asset.prompt && <div className="selectable line-clamp-3">{asset.prompt}</div>}
                {asset.lineage?.maskId && <div>Made with a mask you painted.</div>}
                {asset.lineage?.markupId && <div>Made with your markup.</div>}
                {asset.lineage && asset.lineage.inputIds.length > 1 && (
                  <div>{asset.lineage.inputIds.length - 1} reference image(s) went with it.</div>
                )}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
