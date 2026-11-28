// The gallery's filter chips (Phase 4). Each chip opens a list with how many
// images each choice would show (counted with the other filters on). Active
// filters say what they're set to and clear with their ×; "Clear all" clears
// every one.

import { useMemo, useState, type ReactNode } from 'react'
import {
  Calendar,
  ChevronDown,
  Cpu,
  Film,
  FolderKanban,
  GitBranch,
  ImageOff,
  Layers,
  Library,
  MessageSquare,
  Ratio,
  Server,
  Star,
  Tag,
  X
} from 'lucide-react'
import {
  ORIGIN_LABEL,
  type FacetKey,
  type GalleryFilters,
  type GalleryResult,
  type Origin,
  type Shape
} from '@shared/gallery'
import { cn } from '@/lib/utils'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { activeFilterCount } from '@/lib/gallery'
import { dateRange } from '@/lib/gallery-grid'

interface Option {
  value: string
  label: string
  count: number
  group?: string
}

const SHAPE_LABEL: Record<Shape, string> = {
  square: 'Square',
  portrait: 'Portrait',
  landscape: 'Landscape'
}

const DATE_LABEL: Record<string, string> = {
  today: 'Today',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  year: 'This year'
}

function dateChoice(f: GalleryFilters): string | null {
  if (f.from === undefined) return null
  for (const k of Object.keys(DATE_LABEL)) if (dateRange(k).from === f.from) return k
  return 'custom'
}

function Chip({
  icon,
  label,
  value,
  active,
  onClear,
  children,
  wide
}: {
  icon: ReactNode
  label: string
  value?: string
  active: boolean
  onClear?: () => void
  children: ReactNode
  wide?: boolean
}) {
  return (
    <div
      className={cn(
        'inline-flex h-7 items-center rounded-full border text-[12.5px]',
        active ? 'border-primary/40 bg-primary/10 text-foreground' : 'border-border bg-background'
      )}
      data-filter-chip={label}
    >
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="inline-flex h-full items-center gap-1.5 rounded-full pr-2 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
            aria-label={value ? `${label}: ${value}` : label}
          >
            {icon}
            <span>{label}</span>
            {value && <span className="max-w-40 truncate font-medium">: {value}</span>}
            {!active && <ChevronDown className="text-muted-foreground" />}
          </button>
        </PopoverTrigger>
        <PopoverContent className={cn('p-1.5', wide ? 'w-72' : 'w-56')}>{children}</PopoverContent>
      </Popover>
      {active && onClear && (
        <button
          type="button"
          onClick={onClear}
          aria-label={`Clear ${label}`}
          className="mr-1 inline-flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  )
}

function OptionList({
  options,
  selected,
  onChange,
  searchable,
  empty = 'Nothing to choose'
}: {
  options: Option[]
  selected: readonly string[]
  onChange: (next: string[]) => void
  searchable?: boolean
  empty?: string
}) {
  const [q, setQ] = useState('')
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())) : options
  return (
    <div className="flex max-h-80 flex-col">
      {searchable && options.length > 8 && (
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Find…"
          aria-label="Find a choice"
          className="mb-1 h-7 text-xs"
        />
      )}
      <div className="overflow-y-auto" role="group">
        {!shown.length && <div className="px-2 py-3 text-xs text-muted-foreground">{empty}</div>}
        {shown.map((o, i) => {
          const head = o.group !== shown[i - 1]?.group ? o.group : undefined
          const on = selected.includes(o.value)
          return (
            <div key={o.value}>
              {head && (
                <div className="px-2 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
                  {head}
                </div>
              )}
              <label className="flex cursor-default items-center gap-2 rounded px-2 py-1 text-[12.5px] hover:bg-hover">
                <Checkbox
                  checked={on}
                  onCheckedChange={(v) =>
                    onChange(
                      v === true ? [...selected, o.value] : selected.filter((x) => x !== o.value)
                    )
                  }
                  aria-label={`${o.label} (${o.count})`}
                />
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                <span className="text-[11px] text-muted-foreground tabular-nums">{o.count}</span>
              </label>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Choice({
  options,
  value,
  onChange
}: {
  options: { value: string; label: string }[]
  value: string | null
  onChange: (v: string | null) => void
}) {
  return (
    <div role="radiogroup" className="flex flex-col">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(value === o.value ? null : o.value)}
          className={cn(
            'rounded px-2 py-1 text-left text-[12.5px] hover:bg-hover',
            value === o.value && 'bg-selected font-medium'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function Toggle({
  icon,
  label,
  on,
  count,
  onChange
}: {
  icon: ReactNode
  label: string
  on: boolean
  count?: number
  onChange: (on: boolean) => void
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onChange(!on)}
      data-filter-chip={label}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5',
        on ? 'border-primary/40 bg-primary/10' : 'border-border bg-background hover:bg-hover'
      )}
    >
      {icon}
      {label}
      {count !== undefined && <span className="text-[11px] text-muted-foreground">{count}</span>}
    </button>
  )
}

function options(
  r: GalleryResult,
  key: FacetKey,
  label: (v: string) => string,
  group?: (v: string) => string
): Option[] {
  return Object.entries(r.facets[key])
    .map(([value, count]) => ({
      value,
      count,
      label: label(value),
      ...(group ? { group: group(value) } : {})
    }))
    .sort(
      (a, b) =>
        (a.group ?? '').localeCompare(b.group ?? '') ||
        b.count - a.count ||
        a.label.localeCompare(b.label)
    )
}

const summary = (labels: string[]): string =>
  labels.length === 1 ? labels[0] : `${labels[0]} +${labels.length - 1}`

export function FilterBar({
  result,
  filters,
  onChange,
  providerLabel,
  onManageCollections
}: {
  result: GalleryResult
  filters: GalleryFilters
  onChange: (f: GalleryFilters) => void
  providerLabel: (id: string) => string
  onManageCollections?: () => void
}) {
  const set = (patch: Partial<GalleryFilters>): void => {
    const next: GalleryFilters = { ...filters, ...patch }
    for (const [k, v] of Object.entries(patch))
      if (v === undefined || v === false || (Array.isArray(v) && !v.length))
        delete next[k as keyof GalleryFilters]
    onChange(next)
  }
  const label = (k: string): string => result.labels[k] ?? k
  const origin = useMemo(
    () =>
      (['generated', 'edit', 'upload', 'tool', 'imported'] as Origin[])
        .filter((o) => result.facets.origins[o] || filters.origins?.includes(o))
        .map((o) => ({ value: o, label: ORIGIN_LABEL[o], count: result.facets.origins[o] ?? 0 })),
    [result, filters.origins]
  )
  const addons = options(result, 'addons', (a) => (a === 'app' ? 'The app’s own tools' : a))
  const projects = options(result, 'projectIds', (id) => label(`project:${id}`))
  const chats = options(result, 'sessionIds', (id) => label(`session:${id}`))
  const models = options(
    result,
    'models',
    (m) => m.slice(m.indexOf(':') + 1),
    (m) => providerLabel(m.slice(0, m.indexOf(':')))
  )
  const providers = options(result, 'providers', (p) => providerLabel(p))
  const tags = options(result, 'tags', (t) => t)
  const collections = options(result, 'collectionIds', (id) => label(`collection:${id}`))
  const shapes = options(result, 'shapes', (s) => SHAPE_LABEL[s as Shape] ?? s)
  const sizes = options(result, 'sizes', (s) => s.replace('x', '×'))
  const date = dateChoice(filters)
  const picked = (sel: string[] | undefined, opts: Option[]): string | undefined =>
    sel?.length ? summary(sel.map((v) => opts.find((o) => o.value === v)?.label ?? v)) : undefined
  const n = activeFilterCount(filters)

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 px-6 py-2.5"
      role="toolbar"
      aria-label="Filters"
    >
      <Chip
        icon={<Layers />}
        label="Origin"
        value={picked(filters.origins, origin)}
        active={!!filters.origins?.length}
        onClear={() => set({ origins: undefined, addons: undefined })}
      >
        <OptionList
          options={origin}
          selected={filters.origins ?? []}
          onChange={(v) => set({ origins: v as Origin[] })}
        />
        {addons.length > 0 && (
          <>
            <div className="mt-1 border-t border-border px-2 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
              Tool outputs by add-on
            </div>
            <OptionList
              options={addons}
              selected={filters.addons ?? []}
              onChange={(v) => set({ addons: v })}
            />
          </>
        )}
      </Chip>
      <Chip
        icon={<FolderKanban />}
        label="Project"
        value={picked(filters.projectIds, projects)}
        active={!!filters.projectIds?.length}
        onClear={() => set({ projectIds: undefined })}
      >
        <OptionList
          options={projects}
          selected={filters.projectIds ?? []}
          onChange={(v) => set({ projectIds: v })}
          searchable
        />
      </Chip>
      <Chip
        icon={<MessageSquare />}
        label="Chat"
        value={picked(filters.sessionIds, chats)}
        active={!!filters.sessionIds?.length}
        onClear={() => set({ sessionIds: undefined })}
        wide
      >
        <OptionList
          options={chats}
          selected={filters.sessionIds ?? []}
          onChange={(v) => set({ sessionIds: v })}
          searchable
        />
      </Chip>
      <Chip
        icon={<Calendar />}
        label="Date"
        value={date ? (DATE_LABEL[date] ?? 'Custom') : undefined}
        active={!!date}
        onClear={() => set({ from: undefined, to: undefined })}
      >
        <Choice
          options={Object.entries(DATE_LABEL).map(([value, l]) => ({ value, label: l }))}
          value={date}
          onChange={(v) => {
            const r = v ? dateRange(v) : {}
            set({ from: r.from, to: r.to })
          }}
        />
      </Chip>
      {/* Provider (Phase 9a): once the library has images from more than one. */}
      {(providers.length > 1 || !!filters.providers?.length) && (
        <Chip
          icon={<Server />}
          label="Provider"
          value={picked(filters.providers, providers)}
          active={!!filters.providers?.length}
          onClear={() => set({ providers: undefined })}
        >
          <OptionList
            options={providers}
            selected={filters.providers ?? []}
            onChange={(v) => set({ providers: v })}
          />
        </Chip>
      )}
      <Chip
        icon={<Cpu />}
        label="Model"
        value={picked(filters.models, models)}
        active={!!filters.models?.length}
        onClear={() => set({ models: undefined })}
        wide
      >
        <OptionList
          options={models}
          selected={filters.models ?? []}
          onChange={(v) => set({ models: v })}
          searchable
        />
      </Chip>
      <Chip
        icon={<Tag />}
        label="Tags"
        value={picked(filters.tags, tags)}
        active={!!filters.tags?.length}
        onClear={() => set({ tags: undefined, tagMode: undefined })}
      >
        <OptionList
          options={tags}
          selected={filters.tags ?? []}
          onChange={(v) => set({ tags: v })}
          searchable
          empty="No tags yet"
        />
        {(filters.tags?.length ?? 0) > 1 && (
          <div className="mt-1 flex gap-1 border-t border-border px-1 pt-1.5 text-[12px]">
            {(['any', 'all'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={(filters.tagMode ?? 'any') === m}
                onClick={() => set({ tagMode: m === 'any' ? undefined : 'all' })}
                className={cn(
                  'rounded px-2 py-0.5 hover:bg-hover',
                  (filters.tagMode ?? 'any') === m && 'bg-selected font-medium'
                )}
              >
                {m === 'any' ? 'Any of them' : 'All of them'}
              </button>
            ))}
          </div>
        )}
      </Chip>
      <Chip
        icon={<Library />}
        label="Collection"
        value={picked(filters.collectionIds, collections)}
        active={!!filters.collectionIds?.length}
        onClear={() => set({ collectionIds: undefined })}
      >
        <OptionList
          options={collections}
          selected={filters.collectionIds ?? []}
          onChange={(v) => set({ collectionIds: v })}
          searchable
          empty="No collections yet"
        />
        {onManageCollections && (
          <button
            type="button"
            onClick={onManageCollections}
            className="mt-1 w-full rounded border-t border-border px-2 pt-1.5 pb-1 text-left text-[12.5px] text-primary hover:bg-hover"
            data-manage-collections
          >
            Manage collections…
          </button>
        )}
      </Chip>
      <Chip
        icon={<Ratio />}
        label="Size"
        value={picked([...(filters.shapes ?? []), ...(filters.sizes ?? [])], [...shapes, ...sizes])}
        active={!!filters.shapes?.length || !!filters.sizes?.length}
        onClear={() => set({ shapes: undefined, sizes: undefined })}
      >
        <OptionList
          options={shapes}
          selected={filters.shapes ?? []}
          onChange={(v) => set({ shapes: v as Shape[] })}
        />
        {sizes.length > 0 && (
          <>
            <div className="mt-1 border-t border-border px-2 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
              Exact size
            </div>
            <OptionList
              options={sizes}
              selected={filters.sizes ?? []}
              onChange={(v) => set({ sizes: v })}
            />
          </>
        )}
      </Chip>
      <Chip
        icon={<Star />}
        label="Rating"
        value={filters.minRating ? `${'★'.repeat(filters.minRating)}+` : undefined}
        active={!!filters.minRating}
        onClear={() => set({ minRating: undefined })}
      >
        <Choice
          options={[1, 2, 3, 4, 5].map((r) => ({
            value: String(r),
            label: `${'★'.repeat(r)}${r < 5 ? ' or more' : ''}`
          }))}
          value={filters.minRating ? String(filters.minRating) : null}
          onChange={(v) => set({ minRating: v ? Number(v) : undefined })}
        />
      </Chip>
      <Toggle
        icon={<Star />}
        label="Favorites"
        on={!!filters.favorites}
        count={result.facets.favorites}
        onChange={(on) => set({ favorites: on })}
      />
      <Toggle
        icon={<GitBranch />}
        label="Has edits"
        on={!!filters.hasEdits}
        count={result.facets.hasEdits}
        onChange={(on) => set({ hasEdits: on })}
      />
      {(result.facets.animated > 0 || filters.animated) && (
        <Toggle
          icon={<Film />}
          label="Animated"
          on={!!filters.animated}
          count={result.facets.animated}
          onChange={(on) => set({ animated: on })}
        />
      )}
      {(result.facets.missing > 0 || filters.missing) && (
        <Toggle
          icon={<ImageOff />}
          label="Missing files"
          on={!!filters.missing}
          count={result.facets.missing}
          onChange={(on) => set({ missing: on })}
        />
      )}
      {(result.facets.media.video > 0 || filters.media?.length) && (
        <Chip
          icon={<Layers />}
          label="Type"
          value={filters.media?.length ? filters.media.join(', ') : undefined}
          active={!!filters.media?.length}
          onClear={() => set({ media: undefined })}
        >
          <OptionList
            options={options(result, 'media', (m) => (m === 'video' ? 'Videos' : 'Images'))}
            selected={filters.media ?? []}
            onChange={(v) => set({ media: v as ('image' | 'video')[] })}
          />
        </Chip>
      )}
      {n > 0 && (
        <button
          type="button"
          onClick={() => onChange({})}
          className="ml-1 h-7 rounded-full px-2 text-[12.5px] text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          Clear all
        </button>
      )}
    </div>
  )
}
