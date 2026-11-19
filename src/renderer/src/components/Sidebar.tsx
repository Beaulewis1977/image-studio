// The sidebar: New chat, Gallery and Trash, then Projects (expandable) with
// their chats, Pinned and Recent chats, and Archived; Settings at the bottom.
// Item and Section adapted from Claude Session Dashboard (MIT, Copyright (c)
// 2026 Beau Lewis).

import { useMemo, useState, type ReactNode } from 'react'
import {
  Archive,
  ChevronRight,
  Images,
  Loader2,
  MessageSquare,
  Pin,
  Settings,
  SquarePen,
  Trash2,
  TriangleAlert
} from 'lucide-react'
import type { SessionActivity } from '@shared/chat'
import type { Project, Session } from '@shared/entities'
import { useChats } from '@/lib/chat'
import { openProject, openSession, useApp } from '@/lib/store'
import { cn, MOD } from '@/lib/utils'
import { ProjectDot } from './brand'
import { Tooltip } from './ui/tooltip'

function Item({
  active,
  icon,
  label,
  count,
  onClick,
  title,
  indent,
  trailing
}: {
  active?: boolean
  icon?: ReactNode
  label: ReactNode
  count?: number
  onClick: () => void
  title?: string
  indent?: boolean
  trailing?: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-current={active ? 'page' : undefined}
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
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
      {count !== undefined && count > 0 && (
        <span className="shrink-0 text-2xs text-subtle-foreground tabular-nums">{count}</span>
      )}
    </button>
  )
}

function Section({
  title,
  children,
  storageKey
}: {
  title: string
  children: ReactNode
  storageKey: string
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
    <div className="mt-4" data-sidebar-section={storageKey}>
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

function ProjectRow({ project, sessions }: { project: Project; sessions: Session[] }) {
  const view = useApp((s) => s.view)
  const projectId = useApp((s) => s.projectId)
  const sessionId = useApp((s) => s.sessionId)
  const [open, setOpen] = useState(false)
  const active = view === 'project' && projectId === project.id
  return (
    <div>
      <div className="group relative flex items-center">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${project.name}`}
          aria-expanded={open}
          className="absolute left-1 z-10 flex size-5 items-center justify-center rounded text-subtle-foreground hover:bg-hover hover:text-foreground"
        >
          <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />
        </button>
        <Item
          active={active}
          onClick={() => openProject(project.id)}
          icon={<ProjectDot color={project.color} />}
          label={project.name}
          count={sessions.length}
          indent
          trailing={
            project.pinned ? <Pin className="size-3 shrink-0 text-subtle-foreground" /> : undefined
          }
        />
      </div>
      {open && (
        <div className="space-y-px" data-project-sessions={project.id}>
          {sessions.length === 0 && (
            <div className="py-1 pl-7 text-2xs text-subtle-foreground">No chats yet</div>
          )}
          {sessions.map((s) => (
            <Item
              key={s.id}
              active={view === 'session' && sessionId === s.id}
              onClick={() => openSession(s.id)}
              label={s.title}
              indent
              trailing={<ActivityDot id={s.id} />}
            />
          ))}
        </div>
      )}
    </div>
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
  const sessionId = useApp((s) => s.sessionId)
  const set = useApp((s) => s.set)
  const projects = useApp((s) => s.projects)
  const sessions = useApp((s) => s.sessions)
  const trashCount = useApp((s) => s.trashCount)
  const keys = useApp((s) => s.keys)

  const { live, byProject, pinned, recent, archived } = useMemo(() => {
    const live = sessions.filter((s) => !s.archived)
    const byProject = new Map<string, Session[]>()
    for (const s of live.filter((x) => x.projectId).sort(byActivity))
      byProject.set(s.projectId!, [...(byProject.get(s.projectId!) ?? []), s])
    return {
      live,
      byProject,
      pinned: live.filter((s) => s.pinned).sort(byActivity),
      recent: live.filter((s) => !s.pinned && !s.projectId).sort(byActivity),
      archived: sessions.filter((s) => s.archived)
    }
  }, [sessions])
  const shownProjects = useMemo(
    () =>
      projects
        .filter((p) => !p.archived)
        .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.order - b.order),
    [projects]
  )
  const needsKey = keys !== null && !keys.api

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
        <Item
          active={view === 'gallery'}
          icon={<Images />}
          label="Gallery"
          onClick={() => set({ view: 'gallery' })}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" data-nav-scroll="sidebar">
        <Section title="Projects" storageKey="projects">
          {shownProjects.length === 0 && (
            <div className="px-2 py-1 text-2xs text-subtle-foreground">
              Projects arrive in Phase 5.
            </div>
          )}
          {shownProjects.map((p) => (
            <ProjectRow key={p.id} project={p} sessions={byProject.get(p.id) ?? []} />
          ))}
        </Section>

        {pinned.length > 0 && (
          <Section title="Pinned" storageKey="pinned">
            {pinned.map((s) => (
              <Item
                key={s.id}
                active={view === 'session' && sessionId === s.id}
                onClick={() => openSession(s.id)}
                icon={<Pin />}
                label={s.title}
                trailing={<ActivityDot id={s.id} />}
              />
            ))}
          </Section>
        )}

        <Section title="Recent" storageKey="recent">
          {recent.length === 0 && (
            <div className="px-2 py-1 text-2xs text-subtle-foreground">
              {live.length ? 'All your chats are in projects.' : 'Your chats will appear here.'}
            </div>
          )}
          {recent.map((s) => (
            <Item
              key={s.id}
              active={view === 'session' && sessionId === s.id}
              onClick={() => openSession(s.id)}
              icon={<MessageSquare />}
              label={s.title}
              trailing={<ActivityDot id={s.id} />}
            />
          ))}
        </Section>
      </div>

      <div className="space-y-px border-t border-border px-2 py-2">
        <Item
          active={view === 'archived'}
          icon={<Archive />}
          label="Archived"
          count={archived.length}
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
