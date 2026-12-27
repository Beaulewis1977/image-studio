// The model pickers (CLAUDE.md, "Two model pickers in the composer"):
//  - Chat ("Chat: GPT-6.2 Sol"): every chat model from every provider you've
//    added a key for, grouped by provider;
//  - Create ("Create: GPT-Image 2.6 Sunburst · Kling"): Image and Video tabs,
//    also grouped by provider.
// Both have search, favorites and recent models at the top, a short "what
// it's good at" line, the price, and third-party and "retiring soon" labels.
// Providers without a key are hidden, with an "Add a provider" link. Picking
// in one never changes the other. Settings uses the same picker for one kind.
// The composer's Chat picker also holds the reasoning effort ("Chat: GPT-6.2
// Sol · High"): a Reasoning row under the list, with only the values the
// selected model accepts (like ChatGPT's model and thinking level).

import { useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Search, Star, TriangleAlert } from 'lucide-react'
import { formatDay } from '@shared/dates'
import { defaultEffortLabel, effortLabel } from '@shared/options'
import { pickerGroups, type PickerItem } from '@shared/picker'
import { unusableNote } from '@shared/model-choice'
import { refKey, type ModelInfo, type ModelKind, type ModelRef } from '@shared/providers/types'
import { api, errorMessage } from '@/lib/api'
import { useCatalog } from '@/lib/models'
import { openSettingsTarget } from '@/lib/settings-actions'
import { useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import { Badge } from '../ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'

/** The Create picker's "Code drawing" row (1.14.0; only where the composer passes it). */
export interface CodeDrawingChoice {
  on: boolean
  onPick: () => void
}

const CODE_DRAWING = 'Code drawing (SVG)'

const KIND_LABEL: Record<ModelKind, string> = { chat: 'Chat', image: 'Image', video: 'Video' }

function Item({
  item,
  selected,
  onPick,
  onStar
}: {
  item: PickerItem
  selected: boolean
  onPick: () => void
  onStar: () => void
}) {
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      data-model-option={item.key}
      onClick={item.unavailable ? undefined : onPick}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !item.unavailable) {
          e.preventDefault()
          onPick()
        }
      }}
      className={cn(
        'group flex cursor-default items-start gap-2 rounded-md px-2 py-1.5 text-[13px] outline-none',
        item.unavailable ? 'opacity-60' : 'hover:bg-hover focus:bg-hover',
        selected && 'bg-selected'
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium">{item.label}</span>
          {item.recommended && <Badge variant="accent">Default</Badge>}
          {item.thirdParty && (
            <Badge variant="muted" title={`Sent on to ${item.thirdParty}`}>
              Third-party
            </Badge>
          )}
          {item.shutdownDate && (
            <Badge
              variant={item.retiringSoon ? 'warning' : 'muted'}
              title={`Shuts down ${formatDay(item.shutdownDate)}`}
            >
              Retires {formatDay(item.shutdownDate)}
            </Badge>
          )}
          {item.newer && (
            <Badge variant="muted" data-new-badge>
              New
            </Badge>
          )}
        </div>
        <div className="truncate text-2xs text-muted-foreground">
          {item.unavailable ?? item.blurb}
          {item.priceHint && !item.unavailable && (
            <span className="text-subtle-foreground"> · {item.priceHint}</span>
          )}
        </div>
      </div>
      {!item.unavailable && (
        <button
          type="button"
          aria-label={
            item.favorite ? `Remove ${item.label} from favorites` : `Add ${item.label} to favorites`
          }
          aria-pressed={item.favorite}
          onClick={(e) => {
            e.stopPropagation()
            onStar()
          }}
          className={cn(
            'mt-0.5 rounded p-0.5 text-subtle-foreground hover:text-foreground',
            item.favorite
              ? 'text-warning'
              : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
          )}
        >
          <Star className={cn('size-3.5', item.favorite && 'fill-current')} />
        </button>
      )}
    </div>
  )
}

export interface PickerValue {
  chat?: ModelRef
  image?: ModelRef
  video?: ModelRef | null
}

/** The Chat picker's reasoning effort (the composer). */
export interface EffortChoice {
  value: string
  onChange: (effort: string) => void
}

/** The Reasoning row: the selected chat model's allowed efforts. */
function ReasoningRow({
  efforts,
  value,
  onChange,
  model
}: {
  efforts: NonNullable<NonNullable<ModelInfo['chat']>['efforts']>
  value: string
  onChange: (v: string) => void
  model: string
}) {
  const choices = ['default', ...efforts.values]
  const refused = efforts.refused ?? []
  return (
    <div className="border-t border-border px-3 py-2" data-reasoning>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
          Reasoning
        </span>
        <span className="truncate text-2xs text-muted-foreground">{model}</span>
      </div>
      <div role="radiogroup" aria-label="Reasoning" className="flex flex-wrap gap-1">
        {choices.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={value === c}
            data-effort={c}
            onClick={() => onChange(c)}
            className={cn(
              'rounded-md border px-2 py-0.5 text-[12.5px]',
              value === c
                ? 'border-primary bg-selected font-medium text-foreground'
                : 'border-border text-muted-foreground hover:bg-hover hover:text-foreground'
            )}
          >
            {c === 'default' ? defaultEffortLabel(efforts) : effortLabel(c)}
          </button>
        ))}
      </div>
      {(efforts.unconfirmed || refused.length > 0) && (
        <div className="mt-1.5 text-2xs text-muted-foreground" data-reasoning-note>
          {refused.length > 0 &&
            `OpenAI refused ${refused.map((r) => effortLabel(r.value)).join(', ')} for this model; offered again after ${formatDay(new Date(Math.min(...refused.map((r) => r.until))).toISOString().slice(0, 10))}. `}
          {efforts.unconfirmed && 'OpenAI’s docs don’t list every value for this model.'}
        </div>
      )}
    </div>
  )
}

export function ModelPicker({
  kinds,
  value,
  onPick,
  trigger,
  ariaLabel,
  className,
  align = 'start',
  prefix,
  effort,
  codeDrawing
}: {
  /** One kind (Settings), or ['image', 'video'] for the Create picker. */
  kinds: ModelKind[]
  value: PickerValue
  onPick: (kind: ModelKind, ref: ModelRef) => void
  trigger?: ReactNode
  ariaLabel: string
  className?: string
  align?: 'start' | 'end' | 'center'
  /** Shown before the model on the button ("Chat"). */
  prefix?: string
  /** The Chat picker's reasoning effort (only where the composer passes it). */
  effort?: EffortChoice
  codeDrawing?: CodeDrawingChoice
}) {
  const catalog = useCatalog()
  const prefs = useApp((s) => s.settings.pickers)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<ModelKind>(kinds[0])
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const current = (k: ModelKind): ModelRef | null =>
    k === 'chat'
      ? (value.chat ?? null)
      : k === 'image'
        ? (value.image ?? null)
        : (value.video ?? null)
  const selected = current(tab)
  const result = useMemo(
    () => pickerGroups(catalog, tab, selected, prefs, query),
    [catalog, tab, selected, prefs, query]
  )

  const label = (k: ModelKind): string => {
    const r = current(k)
    if (!r) return 'None'
    return (
      catalog?.models.find((m) => m.ref.provider === r.provider && m.ref.model === r.model)
        ?.label ?? r.model
    )
  }
  const chatModel = value.chat
    ? catalog?.models.find(
        (m) => m.ref.provider === value.chat!.provider && m.ref.model === value.chat!.model
      )
    : undefined
  const efforts = effort && kinds.includes('chat') ? chatModel?.chat?.efforts : undefined
  const effortText = efforts
    ? effort!.value === 'default'
      ? defaultEffortLabel(efforts)
      : effortLabel(effort!.value)
    : null
  // A code drawing: the image and video models picked aren't used.
  const drawing = !!codeDrawing?.on
  // A chosen model that's hidden or not available (1.9.0): messages with it won't send.
  const swaps = (drawing ? [] : kinds)
    .filter((k): k is 'chat' | 'image' => k === 'chat' || k === 'image')
    .flatMap((k) => {
      const note = unusableNote(catalog, current(k), k)
      return note ? [note] : []
    })
  const summary =
    (prefix ? `${prefix}: ` : '') +
    [
      ...(drawing
        ? [CODE_DRAWING]
        : kinds.map((k) => (k === 'video' && !current('video') ? null : label(k)))),
      effortText
    ]
      .filter(Boolean)
      .join(' · ')

  const pick = (k: ModelKind, ref: ModelRef): void => {
    onPick(k, ref)
    void api.pickedModel(k, ref).then(
      () => undefined,
      () => undefined
    )
    setOpen(false)
  }
  const star = (ref: ModelRef, on: boolean): void => {
    api.setFavorite(ref, on).then(
      (settings) => useApp.getState().set({ settings }),
      (e: unknown) => toast.error('Couldn’t save', { description: errorMessage(e) })
    )
  }
  const items = result.groups.flatMap((g) => g.items)
  const drawRow =
    !!codeDrawing &&
    tab === 'image' &&
    `${CODE_DRAWING} drawn by your chat model`.toLowerCase().includes(query.trim().toLowerCase())
  const pickDrawing = (): void => {
    codeDrawing?.onPick()
    setOpen(false)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setQuery('')
          setTab(kinds[0])
        }
        setOpen(o)
      }}
    >
      <PopoverTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            data-model-picker={kinds.join('+')}
            className={cn(
              'inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border-strong bg-background px-2.5 text-[13px] shadow-xs hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none',
              className
            )}
          >
            {/* Its name: what it is, then what it shows (the visible text is part of it). */}
            <span className="sr-only">{ariaLabel}: </span>
            {swaps.length > 0 && (
              <TriangleAlert
                className="size-3.5 shrink-0 text-warning"
                data-model-swap
                aria-label={swaps.join('. ')}
              >
                <title>{swaps.join('. ')}</title>
              </TriangleAlert>
            )}
            <span className="min-w-0 truncate">{summary}</span>
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align={align}
        className="w-[400px] p-0"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          searchRef.current?.focus()
        }}
      >
        {kinds.length > 1 && (
          <div
            role="tablist"
            aria-label="Model kind"
            className="flex gap-1 border-b border-border px-2 pt-2"
          >
            {kinds.map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className={cn(
                  '-mb-px rounded-t-md border-b-2 px-3 py-1.5 text-[13px]',
                  tab === k
                    ? 'border-primary font-medium text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                )}
              >
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search className="size-3.5 text-muted-foreground" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${KIND_LABEL[tab].toLowerCase()} models`}
            aria-label="Search models"
            className="h-9 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-subtle-foreground"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const first = items.find((i) => !i.unavailable)
                if (first) pick(tab, first.ref)
                else if (drawRow) pickDrawing()
              }
            }}
          />
        </div>
        <div
          role="listbox"
          aria-label={`${KIND_LABEL[tab]} models`}
          className="max-h-[360px] overflow-y-auto p-1"
        >
          {drawRow && (
            <div
              role="option"
              aria-selected={drawing}
              tabIndex={-1}
              data-code-drawing
              onClick={pickDrawing}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  pickDrawing()
                }
              }}
              className={cn(
                'cursor-default rounded-md px-2 py-1.5 text-[13px] outline-none hover:bg-hover focus:bg-hover',
                drawing && 'bg-selected'
              )}
            >
              <div className="font-medium">{CODE_DRAWING}</div>
              <div className="text-2xs text-muted-foreground">
                Drawn by your chat model, text tokens only: pictures and animations you can change
                part by part
              </div>
            </div>
          )}
          {result.groups.map((g) => (
            <div key={g.id} role="group" aria-label={g.title} data-picker-group={g.id}>
              <div className="px-2 pt-2 pb-1 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
                {g.title}
              </div>
              {g.items.map((i) => (
                <Item
                  key={`${g.id}:${i.key}`}
                  item={i}
                  selected={
                    !drawing && refKey(i.ref) === (current(tab) ? refKey(current(tab)!) : '')
                  }
                  onPick={() => pick(tab, i.ref)}
                  onStar={() => star(i.ref, !i.favorite)}
                />
              ))}
            </div>
          ))}
          {!result.groups.length && !drawRow && (
            <div className="px-3 py-6 text-center text-[13px] text-muted-foreground">
              {query
                ? 'No models match.'
                : tab === 'video'
                  ? 'No video models yet: Google Veo arrives in a later release (and other providers after that).'
                  : 'No models yet. Add a key and test the connection in Settings.'}
            </div>
          )}
        </div>
        {tab === 'chat' && efforts && effort && (
          <ReasoningRow
            efforts={efforts}
            value={effort.value}
            onChange={effort.onChange}
            model={chatModel?.label ?? value.chat?.model ?? ''}
          />
        )}
        <div className="flex items-center justify-between border-t border-border px-3 py-2 text-2xs text-muted-foreground">
          <span>
            {result.hiddenProviders
              ? `${result.hiddenProviders} provider${result.hiddenProviders === 1 ? '' : 's'} without a key hidden`
              : 'Prices are estimates from each provider’s dated table'}
          </span>
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => {
              setOpen(false)
              openSettingsTarget('account')
            }}
          >
            Add a provider
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
