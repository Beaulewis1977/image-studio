// The composer's Style button (Phase 5): pick a style preset (the chat's
// project's first, then everyone's), search them, or save the current
// options and a text as a new one. The picked preset shows as a chip.

import { useRef, useState } from 'react'
import { Check, Palette, Plus, X } from 'lucide-react'
import type { SendOptions } from '@shared/chat'
import type { StylePreset } from '@shared/entities'
import { editPreset } from '@/lib/presets'
import { roleOf, type TrayItem } from '@/lib/attachments'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

export function StylePicker({
  projectId,
  picked,
  current,
  tray,
  onPick,
  afterPick
}: {
  projectId: string | null
  picked: StylePreset | null
  /** The composer's options now (for "Save current as preset…"). */
  current: SendOptions
  /** The composer's images now: its references can go with a new preset (Phase 14b). */
  tray?: TrayItem[]
  onPick: (p: StylePreset | null) => void
  /** Where focus goes once a preset is picked or let go (the message box), not back to Style. */
  afterPick?: () => void
}) {
  const [open, setOpen] = useState(false)
  /** The menu is closing because a preset was picked (or let go) in it. */
  const chose = useRef(false)
  const [q, setQ] = useState('')
  const all = useApp((s) => s.presets)
  const match = (p: StylePreset): boolean =>
    !q.trim() || `${p.name} ${p.text}`.toLowerCase().includes(q.trim().toLowerCase())
  const sorted = [...all].sort((a, b) => a.order - b.order).filter(match)
  const groups = [
    {
      key: 'project',
      title: 'This project',
      list: projectId ? sorted.filter((p) => p.projectId === projectId) : []
    },
    { key: 'global', title: 'All chats', list: sorted.filter((p) => p.projectId === null) }
  ].filter((g) => g.list.length)
  const choose = (p: StylePreset | null): void => {
    chose.current = true
    setOpen(false)
    setQ('')
    onPick(p)
  }
  return (
    <>
      <Popover
        open={open}
        onOpenChange={(o) => {
          if (o) chose.current = false
          setOpen(o)
        }}
      >
        <PopoverTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-[12.5px]"
            aria-label="Style preset"
            data-style-picker
          >
            <Palette className="size-3.5" />
            Style
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-72 p-0"
          data-style-menu
          onCloseAutoFocus={(e) => {
            if (!chose.current) return // Escape or a click elsewhere: as usual
            chose.current = false
            // After a pick the message box is next (Ctrl+Enter sends from
            // there), not the Style button. Focus you've put somewhere since
            // stays there.
            e.preventDefault()
            const now = document.activeElement
            if (!now || now === document.body) afterPick?.()
          }}
        >
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search presets"
            aria-label="Search presets"
            className="h-9 w-full border-b border-border bg-transparent px-3 text-[13px] outline-none"
          />
          <div className="max-h-72 overflow-y-auto p-1">
            {groups.length === 0 && (
              <p className="px-2 py-2 text-[12.5px] text-muted-foreground">
                {all.length ? 'No preset matches.' : 'No presets yet.'}
              </p>
            )}
            {groups.map((g) => (
              <div key={g.key} data-style-group={g.key}>
                <div className="px-2 pt-2 pb-1 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
                  {g.title}
                </div>
                {g.list.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => choose(p.id === picked?.id ? null : p)}
                    className={cn(
                      'flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none',
                      p.id === picked?.id && 'bg-selected'
                    )}
                    data-style-option={p.id}
                  >
                    <Check
                      className={cn('mt-0.5 size-3.5 shrink-0', p.id !== picked?.id && 'invisible')}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px]">{p.name}</span>
                      {p.text && (
                        <span className="block truncate text-2xs text-muted-foreground">
                          {p.text}
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
          <div className="border-t border-border p-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                // Your own images (not the project's): the image to edit as a
                // template with the copy that goes and its mask (Phase 14c), then
                // the references with their use and note.
                const mine = (tray ?? []).filter((x) => !x.fromProject)
                const edit = mine.find((x) => x.role === 'edit')
                const references = mine
                  .filter((x) => x.role === 'reference')
                  .map((x) => ({ assetId: x.assetId, ...roleOf(x) }))
                const template = edit
                  ? {
                      assetId: edit.assetId,
                      ...(edit.sendAssetId ? { sendAssetId: edit.sendAssetId } : {}),
                      ...(edit.maskId ? { maskId: edit.maskId } : {}),
                      ...(edit.note ? { note: edit.note } : {})
                    }
                  : undefined
                editPreset({
                  name: '',
                  text: '',
                  position: 'after',
                  projectId,
                  current,
                  ...(references.length ? { references } : {}),
                  ...(template ? { template } : {})
                })
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-hover"
            >
              <Plus className="size-3.5" /> Save current as preset…
            </button>
          </div>
        </PopoverContent>
      </Popover>
      {picked && (
        <span
          className="flex h-7 items-center gap-1 rounded-md bg-accent-soft pr-1 pl-2 text-[12px]"
          data-style-chip
          title={
            picked.text
              ? `${picked.position === 'before' ? 'Before' : 'After'} your words: ${picked.text}`
              : undefined
          }
        >
          {picked.name}
          <button
            type="button"
            onClick={() => {
              onPick(null)
              // This button goes with the chip: focus to the message box, not lost.
              afterPick?.()
            }}
            aria-label={`Remove the ${picked.name} style`}
            className="rounded p-0.5 hover:bg-hover"
          >
            <X className="size-3" />
          </button>
        </span>
      )}
    </>
  )
}
