// The Archived screen: archived chats and projects, out of the sidebar.

import { useMemo } from 'react'
import { Archive, ArchiveRestore, MessageSquare } from 'lucide-react'
import { formatRelative } from '@shared/format'
import { archiveProject, sessionActions } from '@/lib/row-actions'
import { openProject, openSession, useApp } from '@/lib/store'
import { ContextActions } from '@/components/ActionMenu'
import { ProjectDot } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { EmptyState, ScreenHeader } from '@/components/EmptyState'

/** Archived chats and projects: out of the sidebar, never deleted. Right-click a chat for its menu. */
export function ArchivedView() {
  const all = useApp((s) => s.sessions)
  const allProjects = useApp((s) => s.projects)
  const sessions = useMemo(() => all.filter((x) => x.archived), [all])
  const projects = useMemo(() => allProjects.filter((p) => p.archived), [allProjects])
  // Renaming is where the name is shown: in the chat's header, or the sidebar.
  const noRename = <T extends { key: string }>(list: T[]): T[] =>
    list.filter((a) => a.key !== 'rename')
  return (
    <main aria-label="Archived" className="flex h-full flex-col bg-background">
      <ScreenHeader
        title="Archived"
        subtitle="Chats and projects you archived stay here, out of the sidebar."
      />
      {sessions.length === 0 && projects.length === 0 ? (
        <EmptyState icon={<Archive />} title="Nothing archived">
          Archive a chat to tidy the sidebar without deleting it.
        </EmptyState>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto" data-nav-scroll="main">
          {projects.length > 0 && (
            <ul
              className="mx-8 mt-5 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-card"
              data-archived-projects
            >
              {projects.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                  <button
                    type="button"
                    onClick={() => openProject(p.id)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <ProjectDot color={p.color} />
                    <span className="min-w-0 flex-1 truncate text-[13px]">{p.name}</span>
                  </button>
                  <Button size="sm" variant="ghost" onClick={() => archiveProject(p, false)}>
                    <ArchiveRestore /> Unarchive
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {sessions.length > 0 && (
            <ul className="mx-8 my-5 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-card">
              {sessions.map((s) => (
                <li key={s.id}>
                  <ContextActions actions={noRename(sessionActions(s, () => undefined, false))}>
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
                  </ContextActions>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </main>
  )
}
