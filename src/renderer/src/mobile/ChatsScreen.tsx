// The phone's chats: search, New chat, pinned, projects (folded open), recent
// and archived, each with its activity dot (working, waiting for an OK,
// finished, failed). Tapping one opens it.

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ChevronDown, ChevronRight, Plus, Search } from 'lucide-react'
import type { SearchHit } from '@shared/chat'
import type { Session } from '@shared/entities'
import { formatRelative } from '@shared/format'
import { api, errorMessage } from '@/lib/api'
import { useChats } from '@/lib/chat'
import { openSession, reloadLists, useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { ProjectIcon } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

const DOT: Record<string, string> = {
  busy: 'bg-primary animate-pulse',
  waiting: 'bg-warning',
  finished: 'bg-success',
  failed: 'bg-destructive'
}
const DOT_LABEL: Record<string, string> = {
  busy: 'Working',
  waiting: 'Waiting for an OK',
  finished: 'Finished',
  failed: 'Failed'
}

function Row({ s }: { s: Session }) {
  const activity = useChats((st) => st.activity[s.id])
  return (
    <li>
      <button
        type="button"
        onClick={() => openSession(s.id)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-hover"
        data-phone-chat={s.id}
      >
        <span
          className={cn(
            'size-2 shrink-0 rounded-full',
            activity ? DOT[activity] : 'bg-transparent'
          )}
          // A dot that says something is an image with a name; the empty
          // one (nothing going on) only keeps the rows lined up.
          {...(activity && DOT_LABEL[activity]
            ? { role: 'img', 'aria-label': DOT_LABEL[activity] }
            : { 'aria-hidden': true })}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px]">{s.title}</span>
          <span className="block text-xs text-muted-foreground">
            {formatRelative(s.updatedAt)}
            {s.costUsd ? ` · $${s.costUsd.toFixed(s.costUsd < 0.1 ? 3 : 2)}` : ''}
          </span>
        </span>
      </button>
    </li>
  )
}

function Group({ title, list }: { title: string; list: Session[] }) {
  if (!list.length) return null
  return (
    <section>
      <h2 className="px-4 pt-4 pb-1 text-xs font-medium tracking-wide text-subtle-foreground uppercase">
        {title}
      </h2>
      <ul className="divide-y divide-border">
        {list.map((s) => (
          <Row key={s.id} s={s} />
        ))}
      </ul>
    </section>
  )
}

export function ChatsScreen({ readOnly }: { readOnly: boolean }) {
  const sessions = useApp((s) => s.sessions)
  const projects = useApp((s) => s.projects)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [showArchived, setShowArchived] = useState(false)

  const byTime = useMemo(() => [...sessions].sort((a, b) => b.updatedAt - a.updatedAt), [sessions])
  const live = byTime.filter((s) => !s.archived)
  const pinned = live.filter((s) => s.pinned)
  const recent = live.filter((s) => !s.pinned && !s.projectId)
  const archived = byTime.filter((s) => s.archived)
  const shownProjects = projects
    .filter((p) => !p.archived)
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.order - b.order)

  const search = (q: string): void => {
    setQuery(q)
    if (!q.trim()) return setHits(null)
    void api.searchSessions(q).then(setHits, () => setHits([]))
  }

  const newChat = (): void =>
    void api.createSession(null).then(
      async (s) => {
        await reloadLists()
        openSession(s.id)
      },
      (e: unknown) => toast.error('Couldn’t start a chat', { description: errorMessage(e) })
    )

  return (
    <div className="flex h-full flex-col" data-phone-chats>
      <div className="flex items-center gap-2 px-4 pt-3 pb-2">
        <h1 className="flex-1 text-[22px] font-semibold tracking-[-0.015em]">Chats</h1>
        {!readOnly && (
          <Button variant="primary" onClick={newChat} aria-label="New chat">
            <Plus /> New
          </Button>
        )}
      </div>
      <div className="relative px-4 pb-2">
        <Search className="pointer-events-none absolute top-1/2 left-7 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder="Search chats"
          className="h-10 pl-9 text-[15px]"
          aria-label="Search chats"
          type="search"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {hits ? (
          <ul className="divide-y divide-border">
            {hits.map((h) => (
              <li key={`${h.sessionId}:${h.messageId ?? ''}`}>
                <button
                  type="button"
                  className="w-full px-4 py-3 text-left active:bg-hover"
                  onClick={() => openSession(h.sessionId, h.messageId)}
                >
                  <span className="block truncate text-[15px]">{h.title}</span>
                  {h.snippet && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {h.snippet}
                    </span>
                  )}
                </button>
              </li>
            ))}
            {!hits.length && (
              <li className="px-4 py-6 text-center text-sm text-muted-foreground">No matches.</li>
            )}
          </ul>
        ) : (
          <>
            {!sessions.length && (
              <div className="px-6 pt-16 text-center text-sm text-muted-foreground">
                No chats yet.{readOnly ? '' : ' Tap New to describe an image.'}
              </div>
            )}
            <Group title="Pinned" list={pinned} />
            {shownProjects.map((p) => {
              const list = live.filter((s) => s.projectId === p.id && !s.pinned)
              const isOpen = open[p.id] ?? true
              return (
                <section key={p.id} data-phone-project={p.id}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 px-4 pt-4 pb-1 text-left"
                    onClick={() => setOpen((o) => ({ ...o, [p.id]: !isOpen }))}
                    aria-expanded={isOpen}
                  >
                    {isOpen ? (
                      <ChevronDown className="size-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="size-4 text-muted-foreground" />
                    )}
                    <ProjectIcon icon={p.icon} color={p.color} className="size-4" />
                    <span className="flex-1 truncate text-[14px] font-medium">{p.name}</span>
                    <span className="text-xs text-subtle-foreground">{list.length}</span>
                  </button>
                  {isOpen && (
                    <ul className="divide-y divide-border">
                      {list.map((s) => (
                        <Row key={s.id} s={s} />
                      ))}
                    </ul>
                  )}
                </section>
              )
            })}
            <Group title="Recent" list={recent} />
            {archived.length > 0 && (
              <div className="px-4 pt-4">
                <Button size="sm" variant="ghost" onClick={() => setShowArchived((v) => !v)}>
                  {showArchived ? 'Hide' : 'Show'} archived ({archived.length})
                </Button>
              </div>
            )}
            {showArchived && <Group title="Archived" list={archived} />}
          </>
        )}
      </div>
    </div>
  )
}
