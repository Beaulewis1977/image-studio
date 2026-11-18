// Screens whose content arrives in later phases: the gallery (Phase 4), a
// chat's messages (Phase 2) and a project's settings (Phase 5). They already
// show what the app knows, so navigation, Back / Forward and the palette work.

import { useMemo } from 'react'
import { Archive, FolderKanban, Images, MessageSquare } from 'lucide-react'
import { formatRelative, formatUsd, plural } from '@shared/format'
import { openSession, useApp } from '@/lib/store'
import { ProjectDot } from '@/components/brand'
import { Badge } from '@/components/ui/badge'
import { EmptyState, ScreenHeader } from '@/components/EmptyState'

export function GalleryView() {
  return (
    <main aria-label="Gallery" className="flex h-full flex-col bg-background">
      <ScreenHeader title="Gallery" subtitle="Every image you make, browsable and reusable." />
      <EmptyState icon={<Images />} title="Your images will appear here">
        The gallery (grid, filters, search, collections, compare) arrives in Phase 4. Images are
        saved to your library folder as they’re made.
      </EmptyState>
    </main>
  )
}

export function SessionView() {
  const id = useApp((s) => s.sessionId)
  const session = useApp((s) => s.sessions.find((x) => x.id === id))
  const project = useApp((s) => s.projects.find((p) => p.id === session?.projectId))
  if (!session)
    return (
      <main className="h-full bg-background">
        <EmptyState icon={<MessageSquare />} title="This chat isn’t here any more">
          It may have been moved to the Trash.
        </EmptyState>
      </main>
    )
  return (
    <main aria-label="Chat" className="flex h-full flex-col bg-background">
      <ScreenHeader
        title={session.title}
        subtitle={
          <span className="flex items-center gap-2">
            {project && (
              <Badge variant="default">
                <ProjectDot color={project.color} /> {project.name}
              </Badge>
            )}
            <span>Last active {formatRelative(session.updatedAt)}</span>
          </span>
        }
        actions={
          session.costUsd !== undefined && (
            <span className="text-xs text-muted-foreground" title="Cost so far for this chat">
              {formatUsd(session.costUsd)}
            </span>
          )
        }
      />
      <EmptyState icon={<MessageSquare />} title="Messages arrive in Phase 2">
        This chat has {plural(session.messageCount, 'message')}. Chat sessions, streaming replies
        and image cards are the next phase.
      </EmptyState>
    </main>
  )
}

export function ProjectView() {
  const id = useApp((s) => s.projectId)
  const project = useApp((s) => s.projects.find((p) => p.id === id))
  const sessions = useApp((s) => s.sessions)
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
  return (
    <main aria-label="Project" className="flex h-full flex-col bg-background">
      <ScreenHeader
        icon={<ProjectDot color={project.color} className="size-3" />}
        title={project.name}
        subtitle={
          project.description ??
          'Project instructions, defaults and reference images arrive in Phase 5.'
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-5" data-nav-scroll="main">
        <div className="mb-2 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
          {plural(chats.length, 'chat')}
        </div>
        <ul className="grid grid-cols-2 gap-2">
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
                  {s.archived && ' · archived'}
                </div>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </main>
  )
}

export function ArchivedView() {
  const all = useApp((s) => s.sessions)
  const sessions = useMemo(() => all.filter((x) => x.archived), [all])
  return (
    <main aria-label="Archived" className="flex h-full flex-col bg-background">
      <ScreenHeader title="Archived" subtitle="Chats you archived stay here, out of the sidebar." />
      {sessions.length === 0 ? (
        <EmptyState icon={<Archive />} title="Nothing archived">
          Archive a chat to tidy the sidebar without deleting it.
        </EmptyState>
      ) : (
        <ul className="mx-8 my-5 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-card">
          {sessions.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => openSession(s.id)}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-hover"
              >
                <MessageSquare className="size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-[13px]">{s.title}</span>
                <span className="text-2xs text-muted-foreground">
                  {formatRelative(s.updatedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
