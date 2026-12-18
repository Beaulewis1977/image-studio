// The command palette (Ctrl+K): jump to any chat, project, image or screen,
// any Settings section or setting, and run actions. Shell adapted from Claude
// Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { SearchHit } from '@shared/chat'
import type { ImageHit } from '@shared/gallery'
import { revealImage } from '@/lib/gallery'
import { Command } from 'cmdk'
import { Dialog as D } from 'radix-ui'
import { toast } from 'sonner'
import {
  FolderOpen,
  Images,
  FolderLock,
  Layers,
  Keyboard,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  PlugZap,
  RefreshCw,
  Settings,
  SquarePen,
  Sun,
  Trash2,
  Archive,
  Palette,
  FolderPlus,
  Wallet
} from 'lucide-react'
import { createProject, projectActions, sessionActions } from '@/lib/row-actions'
import type { MenuAction } from './ActionMenu'
import { SECTIONS, SETTINGS, sectionDef, subsectionTitle } from '@shared/settings-registry'
import type { ThemePref } from '@shared/types'
import { api, errorMessage } from '@/lib/api'
import { applySettingsPatch, openSettingsTarget } from '@/lib/settings-actions'
import { openProject, openSession, refreshModels, requestScreen, useApp } from '@/lib/store'
import { MOD } from '@/lib/utils'
import { onPhone } from '@/lib/platform'
import { testConnection } from '@/lib/account'
import { approveFolderFlow } from '@/lib/files'
import { ProjectDot } from './brand'
import { Shortcut } from './ui/kbd'

function Item({
  icon,
  children,
  shortcut,
  onSelect,
  value,
  keywords,
  hint
}: {
  icon?: ReactNode
  children: ReactNode
  shortcut?: string
  onSelect: () => void
  value: string
  keywords?: string[]
  hint?: ReactNode
}) {
  return (
    <Command.Item
      value={value}
      keywords={keywords}
      onSelect={onSelect}
      className="flex h-9 cursor-default items-center gap-2.5 rounded-md px-2.5 text-[13px] text-foreground/90 data-[selected=true]:bg-hover data-[selected=true]:text-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 truncate text-2xs text-subtle-foreground">{hint}</span>}
      {shortcut && <Shortcut keys={shortcut} />}
    </Command.Item>
  )
}

const groupClass =
  '[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-subtle-foreground'

export function CommandPalette() {
  const open = useApp((s) => s.paletteOpen)
  const set = useApp((s) => s.set)
  return (
    <D.Root open={open} onOpenChange={(o) => set({ paletteOpen: o })}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/30 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <D.Content
          className="fixed top-[14vh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-[620px] -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]"
          aria-describedby={undefined}
        >
          <D.Title className="sr-only">Command palette</D.Title>
          <PaletteBody />
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

function PaletteBody() {
  const sessions = useApp((s) => s.sessions)
  const projects = useApp((s) => s.projects)
  const set = useApp((s) => s.set)
  const keys = useApp((s) => s.keys)
  const [search, setSearch] = useState('')
  /** "Open setting…": the palette lists the settings instead. */
  const [page, setPage] = useState<'root' | 'settings'>('root')
  const inputRef = useRef<HTMLInputElement>(null)
  // Chats whose messages match (searched in the main process, a moment after you stop typing).
  const [found, setFound] = useState<{ q: string; hits: SearchHit[] }>({ q: '', hits: [] })
  useEffect(() => {
    const q = search.trim()
    if (page !== 'root' || q.length < 2) return
    // A search that's been replaced by a newer one is ignored when it answers late.
    let current = true
    const t = window.setTimeout(() => {
      api.searchSessions(q).then(
        (hits) => {
          if (current) setFound({ q, hits: hits.filter((h) => h.snippet) })
        },
        () => undefined
      )
    }, 200)
    return () => {
      current = false
      window.clearTimeout(t)
    }
  }, [search, page])
  const messageHits = found.q === search.trim() ? found.hits : []
  // Images whose name, prompt or tags match (the gallery's index in the main process).
  const [images, setImages] = useState<{ q: string; hits: ImageHit[] }>({ q: '', hits: [] })
  useEffect(() => {
    const q = search.trim()
    if (page !== 'root' || q.length < 2) return
    let current = true
    const t = window.setTimeout(() => {
      api.searchImages(q).then(
        (hits) => {
          if (current) setImages({ q, hits })
        },
        () => undefined
      )
    }, 150)
    return () => {
      current = false
      window.clearTimeout(t)
    }
  }, [search, page])
  const imageHits = images.q === search.trim() ? images.hits : []
  const openPage = (p: 'root' | 'settings'): void => {
    setSearch('')
    setPage(p)
    // A click on the item takes the focus: give it back to the search.
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  // The screen you're on: its own actions (rename, pin, archive, move…),
  // the same as its ⋯ menu (Phase 8).
  const view = useApp((s) => s.view)
  const sessionId = useApp((s) => s.sessionId)
  const projectId = useApp((s) => s.projectId)
  const chat = view === 'session' ? sessions.find((s) => s.id === sessionId) : undefined
  const project = view === 'project' ? projects.find((p) => p.id === projectId) : undefined
  const here: { heading: string; name: string; actions: MenuAction[] } | null = chat
    ? {
        heading: 'This chat',
        name: chat.title,
        actions: sessionActions(
          chat,
          () => requestScreen({ kind: 'rename-chat', id: chat.id }),
          false
        )
      }
    : project
      ? {
          heading: 'This project',
          name: project.name,
          actions: projectActions(project, () =>
            requestScreen({ kind: 'rename-project', id: project.id })
          )
        }
      : null
  const run = (fn: () => void) => () => {
    set({ paletteOpen: false })
    // Let the dialog close before moving focus.
    setTimeout(fn, 10)
  }
  const setTheme = (theme: ThemePref) =>
    run(() => {
      void applySettingsPatch({ theme }).catch((e: unknown) =>
        toast.error('Couldn’t change the theme', { description: errorMessage(e) })
      )
    })
  const test = run(() => {
    if (!keys?.api) {
      openSettingsTarget('account.api-key')
      return
    }
    void testConnection()
  })

  const recent = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

  return (
    <Command
      loop
      label="Command palette"
      className="flex max-h-[min(520px,70vh)] flex-col"
      onKeyDown={(e) => {
        if (page !== 'root' && e.key === 'Backspace' && !search) {
          e.preventDefault()
          openPage('root')
        }
      }}
    >
      <Command.Input
        ref={inputRef}
        value={search}
        onValueChange={setSearch}
        placeholder={page === 'settings' ? 'Search settings…' : 'Type a command or search…'}
        className="h-12 w-full shrink-0 border-b border-border bg-transparent px-4 text-[14px] outline-none placeholder:text-subtle-foreground"
      />
      <Command.List className="min-h-0 flex-1 overflow-y-auto p-1.5">
        <Command.Empty className="px-3 py-6 text-center text-[13px] text-muted-foreground">
          Nothing found. Try other words: chats are found by their title and by what was said,
          images by their name, prompt and tags.
        </Command.Empty>

        {page === 'settings' ? (
          <Command.Group heading="Settings" className={groupClass}>
            {SECTIONS.map((s) => (
              <Item
                key={s.id}
                value={`section ${s.title}`}
                keywords={s.keywords}
                icon={<Settings />}
                onSelect={run(() => openSettingsTarget(s.id))}
              >
                {s.title}
              </Item>
            ))}
            {SETTINGS.map((d) => (
              <Item
                key={d.id}
                value={`setting ${d.label} ${d.id}`}
                keywords={[...(d.keywords ?? []), d.description ?? '']}
                hint={`${sectionDef(d.section)?.title ?? ''}${d.sub ? ` › ${subsectionTitle(d.sub)}` : ''}`}
                onSelect={run(() => openSettingsTarget(d.id))}
              >
                {d.label}
              </Item>
            ))}
          </Command.Group>
        ) : (
          <>
            <Command.Group heading="Go to" className={groupClass}>
              <Item
                value="new chat"
                icon={<SquarePen />}
                shortcut={`${MOD}+N`}
                onSelect={run(() => set({ view: 'home' }))}
              >
                New chat
              </Item>
              <Item
                value="new project folder"
                icon={<FolderPlus />}
                onSelect={run(() => void createProject())}
              >
                New project
              </Item>
              <Item
                value="gallery"
                icon={<Images />}
                onSelect={run(() => set({ view: 'gallery' }))}
              >
                Gallery
              </Item>
              <Item
                value="files folders explorer browse approved pc"
                icon={<FolderOpen />}
                onSelect={run(() => set({ view: 'files' }))}
              >
                Files
              </Item>
              <Item
                value="approve a folder file access read-only"
                icon={<FolderLock />}
                onSelect={run(() => void approveFolderFlow())}
              >
                Approve a folder…
              </Item>
              <Item
                value="batch spreadsheet csv recipes jobs chunks"
                icon={<Layers />}
                onSelect={run(() => set({ view: 'batch' }))}
              >
                Batch
              </Item>
              <Item
                value="billing credit budget spend match my balance costs"
                icon={<Wallet />}
                onSelect={run(() => set({ view: 'billing' }))}
              >
                Billing
              </Item>
              <Item
                value="archived chats"
                icon={<Archive />}
                onSelect={run(() => set({ view: 'archived' }))}
              >
                Archived
              </Item>
              <Item
                value="trash deleted restore"
                icon={<Trash2 />}
                onSelect={run(() => set({ view: 'trash' }))}
              >
                Trash
              </Item>
              <Item
                value="settings"
                icon={<Settings />}
                shortcut={`${MOD}+,`}
                onSelect={run(() => set({ view: 'settings' }))}
              >
                Settings
              </Item>
              <Item value="open setting" icon={<Settings />} onSelect={() => openPage('settings')}>
                Open a setting…
              </Item>
            </Command.Group>

            {projects.length > 0 && (
              <Command.Group heading="Projects" className={groupClass}>
                {projects.map((p) => (
                  <Item
                    key={p.id}
                    value={`project ${p.name} ${p.id}`}
                    icon={<ProjectDot color={p.color} className="mx-1" />}
                    onSelect={run(() => openProject(p.id))}
                  >
                    {p.name}
                  </Item>
                ))}
              </Command.Group>
            )}

            {imageHits.length > 0 && (
              <Command.Group heading="Images" className={groupClass} data-image-hits>
                {imageHits.map((h) => (
                  <Item
                    key={h.id}
                    // The search words are part of its value, so the palette's own filter keeps it.
                    value={`image ${search} ${h.id}`}
                    icon={
                      <img
                        src={`studio-asset://${h.id}/thumb-256`}
                        alt=""
                        className="size-6 rounded object-cover"
                      />
                    }
                    hint={h.snippet}
                    onSelect={run(() => {
                      revealImage(h.id, h.origin)
                      set({ view: 'gallery' })
                    })}
                  >
                    {h.name || 'Untitled'}
                  </Item>
                ))}
              </Command.Group>
            )}

            {messageHits.length > 0 && (
              <Command.Group heading="In messages" className={groupClass} data-message-hits>
                {messageHits.map((h) => (
                  <Item
                    key={`${h.sessionId}:${h.messageId ?? ''}`}
                    // The search words are part of its value, so the palette's own filter keeps it.
                    value={`message ${search} ${h.sessionId}`}
                    icon={<MessageSquare />}
                    hint={h.snippet}
                    onSelect={run(() => openSession(h.sessionId, h.messageId))}
                  >
                    {h.title}
                  </Item>
                ))}
              </Command.Group>
            )}
            {recent.length > 0 && (
              <Command.Group heading="Chats" className={groupClass}>
                {recent.map((s) => (
                  <Item
                    key={s.id}
                    value={`chat ${s.title} ${s.id}`}
                    icon={<MessageSquare />}
                    hint={
                      s.archived ? 'Archived' : projects.find((p) => p.id === s.projectId)?.name
                    }
                    onSelect={run(() => openSession(s.id))}
                  >
                    {s.title}
                  </Item>
                ))}
              </Command.Group>
            )}

            {here && (
              <Command.Group heading={here.heading} className={groupClass} data-here-actions>
                {here.actions
                  .filter((a) => !a.disabled)
                  .map((a) => (
                    <Item
                      key={a.key}
                      value={`${here.heading} ${a.label} ${here.name}`}
                      icon={a.icon}
                      hint={here.name}
                      onSelect={run(a.onSelect)}
                    >
                      {a.label}
                    </Item>
                  ))}
              </Command.Group>
            )}

            <Command.Group heading="Actions" className={groupClass}>
              <Item value="test connection openai key" icon={<PlugZap />} onSelect={test}>
                Test the OpenAI connection
              </Item>
              <Item
                value="refresh models list"
                icon={<RefreshCw />}
                onSelect={run(() => {
                  void refreshModels().then((m) =>
                    m.error
                      ? toast.error(m.error.title, { description: m.error.message })
                      : toast.success('Models list updated')
                  )
                })}
              >
                Refresh the models list
              </Item>
              <Item
                value="open library folder"
                icon={<FolderOpen />}
                onSelect={run(() => void api.openFolder('library'))}
              >
                Open the library folder
              </Item>
              <Item
                value="toggle sidebar"
                icon={<PanelLeft />}
                shortcut={`${MOD}+B`}
                onSelect={run(() => set({ sidebarOpen: !useApp.getState().sidebarOpen }))}
              >
                Show / hide the sidebar
              </Item>
              <Item
                value="style presets new preset"
                icon={<Palette />}
                onSelect={run(() => openSettingsTarget('presets'))}
              >
                Style presets (new, edit)
              </Item>
              {!onPhone() && (
                <Item
                  value="empty the trash delete for good"
                  icon={<Trash2 />}
                  onSelect={run(() => {
                    set({ view: 'trash' })
                    requestScreen({ kind: 'empty-trash' })
                  })}
                >
                  Empty the Trash…
                </Item>
              )}
              <Item
                value="keyboard shortcuts"
                icon={<Keyboard />}
                shortcut="?"
                onSelect={run(() => set({ shortcutsOpen: true }))}
              >
                Keyboard shortcuts
              </Item>
            </Command.Group>

            <Command.Group heading="Theme" className={groupClass}>
              <Item value="theme light" icon={<Sun />} onSelect={setTheme('light')}>
                Light theme
              </Item>
              <Item value="theme dark" icon={<Moon />} onSelect={setTheme('dark')}>
                Dark theme
              </Item>
              <Item value="theme system" icon={<Monitor />} onSelect={setTheme('system')}>
                Follow Windows
              </Item>
            </Command.Group>
          </>
        )}
      </Command.List>
      <div className="flex shrink-0 items-center gap-3 border-t border-border px-3 py-2 text-2xs text-subtle-foreground">
        <span>↑↓ to move</span>
        <span>Enter to open</span>
        {page !== 'root' && <span>Backspace to go back</span>}
        <span className="ml-auto">Esc to close</span>
      </div>
    </Command>
  )
}
