// A chat: the header (title with inline rename, project, cost so far, the ⋯
// menu), the messages (a virtualized list, measured, that follows new text
// while you're at the bottom), and the composer with its queue. Several
// chats can work at once; this one shows whatever it's doing.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { toast } from 'sonner'
import {
  Archive,
  ArchiveRestore,
  Copy,
  MessageSquare,
  MoreHorizontal,
  Pin,
  PinOff,
  Trash2
} from 'lucide-react'
import type { Draft } from '@shared/chat'
import { api, errorMessage } from '@/lib/api'
import { loadChat, queueOf, shownMessages, useChats } from '@/lib/chat'
import { usd } from '@/lib/cost'
import { openSession, reloadLists, useApp } from '@/lib/store'
import { ProjectDot } from '@/components/brand'
import { Composer } from '@/components/chat/Composer'
import { MessageView } from '@/components/chat/MessageView'
import { QueueList } from '@/components/chat/QueueList'
import { EmptyState } from '@/components/EmptyState'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

const run = (p: Promise<unknown>, done?: string): void => {
  p.then(
    () => {
      if (done) toast.success(done)
      void reloadLists()
    },
    (e: unknown) => toast.error('Didn’t work', { description: errorMessage(e) })
  )
}

function Title({ id, title }: { id: string; title: string }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(title)
  const save = (): void => {
    setEditing(false)
    if (text.trim() && text.trim() !== title) run(api.renameSession(id, text.trim()))
    else setText(title)
  }
  return editing ? (
    <input
      value={text}
      autoFocus
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') save()
        if (e.key === 'Escape') {
          setText(title)
          setEditing(false)
        }
      }}
      aria-label="Chat name"
      className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[14px] font-semibold outline-none focus:ring-2 focus:ring-ring/50"
    />
  ) : (
    <button
      type="button"
      onClick={() => setEditing(true)}
      title="Rename"
      className="min-w-0 truncate rounded-md px-1 text-left text-[14px] font-semibold hover:bg-hover"
      data-chat-title
    >
      {title}
    </button>
  )
}

export function ChatView() {
  const id = useApp((s) => s.sessionId)
  const session = useApp((s) => s.sessions.find((x) => x.id === id))
  const project = useApp((s) => s.projects.find((p) => p.id === session?.projectId))
  const chat = useChats((s) => (id ? s.chats[id] : undefined))
  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)

  useEffect(() => {
    if (id && session)
      void loadChat(id).catch((e: unknown) =>
        toast.error('Couldn’t open the chat', { description: errorMessage(e) })
      )
  }, [id, session?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // The chat you're looking at never keeps a "finished" mark in the sidebar.
  const activity = useChats((s) => (id ? s.activity[id] : undefined))
  useEffect(() => {
    if (id && (activity === 'finished' || activity === 'failed'))
      void api.markSeen(id).catch(() => undefined)
  }, [id, activity])

  const messages = chat ? shownMessages(chat.messages) : []
  const queue = chat ? queueOf(chat.messages) : []
  const virtual = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 160,
    overscan: 6,
    getItemKey: (i) => messages[i]?.id ?? i
  })

  // Opened at a message (the gallery's "Open the chat"): scroll to it and mark it for a moment.
  const focusMessageId = useApp((s) => s.focusMessageId)
  useEffect(() => {
    if (!focusMessageId || !chat) return
    const i = messages.findIndex((m) => m.id === focusMessageId)
    useApp.getState().set({ focusMessageId: null })
    if (i < 0) return
    atBottom.current = false
    virtual.scrollToIndex(i, { align: 'center' })
    const t = setTimeout(() => {
      const el = scrollRef.current?.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(focusMessageId)}"]`
      )
      if (!el) return
      el.dataset.highlight = 'true'
      setTimeout(() => delete el.dataset.highlight, 1600)
    }, 120)
    return () => clearTimeout(t)
  }, [focusMessageId, chat]) // eslint-disable-line react-hooks/exhaustive-deps

  // Follow new messages and streaming text while you're at the bottom.
  const last = messages[messages.length - 1]
  const tail = `${messages.length}:${last?.text.length ?? 0}:${last?.items?.length ?? 0}:${last?.status}`
  useLayoutEffect(() => {
    if (atBottom.current && messages.length)
      virtual.scrollToIndex(messages.length - 1, { align: 'end' })
  }, [tail]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!session || !id)
    return (
      <main className="h-full bg-background">
        <EmptyState icon={<MessageSquare />} title="This chat isn’t here any more">
          It may have been moved to the Trash.
        </EmptyState>
      </main>
    )

  const send = async (draft: Draft): Promise<void> => {
    await api.send(id, draft)
    atBottom.current = true
  }

  return (
    <main aria-label="Chat" className="flex h-full flex-col bg-background" data-chat={id}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <h1 className="flex min-w-0">
          <Title key={session.title} id={id} title={session.title} />
        </h1>
        {project ? (
          <span className="flex shrink-0 items-center gap-1.5 rounded-md bg-secondary px-2 py-0.5 text-2xs text-muted-foreground">
            <ProjectDot color={project.color} /> {project.name}
          </span>
        ) : null}
        <span
          className="ml-auto shrink-0 text-2xs text-muted-foreground tabular-nums"
          title={
            session.costByProvider
              ? Object.entries(session.costByProvider)
                  .map(([p, v]) => `${p}: ${usd(v)}`)
                  .join(' · ')
              : undefined
          }
          data-session-cost
        >
          {usd(session.costUsd ?? 0)}
          {session.costUnknown ? ' + unknown' : ''}
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label="Chat actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => run(api.pinSession(id, !session.pinned))}>
              {session.pinned ? <PinOff /> : <Pin />} {session.pinned ? 'Unpin' : 'Pin'}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run(api.archiveSession(id, !session.archived))}>
              {session.archived ? <ArchiveRestore /> : <Archive />}{' '}
              {session.archived ? 'Unarchive' : 'Archive'}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                api.branchSession(id, null).then(
                  (s) => {
                    void reloadLists()
                    openSession(s.id)
                  },
                  (e: unknown) =>
                    toast.error('Couldn’t duplicate', { description: errorMessage(e) })
                )
              }
            >
              <Copy /> Duplicate
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() =>
                api.trashSession(id).then(
                  () => {
                    toast.success('Moved to the Trash', {
                      description: 'You can restore it from the Trash.'
                    })
                    void reloadLists()
                    useApp.getState().set({ view: 'home', sessionId: null })
                  },
                  (e: unknown) => toast.error('Couldn’t move it', { description: errorMessage(e) })
                )
              }
            >
              <Trash2 /> Move to Trash
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto"
        data-nav-scroll="main"
        onScroll={(e) => {
          const el = e.currentTarget
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        {chat && messages.length === 0 && (
          <div className="mx-auto max-w-[760px] px-6 pt-16 text-center text-[13px] text-muted-foreground">
            Nothing here yet. Describe an image to start.
          </div>
        )}
        <div
          className="relative mx-auto w-full max-w-[820px]"
          style={{ height: virtual.getTotalSize() }}
        >
          {virtual.getVirtualItems().map((row) => {
            const m = messages[row.index]
            return (
              <div
                key={row.key}
                data-index={row.index}
                ref={virtual.measureElement}
                className="absolute top-0 left-0 w-full px-6 py-3"
                style={{ transform: `translateY(${row.start}px)` }}
              >
                <MessageView m={m} />
              </div>
            )
          })}
        </div>
      </div>

      <div className="mx-auto w-full max-w-[820px] shrink-0 px-6 pt-2 pb-4">
        <QueueList sessionId={id} queue={queue} paused={!!chat?.queuePaused} busy={!!chat?.busy} />
        {/* One composer per chat: a draft never follows you into another chat. */}
        <Composer key={id} sessionId={id} busy={!!chat?.busy} onSend={send} autoFocus />
      </div>
    </main>
  )
}
