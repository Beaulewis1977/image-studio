// A chat: the header (the title, renamed inline: click it, or Rename in the
// ⋯ menu; the project, the cost so far), the messages (a virtualized list,
// measured, that follows new text while you're at the bottom), and the
// composer with its queue. Several chats can work at once; this one shows
// whatever it's doing.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { toast } from 'sonner'
import {
  ChevronDown,
  ChevronLeft,
  FolderInput,
  MessageSquare,
  MoreHorizontal,
  Pencil
} from 'lucide-react'
import type { Draft } from '@shared/chat'
import { api, errorMessage } from '@/lib/api'
import { loadChat, queueOf, shownMessages, useChats } from '@/lib/chat'
import { usd } from '@/lib/cost'
import { moveToProject, renameSession, sessionActions } from '@/lib/row-actions'
import { openProject, useApp, useScreenRequest } from '@/lib/store'
import { onPhone } from '@/lib/platform'
import { DropdownActions } from '@/components/ActionMenu'
import { ProjectIcon } from '@/components/brand'
import { Composer } from '@/components/chat/Composer'
import { MessageView } from '@/components/chat/MessageView'
import { QueueList } from '@/components/chat/QueueList'
import { EmptyState } from '@/components/EmptyState'
import { Button } from '@/components/ui/button'
import { Tooltip } from '@/components/ui/tooltip'

/** The chat's name: click it (or Rename in the ⋯ menu) to rename it here. */
function Title({
  id,
  title,
  editing,
  setEditing
}: {
  id: string
  title: string
  editing: boolean
  setEditing: (on: boolean) => void
}) {
  /** `refocus`: Enter or Escape (the focus goes back to the title). */
  const finish = (to: string | null, refocus: boolean): void => {
    setEditing(false)
    if (to !== null) renameSession(id, title, to)
    if (refocus)
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('[data-chat-title]')?.focus({ preventScroll: true })
      )
  }
  return editing ? (
    <TitleField initial={title} onDone={finish} />
  ) : (
    <Tooltip content="Rename">
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="group flex min-w-0 items-center gap-1.5 rounded-md px-1 text-left text-[14px] font-semibold hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        data-chat-title
      >
        <span className="truncate">{title}</span>
        <Pencil
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
          data-rename-hint
        />
      </button>
    </Tooltip>
  )
}

/** The title's name field (new each time: it starts from the current name). */
function TitleField({
  initial,
  onDone
}: {
  initial: string
  /** `to` null: cancelled. */
  onDone: (to: string | null, refocus: boolean) => void
}) {
  const [text, setText] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const finish = (save: boolean, refocus: boolean): void => {
    if (done.current) return
    done.current = true
    onDone(save ? text : null, refocus)
  }
  return (
    <input
      ref={ref}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish(true, false)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          finish(true, true)
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          finish(false, true)
        }
      }}
      aria-label="Chat name"
      maxLength={120}
      className="h-7 w-[min(480px,50vw)] min-w-0 rounded-md border border-border bg-background px-2 text-[14px] font-semibold outline-none focus:ring-2 focus:ring-ring/50"
      data-chat-title-input
    />
  )
}

export function ChatView() {
  const id = useApp((s) => s.sessionId)
  const session = useApp((s) => s.sessions.find((x) => x.id === id))
  const project = useApp((s) => s.projects.find((p) => p.id === session?.projectId))
  const chat = useChats((s) => (id ? s.chats[id] : undefined))
  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const [renaming, setRenaming] = useState(false)
  // "Rename this chat" from the command palette.
  useScreenRequest(
    (r) => r.kind === 'rename-chat' && r.id === id,
    () => setRenaming(true)
  )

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
  // TanStack Virtual's hook can't be memoized by the React Compiler (it
  // skips this component, which is what we want); the lint note is expected.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtual = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 160,
    overscan: 6,
    getItemKey: (i) => messages[i]?.id ?? i
  })

  // Opened at a message (the gallery's "Open the chat"): scroll to it and mark it for a moment.
  const focusMessageId = useApp((s) => s.focusMessageId)
  // The pending look for it: stopped only when the chat closes (clearing
  // focusMessageId below re-runs the effect, which must not stop it).
  const focusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(focusTimer.current), [id])
  useEffect(() => {
    if (!focusMessageId || !chat) return
    const i = messages.findIndex((m) => m.id === focusMessageId)
    useApp.getState().set({ focusMessageId: null })
    if (i < 0) return
    atBottom.current = false
    virtual.scrollToIndex(i, { align: 'center' })
    // Far up a long chat, the rows around it are measured only as they draw:
    // look for it for up to a second, then center it and mark it.
    let tries = 0
    const mark = (): void => {
      const el = scrollRef.current?.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(focusMessageId)}"]`
      )
      if (!el) {
        if (++tries < 10) {
          virtual.scrollToIndex(i, { align: 'center' })
          focusTimer.current = setTimeout(mark, 100)
        }
        return
      }
      el.scrollIntoView({ block: 'center' })
      el.dataset.highlight = 'true'
      setTimeout(() => delete el.dataset.highlight, 1600)
    }
    clearTimeout(focusTimer.current)
    focusTimer.current = setTimeout(mark, 120)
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
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-2 sm:px-4">
        {onPhone() && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Back to chats"
            onClick={() => useApp.getState().set({ view: 'home', sessionId: null })}
            data-phone-back
          >
            <ChevronLeft />
          </Button>
        )}
        <h1 className="flex min-w-0">
          <Title
            key={id}
            id={id}
            title={session.title}
            editing={renaming}
            setEditing={setRenaming}
          />
        </h1>
        {project ? (
          <span className="flex shrink-0 items-center rounded-md bg-secondary text-2xs text-muted-foreground">
            <button
              type="button"
              onClick={() => openProject(project.id)}
              title="Open the project"
              className="flex items-center gap-1.5 rounded-l-md py-0.5 pr-1 pl-2 hover:bg-hover hover:text-foreground"
              data-project-chip
            >
              <ProjectIcon icon={project.icon} color={project.color} className="size-3" />{' '}
              {project.name}
            </button>
            <button
              type="button"
              onClick={() => moveToProject(session)}
              aria-label="Move to another project"
              title="Move to another project"
              className="rounded-r-md px-1 py-0.5 hover:bg-hover hover:text-foreground"
            >
              <ChevronDown className="size-3" />
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => moveToProject(session)}
            className="flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-2xs text-subtle-foreground hover:bg-hover hover:text-foreground"
            data-project-chip
          >
            <FolderInput className="size-3" /> Add to project
          </button>
        )}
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
        <DropdownActions
          actions={sessionActions(session, () => setRenaming(true), false)}
          data-chat-menu
          trigger={
            <Button size="icon-sm" variant="ghost" aria-label="Chat actions">
              <MoreHorizontal />
            </Button>
          }
        />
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
                className="absolute top-0 left-0 w-full px-3 py-3 sm:px-6"
                style={{ transform: `translateY(${row.start}px)` }}
              >
                <MessageView
                  m={m}
                  asked={
                    m.helper && m.role === 'assistant'
                      ? chat?.messages.find((x) => x.id === m.replyTo)
                      : undefined
                  }
                />
              </div>
            )
          })}
        </div>
      </div>

      <div className="mx-auto w-full max-w-[820px] shrink-0 px-3 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
        <QueueList sessionId={id} queue={queue} paused={!!chat?.queuePaused} busy={!!chat?.busy} />
        {/* One composer per chat: a draft never follows you into another chat. */}
        <Composer
          key={id}
          sessionId={id}
          busy={!!chat?.busy}
          onSend={send}
          autoFocus={!onPhone()}
        />
      </div>
    </main>
  )
}
