// The composer's attachment tray: the images going with the message, and
// exactly how each will be sent (the tray IS the preview). For each image:
// its job (the one to edit, or a reference), its mask or markup, "contains
// location" with the choice to remove it, problems with the selected model,
// and Details: the file that goes (type, size, bytes), what was taken out of
// a copy, and the other metadata it carries.

import { useState } from 'react'
import {
  Brush,
  ChevronDown,
  ChevronUp,
  Highlighter,
  MapPin,
  MoreHorizontal,
  TriangleAlert,
  X
} from 'lucide-react'
import type { InputPlan } from '@shared/chat'
import { COPY_CHANGE_LABEL } from '@shared/edits'
import { formatBytes } from '@shared/format'
import { assetUrl, type TrayItem } from '@/lib/attachments'
import { cn } from '@/lib/utils'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Tooltip } from '../ui/tooltip'

const TYPE: Record<string, string> = {
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/webp': 'WebP',
  'image/gif': 'GIF'
}

export interface TrayActions {
  remove(assetId: string): void
  makeEdit(assetId: string): void
  makeReference(assetId: string): void
  move(assetId: string, by: -1 | 1): void
  setLocation(assetId: string, remove: boolean): void
  paint(assetId: string, kind: 'mask' | 'markup'): void
  clearLayer(assetId: string): void
}

export function AttachmentTray({
  items,
  plans,
  problem,
  max,
  canMask,
  canMarkup,
  layerBlock,
  actions
}: {
  items: TrayItem[]
  /** From the estimate: how each will be sent (by asset id). */
  plans: InputPlan[] | undefined
  problem?: string
  /** How many images the model takes (0: unknown). */
  max: number
  canMask: boolean
  canMarkup: boolean
  /** Why no mask or markup can go with these options (e.g. "not with GIF output"). */
  layerBlock?: string
  actions: TrayActions
}) {
  const [details, setDetails] = useState(false)
  if (!items.length) return null
  const planOf = (id: string): InputPlan | undefined => plans?.find((p) => p.assetId === id)
  return (
    <div className="border-b border-border px-3 pt-2.5 pb-2" data-attachment-tray>
      <ul className="flex flex-wrap gap-2" aria-label="Attached images">
        {items.map((it, i) => {
          const p = planOf(it.assetId)
          const trouble = p?.problem ?? p?.layer?.problem
          const location = it.facts?.location
          return (
            <li
              key={it.assetId}
              className="group relative"
              data-tray-item={it.assetId}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-studio-tray', it.assetId)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('application/x-studio-tray')) e.preventDefault()
              }}
              onDrop={(e) => {
                const from = e.dataTransfer.getData('application/x-studio-tray')
                if (!from || from === it.assetId) return
                e.preventDefault()
                e.stopPropagation()
                const at = items.findIndex((x) => x.assetId === from)
                actions.move(from, at < i ? 1 : -1)
              }}
            >
              <div
                className={cn(
                  'checkerboard relative size-16 overflow-hidden rounded-lg border',
                  trouble
                    ? 'border-destructive'
                    : p?.needs.length
                      ? 'border-warning'
                      : it.role === 'edit'
                        ? 'border-primary'
                        : 'border-border'
                )}
                title={`${it.name}${trouble ? `\n${trouble}` : ''}`}
              >
                <img
                  src={assetUrl(it.assetId)}
                  alt={it.name}
                  className="size-full object-cover"
                  draggable={false}
                />
                <span
                  className={cn(
                    'absolute top-0.5 left-0.5 rounded px-1 text-[10px] font-medium',
                    it.role === 'edit'
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background/85 text-foreground'
                  )}
                >
                  {it.role === 'edit' ? 'Edit' : 'Ref'}
                </span>
                {(it.maskId || it.markupId) && (
                  <span
                    className="absolute bottom-0.5 left-0.5 rounded bg-background/85 p-0.5"
                    title={it.maskId ? 'Has a mask' : 'Has markup'}
                  >
                    {it.maskId ? <Brush className="size-3" /> : <Highlighter className="size-3" />}
                  </span>
                )}
                {location && (
                  <span
                    className={cn(
                      'absolute right-0.5 bottom-0.5 rounded p-0.5',
                      it.sendAssetId && it.sendAssetId === it.noLocationId
                        ? 'bg-background/85 text-muted-foreground'
                        : 'bg-warning text-white'
                    )}
                    title={
                      it.sendAssetId && it.sendAssetId === it.noLocationId
                        ? 'Contains location: a copy without it is sent'
                        : 'Contains location: it will be sent'
                    }
                  >
                    <MapPin className="size-3" />
                  </span>
                )}
                {(trouble || p?.needs.length) && (
                  <span className="absolute top-0.5 right-0.5 rounded bg-background/85 p-0.5 text-warning">
                    <TriangleAlert className="size-3" />
                  </span>
                )}
              </div>
              <div className="absolute -top-1.5 -right-1.5 flex gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="icon-xs"
                      variant="outline"
                      className="size-5 rounded-full bg-card"
                      aria-label={`Options for ${it.name}`}
                    >
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {it.role !== 'edit' ? (
                      <DropdownMenuItem onSelect={() => actions.makeEdit(it.assetId)}>
                        Edit this one
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem onSelect={() => actions.makeReference(it.assetId)}>
                        Use as a reference only
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      disabled={!canMask || !!layerBlock}
                      onSelect={() => actions.paint(it.assetId, 'mask')}
                    >
                      {it.maskId ? 'Change the mask…' : 'Paint a mask…'}
                      {!canMask ? ' (not with this model)' : layerBlock ? ` (${layerBlock})` : ''}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!canMarkup || !!layerBlock}
                      onSelect={() => actions.paint(it.assetId, 'markup')}
                    >
                      {it.markupId ? 'Change the markup…' : 'Mark up…'}
                      {!canMarkup ? ' (not with this model)' : layerBlock ? ` (${layerBlock})` : ''}
                    </DropdownMenuItem>
                    {(it.maskId || it.markupId) && (
                      <DropdownMenuItem onSelect={() => actions.clearLayer(it.assetId)}>
                        Remove the {it.maskId ? 'mask' : 'markup'}
                      </DropdownMenuItem>
                    )}
                    {location && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onSelect={() =>
                            actions.setLocation(
                              it.assetId,
                              !(it.sendAssetId && it.sendAssetId === it.noLocationId)
                            )
                          }
                        >
                          {it.sendAssetId && it.sendAssetId === it.noLocationId
                            ? 'Send with its location'
                            : 'Remove location before sending'}
                        </DropdownMenuItem>
                      </>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={i === 0}
                      onSelect={() => actions.move(it.assetId, -1)}
                    >
                      Move earlier
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={i === items.length - 1}
                      onSelect={() => actions.move(it.assetId, 1)}
                    >
                      Move later
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Tooltip content="Remove">
                  <Button
                    size="icon-xs"
                    variant="outline"
                    className="size-5 rounded-full bg-card"
                    aria-label={`Remove ${it.name}`}
                    onClick={() => actions.remove(it.assetId)}
                  >
                    <X />
                  </Button>
                </Tooltip>
              </div>
            </li>
          )
        })}
      </ul>
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
        <span data-tray-count>
          {items.length}
          {max > 0 ? ` of ${max}` : ''} image{items.length === 1 && !max ? '' : 's'}
        </span>
        {items.some((i) => i.facts?.location) && (
          <Badge
            variant={
              items.every(
                (i) => !i.facts?.location || (i.sendAssetId && i.sendAssetId === i.noLocationId)
              )
                ? 'muted'
                : 'warning'
            }
            data-location-badge
          >
            <MapPin />
            {items.every(
              (i) => !i.facts?.location || (i.sendAssetId && i.sendAssetId === i.noLocationId)
            )
              ? 'Contains location · removed before sending'
              : 'Contains location · will be sent'}
          </Badge>
        )}
        <button
          type="button"
          className="inline-flex items-center gap-0.5 rounded px-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-expanded={details}
          onClick={() => setDetails((d) => !d)}
          data-tray-details-toggle
        >
          Details {details ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
        </button>
      </div>
      {problem && (
        <p className="mt-1 text-2xs text-destructive" role="alert" data-tray-problem>
          {problem}
        </p>
      )}
      {details && (
        <ul className="mt-1.5 space-y-1.5 text-2xs" data-tray-details>
          {items.map((it) => {
            const p = planOf(it.assetId)
            return (
              <li key={it.assetId} className="rounded-md bg-secondary/60 px-2 py-1.5">
                <div className="font-medium text-foreground">
                  {it.name} · {it.role === 'edit' ? 'the image to edit' : 'reference'}
                  {it.fromProject ? ' · from the project' : ''}
                </div>
                {p ? (
                  <>
                    <div className="text-muted-foreground">
                      Sends {p.send.assetId !== it.assetId ? 'a copy: ' : ''}
                      {TYPE[p.send.mime] ?? p.send.mime} {p.send.width}×{p.send.height} ·{' '}
                      {formatBytes(p.send.bytes)}
                      {p.changes?.length
                        ? ` (${p.changes.map((c) => COPY_CHANGE_LABEL[c]).join(', ')})`
                        : ''}
                    </div>
                    {p.removed?.length ? (
                      <div className="text-muted-foreground">Taken out: {p.removed.join(', ')}</div>
                    ) : null}
                    <div className="text-muted-foreground">
                      Metadata sent:{' '}
                      {p.metadata.length
                        ? p.metadata.map((m) => `${m.kind}: ${m.label}`).join(' · ')
                        : 'none'}
                    </div>
                    {p.layer && (
                      <div className="text-muted-foreground">
                        With its {p.layer.kind}
                        {p.layer.problem ? `: ${p.layer.problem}` : ''}
                      </div>
                    )}
                    {p.needs.map((n) => (
                      <div key={n.change} className="text-warning">
                        Needs{' '}
                        {n.change === 'png'
                          ? 'a PNG copy'
                          : `a smaller copy (${n.width}×${n.height})`}
                        : {n.why} You’ll be asked when you send.
                      </div>
                    ))}
                    {p.problem && <div className="text-destructive">{p.problem}</div>}
                  </>
                ) : (
                  <div className="text-muted-foreground">Checking…</div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
