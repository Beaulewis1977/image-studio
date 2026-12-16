// A project's page (Phase 5): its name, color and icon; description; the
// instructions added to every Chat-mode request; its default options (over
// the global ones; a chat's own choices win over them); its reference images
// (Always: in every new message; Available: one click in the composer); and
// its chats with what they cost.

import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { FolderKanban, ImagePlus, SquarePen, Trash2, X } from 'lucide-react'
import type { ProjectPatch } from '@shared/api'
import { layerOptions, sendOptionsFrom } from '@shared/chat'
import type { Project, ProjectDefaults, ProjectReference } from '@shared/entities'
import { formatRelative, formatUsd, plural } from '@shared/format'
import { coerceEffort, coerceImageOptions } from '@shared/options'
import type { ModelKind, ModelRef } from '@shared/providers/types'
import { api, errorMessage } from '@/lib/api'
import { ASSET_DRAG, imageUrl } from '@/lib/attachments'
import { imageCapsOf, modelInfo, useCatalog } from '@/lib/models'
import { newChatIn, trashProject } from '@/lib/row-actions'
import { openSession, reloadLists, useApp, useScreenRequest } from '@/lib/store'
import { cn } from '@/lib/utils'
import { EmptyState } from '@/components/EmptyState'
import { PresetList } from '@/components/PresetList'
import { ModelPicker } from '@/components/models/ModelPicker'
import { ProjectDot, ProjectIcon } from '@/components/brand'
import { PROJECT_COLOR_NAMES, PROJECT_ICONS } from '@/lib/project-style'
import { CountControl, QualityControl, SizeControl } from '@/components/settings/GenerationControls'
import { PrintControl } from '@/components/print/PrintControl'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { SkillsChip } from '@/components/chat/SkillsChip'
import { RoleFields } from '@/components/chat/RoleFields'
import { projectNamePattern } from '@shared/settings-schema'

function save(id: string, patch: ProjectPatch): Promise<void> {
  return api.updateProject(id, patch).then(
    () => reloadLists(),
    (e: unknown) => {
      toast.error('Not saved', { description: errorMessage(e) })
    }
  )
}

function Section({
  title,
  hint,
  children
}: {
  title: string
  hint?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="border-t border-border py-5" aria-label={title}>
      <h2 className="text-[13px] font-semibold">{title}</h2>
      {hint && <p className="mt-0.5 mb-3 text-[12.5px] text-muted-foreground">{hint}</p>}
      {!hint && <div className="mb-3" />}
      {children}
    </section>
  )
}

/** A text that's saved when you leave it. */
function TextBox({
  value,
  label,
  placeholder,
  rows,
  max,
  onSave
}: {
  value: string
  label: string
  placeholder?: string
  rows: number
  max: number
  onSave: (v: string) => void
}) {
  // Shown with key={value}: a change from elsewhere starts it again.
  const [text, setText] = useState(value)
  return (
    <textarea
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onSave(text)}
      aria-label={label}
      placeholder={placeholder}
      rows={rows}
      maxLength={max}
      className="block w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-[13px] outline-none placeholder:text-subtle-foreground focus:ring-2 focus:ring-ring/50"
    />
  )
}

function DefaultRow({
  label,
  set,
  onClear,
  children
}: {
  label: string
  /** The project sets it (else it's the global default). */
  set: boolean
  onClear: () => void
  children: ReactNode
}) {
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-3 py-1" data-project-default={label}>
      <div className="w-36 shrink-0 text-[13px]">{label}</div>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
      {set ? (
        <button
          type="button"
          onClick={onClear}
          className="text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Use the global default
        </button>
      ) : (
        <span className="text-2xs text-subtle-foreground">Global default</span>
      )}
    </div>
  )
}

function Defaults({ project }: { project: Project }) {
  const settings = useApp((s) => s.settings)
  const catalog = useCatalog()
  const d: ProjectDefaults = project.defaults ?? {}
  const eff = layerOptions(sendOptionsFrom(settings), d)
  const imageInfo = modelInfo(catalog, eff.imageModel)
  const caps = imageCapsOf(catalog, eff.imageModel)
  const label = imageInfo?.label ?? eff.imageModel.model
  const put = (next: ProjectDefaults): void => void save(project.id, { defaults: next })
  const setImage = (patch: Partial<typeof eff.image>): void =>
    put({ ...d, image: { ...(d.image ?? {}), ...patch } })
  const clearImage = (k: keyof typeof eff.image): void => {
    const image = { ...(d.image ?? {}) }
    delete image[k]
    const next: ProjectDefaults = { ...d, image }
    if (!Object.keys(image).length) delete next.image
    put(next)
  }
  const clear = (...ks: (keyof ProjectDefaults)[]): void => {
    const next = { ...d }
    for (const k of ks) delete next[k]
    put(next)
  }
  const pick = (kind: ModelKind, r: ModelRef): void => {
    if (kind === 'chat') {
      const e = coerceEffort(eff.reasoningEffort, modelInfo(catalog, r)?.chat)
      put({ ...d, chatModel: r, ...(d.reasoningEffort ? { reasoningEffort: e.value } : {}) })
    } else if (kind === 'video') put({ ...d, videoModel: r })
    else {
      const c = coerceImageOptions(eff.image, imageCapsOf(catalog, r), modelInfo(catalog, r)?.label)
      const image = { ...(d.image ?? {}) }
      for (const k of Object.keys(image) as (keyof typeof image)[])
        (image as Record<string, unknown>)[k] = c.value[k]
      put({ ...d, imageModel: r, ...(Object.keys(image).length ? { image } : {}) })
      if (c.changes.length) toast('Adjusted', { description: c.changes.join(' · ') })
    }
  }
  return (
    <div className="divide-y divide-border/60" data-project-defaults>
      <DefaultRow label="Mode" set={!!d.mode} onClear={() => clear('mode')}>
        <Segmented
          ariaLabel="Mode"
          value={eff.mode}
          onChange={(mode) => put({ ...d, mode })}
          options={[
            { value: 'chat', label: 'Chat' },
            { value: 'direct', label: 'Direct' },
            { value: 'general', label: 'General' }
          ]}
        />
      </DefaultRow>
      <DefaultRow
        label="Chat model"
        set={!!d.chatModel || !!d.reasoningEffort}
        onClear={() => clear('chatModel', 'reasoningEffort')}
      >
        <ModelPicker
          kinds={['chat']}
          ariaLabel="Project chat model"
          value={{ chat: eff.chatModel }}
          onPick={pick}
          effort={{
            value: coerceEffort(eff.reasoningEffort, modelInfo(catalog, eff.chatModel)?.chat).value,
            onChange: (reasoningEffort) => put({ ...d, reasoningEffort })
          }}
          className="w-[280px]"
        />
      </DefaultRow>
      <DefaultRow
        label="Create model"
        set={!!d.imageModel || d.videoModel !== undefined}
        onClear={() => clear('imageModel', 'videoModel')}
      >
        <ModelPicker
          kinds={['image', 'video']}
          ariaLabel="Project create model"
          value={{ image: eff.imageModel, video: eff.videoModel }}
          onPick={pick}
          className="w-[280px]"
        />
      </DefaultRow>
      <DefaultRow label="Size" set={d.image?.size !== undefined} onClear={() => clearImage('size')}>
        <SizeControl
          value={eff.image.size}
          caps={caps}
          label={label}
          onChange={(size) => setImage({ size })}
        />
      </DefaultRow>
      <DefaultRow label="Print size" set={!!d.print} onClear={() => clear('print')}>
        <PrintControl
          value={d.print ?? undefined}
          image={eff.image}
          caps={caps}
          width={250}
          onChange={(print, size) => {
            if (!print) return clear('print')
            put({ ...d, print, image: { ...(d.image ?? {}), ...(size ? { size } : {}) } })
          }}
        />
      </DefaultRow>
      <DefaultRow
        label="Quality"
        set={d.image?.quality !== undefined}
        onClear={() => clearImage('quality')}
      >
        <QualityControl
          value={eff.image.quality}
          caps={caps}
          label={label}
          onChange={(quality) => setImage({ quality })}
        />
      </DefaultRow>
      <DefaultRow
        label="Images per message"
        set={d.image?.count !== undefined}
        onClear={() => clearImage('count')}
      >
        <CountControl
          value={eff.image.count}
          max={caps.maxCount}
          onChange={(count) => setImage({ count })}
        />
      </DefaultRow>
      <DefaultRow label="Skills" set={!!d.skills?.length} onClear={() => clear('skills')}>
        <SkillsChip
          opts={{ ...eff, mode: eff.mode === 'direct' ? 'chat' : eff.mode }}
          images={0}
          layered={false}
          onPin={(skills) => put({ ...d, skills })}
        />
      </DefaultRow>
      <DefaultRow
        label="Image tools"
        set={d.appImageTools !== undefined}
        onClear={() => clear('appImageTools')}
      >
        <label className="flex items-start gap-2 text-[13px]" data-app-image-tools>
          <Checkbox
            checked={!!eff.appImageTools}
            onCheckedChange={(v) => put({ ...d, appImageTools: v === true })}
            aria-label="Use the app’s image tools"
          />
          <span>
            Use the app’s image tools
            <span className="block text-2xs text-muted-foreground">
              Needed for file names from the chat model; no partial previews.
            </span>
          </span>
        </label>
      </DefaultRow>
      <DefaultRow label="File names" set={!!d.namePattern} onClear={() => clear('namePattern')}>
        <NamePatternField
          key={d.namePattern ?? ''}
          value={d.namePattern ?? ''}
          placeholder={settings.library.namePattern}
          onSave={(namePattern) =>
            namePattern ? put({ ...d, namePattern }) : clear('namePattern')
          }
        />
      </DefaultRow>
    </div>
  )
}

/** A project's own library name pattern (Phase 14a): {n} isn't required (a taken name gets a suffix). */
function NamePatternField({
  value,
  placeholder,
  onSave
}: {
  value: string
  placeholder: string
  onSave: (v: string) => void
}) {
  const [v, setV] = useState(value)
  const r = v.trim() ? projectNamePattern.safeParse(v.trim()) : null
  const problem = r && !r.success ? (r.error.issues[0]?.message ?? 'Not a usable pattern') : null
  return (
    <div className="w-[280px]">
      <Input
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          if (!problem && v.trim() !== value) onSave(v.trim())
        }}
        placeholder={placeholder}
        aria-label="Project file name pattern"
        className="h-8 font-mono text-xs"
        data-project-name-pattern
      />
      <span
        className={cn(
          'mt-1 block text-2xs',
          problem ? 'text-destructive' : 'text-muted-foreground'
        )}
      >
        {problem ??
          'Empty: Settings → Library & files. {project} {session} {date} {time} {title} {model} {n}; a taken name gets a suffix.'}
      </span>
    </div>
  )
}

function References({ project }: { project: Project }) {
  const refs = project.references ?? []
  const [over, setOver] = useState(false)
  const put = (next: ProjectReference[]): void => void save(project.id, { references: next })
  const add = (ids: string[]): void => {
    const fresh = ids.filter((id) => !refs.some((r) => r.assetId === id))
    if (!fresh.length) return
    if (refs.length + fresh.length > 16) {
      toast.error('Up to 16 project images')
      return
    }
    put([...refs, ...fresh.map((assetId) => ({ assetId, use: 'always' as const }))])
  }
  const pickFiles = (): void => {
    void api.attachFiles().then((rs) => {
      for (const r of rs) if (!r.ok) toast.error(`${r.name} wasn’t added`, { description: r.error })
      // A copy without location goes when "Remove location" is on (Settings → Edits).
      add(rs.flatMap((r) => (r.ok && !r.doc ? [r.noLocation?.id ?? r.asset.id] : [])))
    })
  }
  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(ASSET_DRAG)) {
          e.preventDefault()
          setOver(true)
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false)
        const id = e.dataTransfer.getData(ASSET_DRAG)
        if (id) {
          e.preventDefault()
          add([id])
        }
      }}
      className={cn('rounded-lg', over && 'ring-2 ring-primary/40')}
      data-project-references
    >
      <div className="flex flex-wrap gap-3">
        {refs.map((r) => (
          <div key={r.assetId} className="w-36" data-project-ref={r.assetId}>
            <div className="checkerboard relative h-24 overflow-hidden rounded-lg border border-border bg-surface">
              <img
                src={imageUrl(r.assetId, 'thumb-256')}
                alt=""
                className="size-full object-cover"
              />
              <button
                type="button"
                onClick={() => put(refs.filter((x) => x.assetId !== r.assetId))}
                aria-label="Remove from the project (the image stays in the gallery)"
                title="Remove from the project (the image stays in the gallery)"
                className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
              >
                <X className="size-3" />
              </button>
            </div>
            <Segmented
              ariaLabel="When it goes"
              value={r.use}
              onChange={(use) =>
                put(refs.map((x) => (x.assetId === r.assetId ? { ...x, use } : x)))
              }
              options={[
                {
                  value: 'always',
                  label: 'Always',
                  title: 'In every new message (remove it for one message in the composer)'
                },
                {
                  value: 'available',
                  label: 'Available',
                  title: 'A one-click chip in the composer'
                }
              ]}
              className="mt-1.5"
            />
            <RoleFields
              purpose={r.purpose}
              note={r.note}
              onChange={({ purpose, note }) =>
                put(
                  refs.map((x) => {
                    if (x.assetId !== r.assetId) return x
                    const { purpose: _p, note: _n, ...rest } = x
                    return { ...rest, ...(purpose ? { purpose } : {}), ...(note ? { note } : {}) }
                  })
                )
              }
            />
          </div>
        ))}
        <button
          type="button"
          onClick={pickFiles}
          className="flex h-24 w-36 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border text-[12px] text-muted-foreground hover:border-border-strong hover:text-foreground"
        >
          <ImagePlus className="size-4" />
          Add images…
        </button>
      </div>
      <p className="mt-2 text-2xs text-subtle-foreground">
        Or drag an image here from a chat. Always images count in each message’s estimate.
      </p>
    </div>
  )
}

/** The project's name, saved when you leave it (Enter too); blank puts it back. */
function NameField({ project }: { project: Project }) {
  const [name, setName] = useState(project.name)
  return (
    <input
      value={name}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => {
        const t = name.trim()
        if (!t) setName(project.name)
        else if (t !== project.name) void save(project.id, { name: t })
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      aria-label="Project name"
      maxLength={120}
      className="min-w-0 flex-1 rounded-md bg-transparent px-1 text-xl font-semibold tracking-[-0.01em] outline-none hover:bg-hover focus:bg-background focus:ring-2 focus:ring-ring/50"
    />
  )
}

export function ProjectView() {
  const id = useApp((s) => s.projectId)
  const project = useApp((s) => s.projects.find((p) => p.id === id))
  const sessions = useApp((s) => s.sessions)
  // "Rename this project" from the command palette: its name field, selected.
  useScreenRequest(
    (r) => r.kind === 'rename-project' && r.id === id,
    () => {
      const el = document.querySelector<HTMLInputElement>('input[aria-label="Project name"]')
      el?.focus()
      el?.select()
    }
  )
  if (!project)
    return (
      <main className="h-full bg-background">
        <EmptyState icon={<FolderKanban />} title="This project isn’t here any more">
          It may have been moved to the Trash.
        </EmptyState>
      </main>
    )
  const chats = sessions
    .filter((s) => s.projectId === project.id)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const total = chats.reduce((sum, s) => sum + (s.costUsd ?? 0), 0)
  const unknown = chats.some((s) => s.costUnknown)
  return (
    <main aria-label="Project" className="flex h-full flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-y-auto" data-nav-scroll="main">
        <div className="mx-auto max-w-3xl px-8 py-6">
          <div className="flex items-center gap-3">
            <ProjectIcon icon={project.icon} color={project.color} className="size-6" />
            <NameField key={`${project.id}:${project.name}`} project={project} />
            <Button size="sm" variant="secondary" onClick={() => newChatIn(project.id)}>
              <SquarePen /> New chat
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-1" role="radiogroup" aria-label="Color">
              {PROJECT_COLOR_NAMES.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={project.color === c}
                  aria-label={c}
                  onClick={() => void save(project.id, { color: c })}
                  className={cn(
                    'flex size-6 items-center justify-center rounded-full',
                    project.color === c ? 'ring-2 ring-ring' : 'hover:bg-hover'
                  )}
                >
                  <ProjectDot color={c} className="size-3" />
                </button>
              ))}
            </div>
            <div className="flex items-center gap-0.5" role="radiogroup" aria-label="Icon">
              {Object.entries(PROJECT_ICONS).map(([k, I]) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={project.icon === k}
                  aria-label={k}
                  onClick={() => void save(project.id, { icon: k })}
                  className={cn(
                    'flex size-7 items-center justify-center rounded-md text-muted-foreground',
                    project.icon === k ? 'bg-selected text-foreground' : 'hover:bg-hover'
                  )}
                >
                  <I className="size-3.5" />
                </button>
              ))}
            </div>
          </div>
          <div className="mt-4">
            <TextBox
              key={`d:${project.id}:${project.description ?? ''}`}
              value={project.description ?? ''}
              label="Description"
              placeholder="What this project is for (only for you)"
              rows={2}
              max={2000}
              onSave={(description) => void save(project.id, { description })}
            />
          </div>

          <Section
            title="Instructions"
            hint="Added to every Chat-mode message in this project, after your own instructions in Settings → Chat model. Not added in Direct mode, which sends your exact words."
          >
            <TextBox
              key={`i:${project.id}:${project.instructions ?? ''}`}
              value={project.instructions ?? ''}
              label="Project instructions"
              placeholder="e.g. Brand colors: deep green and cream. The mascot is a friendly fox in a barista apron."
              rows={5}
              max={20_000}
              onSave={(instructions) => void save(project.id, { instructions })}
            />
          </Section>

          <Section
            title="Defaults"
            hint="New chats in this project start with these (over the global defaults). A chat’s own choices in its composer win."
          >
            <Defaults project={project} />
          </Section>

          <Section
            title="Reference images"
            hint="Always: added to every new message as a reference (you can remove one for a message). Available: a one-click chip in the composer. The images themselves are never moved or changed."
          >
            <References project={project} />
          </Section>

          <Section
            title="Style presets"
            hint="Only in this project’s chats (with the presets for every chat, from Settings → Style presets)."
          >
            <PresetList projectId={project.id} />
          </Section>

          <Section
            title={`Chats · ${plural(chats.length, 'chat')}`}
            hint={
              chats.length
                ? `Spent in this project: ${formatUsd(total)}${unknown ? ' (some prices unknown)' : ''}.`
                : undefined
            }
          >
            {chats.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">
                No chats yet. Start one, or drag a chat onto the project in the sidebar.
              </p>
            ) : (
              <ul className="grid grid-cols-2 gap-2" data-project-chats>
                {chats.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => openSession(s.id)}
                      className="w-full rounded-lg border border-border bg-card px-3 py-2.5 text-left shadow-card transition-colors hover:border-border-strong"
                    >
                      <div className="truncate text-[13px] font-medium">{s.title}</div>
                      <div className="mt-0.5 text-2xs text-muted-foreground">
                        {formatRelative(s.updatedAt)} · {plural(s.messageCount, 'message')}
                        {s.costUsd ? ` · ${formatUsd(s.costUsd)}` : ''}
                        {s.archived && ' · archived'}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <div className="border-t border-border pt-5">
            <Button variant="ghost" size="sm" onClick={() => trashProject(project)}>
              <Trash2 /> Move project to Trash
            </Button>
            <p className="mt-1 text-2xs text-subtle-foreground">
              Its chats and presets go with it; its images stay in the gallery. You can restore it
              from the Trash.
            </p>
          </div>
        </div>
      </div>
    </main>
  )
}
