// The sidebar: New chat, Gallery and Trash, then Projects (expandable) with
// their chats, Pinned and Recent chats, and Archived; Settings at the bottom.
// Each chat and project has a ⋯ button (on hover or focus) and a right-click
// menu: Rename (inline, here in the sidebar; F2 too), Pin, Archive, and for
// chats Duplicate, Move to project… and Move to Trash.
// Drag a chat onto a project to move it there (onto Recent: out of its
// project); drag a project onto another to put it before that one.
// Item and Section adapted from Claude Session Dashboard (MIT, Copyright (c)
// 2026 Beau Lewis).

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { create } from 'zustand'
import {
  Archive,
  ChevronRight,
  Images,
  FolderOpen,
  Layers,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pin,
  Plus,
  Settings,
  Search,
  SquarePen,
  Trash2,
  TriangleAlert,
  Wallet
} from 'lucide-react'
import type { SessionActivity } from '@shared/chat'
import type { Project, Session } from '@shared/entities'
import { useChats } from '@/lib/chat'
import {
  createProject,
  moveSessionTo,
  placeProject,
  projectActions,
  renameProject,
  renameSession,
  sessionActions,
  sidebarProjects
} from '@/lib/row-actions'
import { projectChatOrder } from '@/lib/sidebar-order'
import { openProject, openSession, useApp } from '@/lib/store'
import { cn, MOD } from '@/lib/utils'
import { ContextActions, DropdownActions, type MenuAction } from './ActionMenu'
import { ProjectIcon } from './brand'
import { Tooltip } from './ui/tooltip'

function Item({
  active,
  icon,
  label,
  count,
  onClick,
  title,
  indent,
  trailing,
  onKeyDown
}: {
  active?: boolean
  icon?: ReactNode
  label: ReactNode
  count?: number
  onClick: () => void
  title?: string
  indent?: boolean
  trailing?: ReactNode
  onKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onKeyDown={onKeyDown}
      title={title}
      aria-current={active ? 'page' : undefined}
      data-row-main
      className={cn(
        'group flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none',
        indent && 'pl-7',
        active
          ? 'bg-selected font-medium text-foreground'
          : 'text-foreground/80 hover:bg-hover hover:text-foreground'
      )}
    >
      {icon && (
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-[15px]">
          {icon}
        </span>
      )}
      {/* In a row with a ⋯ button, the button takes the end of the row on hover or focus. */}
      <span className="min-w-0 flex-1 truncate group-focus-within/row:pr-4 group-hover/row:pr-4 group-data-[menu-open]/row:pr-4">
        {label}
      </span>
      <span className="flex shrink-0 items-center gap-2 group-focus-within/row:opacity-0 group-hover/row:opacity-0 group-data-[menu-open]/row:opacity-0">
        {trailing}
        {count !== undefined && count > 0 && (
          <span className="text-2xs text-subtle-foreground tabular-nums">{count}</span>
        )}
      </span>
    </button>
  )
}

function Section({
  title,
  children,
  storageKey,
  action
}: {
  title: string
  children: ReactNode
  storageKey: string
  /** A small button at the end of the title row (e.g. New project). */
  action?: ReactNode
}) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(`studio.sidebar.${storageKey}`) !== 'closed'
    } catch {
      return true
    }
  })
  const toggle = (): void => {
    setOpen((v) => {
      try {
        localStorage.setItem(`studio.sidebar.${storageKey}`, v ? 'closed' : 'open')
      } catch {
        // per-viewer convenience
      }
      return !v
    })
  }
  return (
    <div className="relative mt-4" data-sidebar-section={storageKey}>
      {action && <div className="absolute top-0 right-0.5 z-10">{action}</div>}
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="group mb-0.5 flex h-6 w-full items-center gap-1 rounded px-2 text-2xs font-medium tracking-wide text-subtle-foreground uppercase hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
      >
        {title}
        <ChevronRight
          className={cn(
            'size-3 opacity-0 transition-[transform,opacity] group-hover:opacity-100 group-focus-visible:opacity-100',
            open && 'rotate-90'
          )}
        />
      </button>
      {open && <div className="space-y-px">{children}</div>}
    </div>
  )
}

/** What the sidebar drags: a chat (to move it into a project) or a project (to reorder). */
const SESSION_DRAG = 'application/x-studio-session'
const PROJECT_DRAG = 'application/x-studio-project'

/** A new project, opened, and renamed in place in the sidebar. */
function newProject(): void {
  void createProject().then((p) => {
    if (p) useRenaming.setState({ key: `project:${p.id}` })
  })
}

/** The sidebar row being renamed (one at a time; a pinned chat in a project shows twice). */
const useRenaming = create<{ key: string | null }>(() => ({ key: null }))

const focusRow = (key: string): void => {
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(key)}"] [data-row-main]`)
      ?.focus()
  )
}

/** The name field that takes a row's place while you rename it. */
function RenameField({
  initial,
  label,
  indent,
  onDone
}: {
  initial: string
  label: string
  indent?: boolean
  /** `to` null: cancelled. `byKey`: Enter or Escape (the focus goes back to the row). */
  onDone: (to: string | null, byKey: boolean) => void
}) {
  const [text, setText] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const finish = (save: boolean, byKey: boolean): void => {
    if (done.current) return
    done.current = true
    onDone(save ? text : null, byKey)
  }
  return (
    <div className={cn('flex h-7 items-center', indent && 'pl-5')}>
      <input
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => finish(true, false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            finish(true, true)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            finish(false, true)
          }
        }}
        aria-label={label}
        maxLength={120}
        className="h-7 w-full min-w-0 rounded-md border border-border bg-background px-2 text-[13px] outline-none focus:ring-2 focus:ring-ring/50"
        data-sidebar-rename
      />
    </div>
  )
}

/**
 * A chat or project in the sidebar, with its menus: a ⋯ button (on hover or
 * focus) and the right-click menu. F2 on it, or Rename in a menu, turns its
 * name into a field (Enter saves, Escape cancels).
 */
function MenuRow({
  rowKey,
  name,
  kind,
  indent,
  actions,
  onRename,
  children
}: {
  /** Unique in the sidebar: the list it's in, and its id. */
  rowKey: string
  name: string
  kind: 'chat' | 'project'
  indent?: boolean
  actions: (startRename: () => void) => MenuAction[]
  onRename: (to: string) => void
  /** The row's button (an Item), given the F2 handler. */
  children: (onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void) => ReactNode
}) {
  const renaming = useRenaming((s) => s.key === rowKey)
  const [menuOpen, setMenuOpen] = useState(false)
  const start = (): void => useRenaming.setState({ key: rowKey })
  const list = actions(start)
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.key === 'F2' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault()
      start()
    }
  }
  return (
    <ContextActions actions={list} disabled={renaming} data-row-context={rowKey}>
      <div
        className="group/row relative"
        data-sidebar-row={rowKey}
        data-menu-open={menuOpen || undefined}
      >
        {renaming ? (
          <RenameField
            initial={name}
            label={kind === 'chat' ? 'Chat name' : 'Project name'}
            indent={indent}
            onDone={(to, byKey) => {
              useRenaming.setState({ key: null })
              if (to !== null) onRename(to)
              if (byKey) focusRow(rowKey)
            }}
          />
        ) : (
          children(onKeyDown)
        )}
        <DropdownActions
          actions={list}
          onOpenChange={setMenuOpen}
          data-row-menu-content={rowKey}
          trigger={
            <button
              type="button"
              aria-label={`Actions for ${name}`}
              className={cn(
                'absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:bg-selected hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none data-[state=open]:opacity-100',
                renaming && 'hidden'
              )}
              data-row-menu
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          }
        />
      </div>
    </ContextActions>
  )
}

function SessionRow({
  session,
  list,
  icon,
  indent
}: {
  session: Session
  /** Which list it's in (a pinned chat in a project shows twice). */
  list: string
  icon?: ReactNode
  indent?: boolean
}) {
  const view = useApp((s) => s.view)
  const sessionId = useApp((s) => s.sessionId)
  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(SESSION_DRAG, session.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      <MenuRow
        rowKey={`${list}:${session.id}`}
        name={session.title}
        kind="chat"
        indent={indent}
        actions={(start) => sessionActions(session, start)}
        onRename={(to) => renameSession(session.id, session.title, to)}
      >
        {(onKeyDown) => (
          <Item
            active={view === 'session' && sessionId === session.id}
            onClick={() => openSession(session.id)}
            onKeyDown={onKeyDown}
            icon={icon}
            label={session.title}
            indent={indent}
            trailing={<ActivityDot id={session.id} />}
          />
        )}
      </MenuRow>
    </div>
  )
}

function ProjectRow({ project, sessions }: { project: Project; sessions: Session[] }) {
  const view = useApp((s) => s.view)
  const projectId = useApp((s) => s.projectId)
  const [open, setOpen] = useState(false)
  const active = view === 'project' && projectId === project.id
  const rowKey = `project:${project.id}`
  const renaming = useRenaming((s) => s.key === rowKey)
  const [over, setOver] = useState<'chat' | 'project' | null>(null)
  const kindOf = (t: readonly string[]): 'chat' | 'project' | null =>
    t.includes(SESSION_DRAG) ? 'chat' : t.includes(PROJECT_DRAG) ? 'project' : null
  return (
    <div
      draggable={!renaming}
      onDragStart={(e) => {
        if (e.dataTransfer.types.includes(SESSION_DRAG)) return
        e.dataTransfer.setData(PROJECT_DRAG, project.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(e) => {
        const k = kindOf(e.dataTransfer.types)
        if (!k) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        if (over !== k) setOver(k)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null)
      }}
      onDrop={(e) => {
        setOver(null)
        const chat = e.dataTransfer.getData(SESSION_DRAG)
        const moved = e.dataTransfer.getData(PROJECT_DRAG)
        if (!chat && !moved) return
        e.preventDefault()
        e.stopPropagation()
        if (chat) {
          if (!sessions.some((s) => s.id === chat)) moveSessionTo(chat, project.id)
        } else if (moved !== project.id) placeProject(moved, project.id)
      }}
      data-project-drop={project.id}
      data-drop-over={over ?? undefined}
      className={cn(
        'rounded-md',
        over === 'chat' && 'bg-accent-soft ring-1 ring-primary/40',
        over === 'project' && 'shadow-[inset_0_2px_0_0_var(--color-primary)]'
      )}
    >
      <div className="relative">
        {!renaming && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-label={`${open ? 'Collapse' : 'Expand'} ${project.name}`}
            aria-expanded={open}
            className="absolute top-1 left-1 z-10 flex size-5 items-center justify-center rounded text-subtle-foreground hover:bg-hover hover:text-foreground"
          >
            <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
          </button>
        )}
        <MenuRow
          rowKey={rowKey}
          name={project.name}
          kind="project"
          indent
          actions={(start) => projectActions(project, start)}
          onRename={(to) => renameProject(project.id, project.name, to)}
        >
          {(onKeyDown) => (
            <Item
              active={active}
              onClick={() => openProject(project.id)}
              onKeyDown={onKeyDown}
              icon={<ProjectIcon icon={project.icon} color={project.color} />}
              label={project.name}
              count={sessions.length}
              indent
              trailing={
                project.pinned ? (
                  <Pin className="size-3 shrink-0 text-subtle-foreground" />
                ) : undefined
              }
            />
          )}
        </MenuRow>
      </div>
      {open && (
        <div className="space-y-px" data-project-sessions={project.id}>
          {sessions.length === 0 && (
            <div className="py-1 pl-7 text-2xs text-subtle-foreground">No chats yet</div>
          )}
          {sessions.map((s) => (
            <SessionRow key={s.id} session={s} list={`in-${project.id}`} indent />
          ))}
        </div>
      )}
    </div>
  )
}

/** An amber dot when a budget is past its last warning level or a credit won't last. */
function BillingDot({ why }: { why: string }) {
  return (
    <span
      className="flex size-4 items-center justify-center"
      title={why}
      role="img"
      aria-label={why}
      data-billing-alert
    >
      <span className="size-1.5 rounded-full bg-warning" />
    </span>
  )
}

const byActivity = (a: Session, b: Session): number => b.updatedAt - a.updatedAt

const ACTIVITY_LABEL: Record<SessionActivity, string> = {
  busy: 'Working…',
  waiting: 'Waiting for your OK',
  finished: 'Finished',
  failed: 'Something went wrong'
}

/** Which sessions are working, waiting for you, or just finished (until you open them). */
function ActivityDot({ id }: { id: string }) {
  const a = useChats((s) => s.activity[id])
  if (!a) return null
  return (
    <span
      className="flex size-4 shrink-0 items-center justify-center"
      title={ACTIVITY_LABEL[a]}
      role="img"
      aria-label={ACTIVITY_LABEL[a]}
      data-activity={a}
    >
      {a === 'busy' ? (
        <Loader2 className="size-3 animate-spin text-muted-foreground" />
      ) : (
        <span
          className={cn(
            'size-1.5 rounded-full',
            a === 'waiting' ? 'bg-warning' : a === 'failed' ? 'bg-destructive' : 'bg-primary'
          )}
        />
      )}
    </span>
  )
}

export function Sidebar() {
  const view = useApp((s) => s.view)
  const set = useApp((s) => s.set)
  const projects = useApp((s) => s.projects)
  const sessions = useApp((s) => s.sessions)
  const trashCount = useApp((s) => s.trashCount)
  const keys = useApp((s) => s.keys)

  const { live, byProject, pinned, recent, archived } = useMemo(() => {
    const live = sessions.filter((s) => !s.archived)
    const byProject = new Map<string, Session[]>()
    for (const s of live.filter((x) => x.projectId).sort(projectChatOrder))
      byProject.set(s.projectId!, [...(byProject.get(s.projectId!) ?? []), s])
    return {
      live,
      byProject,
      pinned: live.filter((s) => s.pinned).sort(byActivity),
      recent: live.filter((s) => !s.pinned && !s.projectId).sort(byActivity),
      archived: sessions.filter((s) => s.archived)
    }
  }, [sessions])
  const shownProjects = useMemo(() => sidebarProjects(projects), [projects])
  const [overRecent, setOverRecent] = useState(false)
  const archivedCount = archived.length + projects.filter((p) => p.archived).length
  const needsKey = keys !== null && !keys.api
  const billingAlert = useApp((s) => s.billingAlert)

  return (
    <nav aria-label="Sidebar" className="flex h-full flex-col bg-chrome">
      <div className="space-y-px px-2 pt-2">
        <Tooltip content="New chat" shortcut={`${MOD}+N`} side="right">
          <span className="block">
            <Item
              active={view === 'home'}
              icon={<SquarePen />}
              label="New chat"
              onClick={() => set({ view: 'home' })}
            />
          </span>
        </Tooltip>
        <Tooltip
          content="Search chats by title and what was said"
          shortcut={`${MOD}+K`}
          side="right"
        >
          <span className="block">
            <Item
              active={false}
              icon={<Search />}
              label="Search chats"
              onClick={() => set({ paletteOpen: true })}
            />
          </span>
        </Tooltip>
        <Item
          active={view === 'gallery'}
          icon={<Images />}
          label="Gallery"
          onClick={() => set({ view: 'gallery' })}
        />
        <Item
          active={view === 'files'}
          icon={<FolderOpen />}
          label="Files"
          onClick={() => set({ view: 'files' })}
        />
        <Item
          active={view === 'batch'}
          icon={<Layers />}
          label="Batch"
          onClick={() => set({ view: 'batch' })}
        />
        <Item
          active={view === 'billing'}
          icon={<Wallet />}
          label="Billing"
          onClick={() => set({ view: 'billing' })}
          trailing={billingAlert ? <BillingDot why={billingAlert} /> : undefined}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" data-nav-scroll="sidebar">
        <Section
          title="Projects"
          storageKey="projects"
          action={
            <Tooltip content="New project" side="right">
              <button
                type="button"
                onClick={newProject}
                aria-label="New project"
                className="flex size-6 items-center justify-center rounded text-subtle-foreground hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
              >
                <Plus className="size-3.5" />
              </button>
            </Tooltip>
          }
        >
          {shownProjects.length === 0 && (
            <div className="px-2 py-1 text-2xs text-subtle-foreground">
              Group chats with their own instructions, defaults and images. Make one with +.
            </div>
          )}
          {shownProjects.map((p) => (
            <ProjectRow key={p.id} project={p} sessions={byProject.get(p.id) ?? []} />
          ))}
        </Section>

        {pinned.length > 0 && (
          <Section title="Pinned" storageKey="pinned">
            {pinned.map((s) => (
              <SessionRow key={s.id} session={s} list="pinned" icon={<Pin />} />
            ))}
          </Section>
        )}

        <div
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(SESSION_DRAG)) return
            e.preventDefault()
            setOverRecent(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOverRecent(false)
          }}
          onDrop={(e) => {
            setOverRecent(false)
            const chat = e.dataTransfer.getData(SESSION_DRAG)
            if (!chat) return
            e.preventDefault()
            if (sessions.find((x) => x.id === chat)?.projectId) moveSessionTo(chat, null)
          }}
          data-recent-drop
          className={cn('rounded-md', overRecent && 'bg-accent-soft ring-1 ring-primary/40')}
        >
          <Section title="Recent" storageKey="recent">
            {recent.length === 0 && (
              <div className="px-2 py-1 text-2xs text-subtle-foreground">
                {live.length ? 'All your chats are in projects.' : 'Your chats will appear here.'}
              </div>
            )}
            {recent.map((s) => (
              <SessionRow key={s.id} session={s} list="recent" icon={<MessageSquare />} />
            ))}
          </Section>
        </div>
      </div>

      <div className="space-y-px border-t border-border px-2 py-2">
        <Item
          active={view === 'archived'}
          icon={<Archive />}
          label="Archived"
          count={archivedCount}
          onClick={() => set({ view: 'archived' })}
        />
        <Item
          active={view === 'trash'}
          icon={<Trash2 />}
          label="Trash"
          count={trashCount}
          onClick={() => set({ view: 'trash' })}
        />
        <Item
          active={view === 'settings'}
          icon={<Settings />}
          label="Settings"
          onClick={() =>
            set({ view: 'settings', settingsSection: needsKey ? 'account.api-key' : null })
          }
          trailing={
            needsKey ? (
              <Tooltip content="Add your OpenAI API key" side="right">
                <TriangleAlert
                  className="size-3.5 shrink-0 text-warning"
                  aria-label="Needs attention"
                />
              </Tooltip>
            ) : undefined
          }
        />
      </div>
    </nav>
  )
}
