// One message in a chat. Your messages on the right; replies with their text
// (Markdown), the images and tool calls in it where they happened, and what
// happened to it: still arriving, stopped, interrupted (kept, with Retry),
// failed (the reason, with Retry), or a Retry that may charge again.

import { memo, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Clapperboard,
  Copy,
  FileText,
  FolderOpen,
  GitBranch,
  ImagePlus,
  Info,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Wrench
} from 'lucide-react'
import {
  drawsCode,
  isCodeDrawing,
  type Message,
  type ReplyImage,
  type ReplyItem,
  type ReplyTool,
  type ToolIcon
} from '@shared/chat'
import type { Asset, Session } from '@shared/entities'
import { confirmLabel } from '@shared/gate'
import { COPY_CHANGE_LABEL } from '@shared/edits'
import { splitHelperReply } from '@shared/prompt-helper'
import { api, errorMessage } from '@/lib/api'
import { formatCost, costBreakdown } from '@/lib/cost'
import { modelLabel, sentModelLabel, useCatalog } from '@/lib/models'
import { openSession, useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Tooltip } from '../ui/tooltip'
import { ImageCard } from './ImageCard'
import { imageUrl } from '@/lib/attachments'
import { fileTrays } from '@/lib/composer-drafts'
import { FileChips } from './FileTray'
import { startDraft } from '@/lib/composer-drafts'
import { animateInComposer } from '@/lib/animate'
import { onPhone, onlyOnPc, phoneReadOnly, subscribePhoneReadOnly } from '@/lib/platform'
import { ImageActionDialog } from '../edit/ImageActionDialog'
import { useCardGuard } from '@/lib/card-guard'
import { Markdown } from './Markdown'
import { PromptCard } from './PromptCard'
import { FileCardBody } from './FileCard'

const run = (p: Promise<unknown>): void => {
  p.catch((e: unknown) => toast.error('Didn’t work', { description: errorMessage(e) }))
}

// Cards save their label and icon (from the tool registry). Older saved
// cards have neither: these keep them reading as before.
const TOOL_LABEL: Record<string, string> = {
  create_image: 'Create image',
  edit_image: 'Edit image',
  create_video: 'Create video'
}
const OLD_ICON: Record<string, ToolIcon> = {
  create_image: 'image-plus',
  edit_image: 'pencil',
  create_video: 'clapperboard'
}
/** A card's icon: its own, the old image tools' one, or the generic one for any other tool. */
function ToolCardIcon({ item }: { item: ReplyTool }) {
  const c = 'size-4 text-muted-foreground'
  switch (item.icon ?? OLD_ICON[item.name] ?? 'wrench') {
    case 'image-plus':
      return <ImagePlus className={c} />
    case 'pencil':
      return <Pencil className={c} />
    case 'clapperboard':
      return <Clapperboard className={c} />
    case 'sparkles':
      return <Sparkles className={c} />
    case 'folder-open':
      return <FolderOpen className={c} />
    case 'search':
      return <Search className={c} />
    case 'file-text':
      return <FileText className={c} />
    default:
      return <Wrench className={c} />
  }
}

/** How long a clip has been under way ("1:23"), ticking once a second. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return (
    <span className="tabular-nums" data-elapsed>
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </span>
  )
}

function ToolCard({
  item,
  sessionId,
  messageId
}: {
  item: ReplyTool
  sessionId: string
  messageId: string
}) {
  const catalog = useCatalog()
  // Approval (the tool's setting) reads "Allow"; the spending gate's OK reads "Send".
  const approval = item.confirm?.reason === 'approval'
  // A newly shown card's OK ignores presses for a moment (1.10.2).
  const okReady = useCardGuard(item.confirm?.card ?? item.confirm?.message ?? '')
  return (
    <div
      className={cn(
        'my-2 w-full max-w-[560px] rounded-xl border bg-card px-3 py-2.5 text-[13px]',
        item.status === 'waiting'
          ? 'border-warning/50'
          : item.status === 'failed' || item.status === 'refused'
            ? 'border-destructive/30'
            : 'border-border'
      )}
      data-tool-card={item.status}
    >
      <div className="flex items-center gap-2">
        <ToolCardIcon item={item} />
        <span className="font-medium">{item.label ?? TOOL_LABEL[item.name] ?? item.name}</span>
        {item.model && (
          <span className="text-2xs text-muted-foreground">
            with {modelLabel(catalog, item.model)}
          </span>
        )}
        <span className="ml-auto text-2xs text-muted-foreground">
          {item.status === 'running' && (
            <span className="inline-flex items-center gap-1">
              <Loader2 className="size-3 animate-spin" />
              {item.detached ? (
                <>
                  Making the video…
                  {item.startedAt && <Elapsed since={item.startedAt} />}
                </>
              ) : typeof item.progress === 'number' ? (
                `${Math.round(item.progress * 100)}%`
              ) : (
                'Working…'
              )}
            </span>
          )}
          {item.status === 'waiting' && (item.file ? 'Waiting for you' : 'Waiting for your OK')}
          {item.status === 'done' && 'Done'}
          {item.status === 'refused' && 'Not done'}
          {item.status === 'cancelled' && 'Stopped'}
          {item.status === 'failed' && 'Failed'}
          {item.charged === 'no'
            ? ' · Not charged ($0)'
            : item.charged === 'maybe'
              ? ` · May have been charged${item.estimate ? ` (≈ ${formatCost(item.estimate)})` : ''}`
              : item.estimate && item.status !== 'waiting' && ` · ≈ ${formatCost(item.estimate)}`}
        </span>
      </div>
      {item.prompt && (
        <div className="mt-1 line-clamp-3 text-2xs text-muted-foreground selectable">
          {item.prompt}
        </div>
      )}
      {!item.prompt && item.summary && (
        <div className="mt-1 line-clamp-3 text-2xs text-muted-foreground selectable">
          {item.summary}
        </div>
      )}
      {item.note && <div className="mt-1 text-2xs text-warning">{item.note}</div>}
      {item.status === 'running' && item.detached && (
        <div className="mt-2 flex items-center gap-2" data-clip-running>
          <span className="flex-1 text-2xs text-muted-foreground">
            It’s made in the background: you can keep chatting. It appears here when it’s done.
          </span>
          <Tooltip content="Stop it. Google can’t cancel a clip, so it may still be charged, and it’s lost.">
            <Button
              size="xs"
              variant="outline"
              aria-label="Stop this video"
              onClick={() => run(api.stopClip(sessionId, messageId, item.key))}
            >
              <Square className="size-3 fill-current" />
              Stop
            </Button>
          </Tooltip>
        </div>
      )}
      {item.error && (
        <div className="mt-1 text-2xs text-destructive">
          {item.error.title}: {item.error.message}
        </div>
      )}
      {/* A file tool's card (Phase 12b): what would be sent, with Send and Cancel. */}
      {item.file && <FileCardBody item={item} sessionId={sessionId} messageId={messageId} />}
      {item.status === 'waiting' && item.confirm && item.confirm.reason !== 'file' && (
        <div
          className="mt-2 flex items-center gap-2 rounded-lg bg-warning-soft px-2.5 py-2"
          data-tool-confirm={approval ? 'approval' : 'cost'}
        >
          <AlertTriangle className="size-3.5 shrink-0 text-warning" />
          <span className="flex-1 text-2xs">{item.confirm.message}</span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => run(api.confirm(sessionId, messageId, item.key, false))}
          >
            Skip
          </Button>
          {onlyOnPc(item.confirm) ? (
            <PcOnly approval={approval} />
          ) : (
            <Button
              size="xs"
              variant="primary"
              onClick={() => {
                if (okReady())
                  run(api.confirm(sessionId, messageId, item.key, true, item.confirm?.card))
              }}
            >
              {approval ? 'Allow' : confirmLabel(item.confirm)}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/** The reply's text split around its images and tool calls (each at its place). */
function segments(
  text: string,
  items: ReplyItem[]
): ({ kind: 'text'; text: string } | { kind: 'item'; item: ReplyItem })[] {
  const sorted = [...items].sort((a, b) => a.at - b.at)
  const out: ({ kind: 'text'; text: string } | { kind: 'item'; item: ReplyItem })[] = []
  let pos = 0
  for (const it of sorted) {
    const at = Math.min(Math.max(it.at, pos), text.length)
    if (at > pos) out.push({ kind: 'text', text: text.slice(pos, at) })
    out.push({ kind: 'item', item: it })
    pos = at
  }
  if (pos < text.length) out.push({ kind: 'text', text: text.slice(pos) })
  return out
}

function Reply({ m }: { m: Message }) {
  const parts = segments(m.text, m.items ?? [])
  const streaming = m.status === 'sending' || m.status === 'streaming'
  // Images in a row together, tool cards on their own.
  const blocks: (
    | { kind: 'text'; text: string }
    | { kind: 'images'; items: ReplyImage[] }
    | { kind: 'tool'; item: ReplyTool }
  )[] = []
  for (const p of parts) {
    if (p.kind === 'text') blocks.push(p)
    else if (p.item.type === 'image') {
      const last = blocks[blocks.length - 1]
      if (last?.kind === 'images') last.items.push(p.item)
      else blocks.push({ kind: 'images', items: [p.item] })
    } else blocks.push({ kind: 'tool', item: p.item })
  }
  return (
    <div className="min-w-0">
      {blocks.map((b, i) =>
        b.kind === 'text' ? (
          <Markdown key={i} text={b.text} />
        ) : b.kind === 'images' ? (
          <div key={i} className="my-2 flex flex-wrap gap-2">
            {b.items.map((it) => (
              <ImageCard
                key={it.key}
                item={it}
                messageId={m.id}
                sessionId={m.sessionId}
                replyWorking={streaming}
              />
            ))}
          </div>
        ) : (
          <ToolCard key={i} item={b.item} sessionId={m.sessionId} messageId={m.id} />
        )
      )}
      {streaming && !m.text && !(m.items ?? []).length && (
        <div className="flex items-center gap-2 text-[13px] text-muted-foreground" data-thinking>
          <Loader2 className="size-3.5 animate-spin" />{' '}
          {m.status === 'sending' ? 'Sending…' : 'Thinking…'}
        </div>
      )}
      {!streaming &&
        !m.text.trim() &&
        // A reply that made images (a Direct one, say) needs no note.
        !(m.items ?? []).some((i) => i.type === 'image') &&
        (m.status === 'done' || m.status === 'stopped') && (
          <div className="text-[13px] text-muted-foreground" data-empty-reply>
            {m.status === 'stopped'
              ? 'Stopped before the chat model wrote a reply.'
              : 'The chat model didn’t write any text.'}
          </div>
        )}
      {streaming && m.text && (
        <span
          className="ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-sm bg-foreground/40 align-middle"
          aria-hidden
        />
      )}
    </div>
  )
}

function PcOnly({ approval }: { approval?: boolean }) {
  return (
    <span
      className="shrink-0 rounded-full bg-background/70 px-2 py-0.5 text-2xs font-medium text-foreground"
      data-pc-only
    >
      {approval ? 'Approve this on your PC' : 'Confirm this on your PC'}
    </span>
  )
}

function Status({ m }: { m: Message }) {
  const retry = (): void => run(api.retry(m.sessionId, m.id))
  // A newly shown card's OK ignores presses for a moment (1.10.2).
  const okReady = useCardGuard(m.confirm?.card ?? m.confirm?.message ?? '')
  // A Direct video that may have been charged is never sent again (Phase 9b):
  // a new message makes another clip, and asks first.
  const clipCharged = m.charged === 'maybe' && !!m.items?.some((i) => i.key === 'direct-video')
  const again = clipCharged ? (
    <span className="text-muted-foreground" data-clip-no-retry>
      It may have been charged, so it isn’t sent again: send a new message for another clip.
    </span>
  ) : null
  if (m.confirm && (m.status === 'failed' || m.status === 'interrupted' || m.status === 'stopped'))
    return (
      <div
        className="mt-2 flex items-center gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-2xs"
        data-retry-confirm
      >
        <AlertTriangle className="size-3.5 text-warning" />
        <span className="flex-1">{m.confirm.message}</span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => run(api.confirmRetry(m.sessionId, m.id, false))}
        >
          Cancel
        </Button>
        {onlyOnPc(m.confirm) ? (
          <PcOnly />
        ) : (
          !m.confirm.blocked && (
            <Button
              size="xs"
              variant="primary"
              onClick={() => {
                if (okReady()) run(api.confirmRetry(m.sessionId, m.id, true, m.confirm?.card))
              }}
            >
              {confirmLabel(m.confirm, 'Retry anyway')}
            </Button>
          )
        )}
      </div>
    )
  if (m.status === 'interrupted')
    return (
      <div className="mt-2 flex items-center gap-2 text-2xs text-warning" data-status="interrupted">
        <AlertTriangle className="size-3.5" />
        The app closed before this reply finished
        {m.charged === 'maybe' ? ' (it may have been charged)' : ''}. What arrived is kept.
        {again ?? (
          <Button size="xs" variant="outline" onClick={retry}>
            <RefreshCw /> Retry
          </Button>
        )}
      </div>
    )
  if (m.status === 'failed')
    return (
      <div
        className="mt-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[13px]"
        data-status="failed"
      >
        <div className="font-medium text-destructive">{m.error?.title ?? 'The reply failed'}</div>
        {m.error?.message && (
          <div className="mt-0.5 text-2xs text-muted-foreground">{m.error.message}</div>
        )}
        {m.charged === 'no' && (
          <div className="mt-0.5 text-2xs text-muted-foreground" data-not-charged>
            Not charged.
          </div>
        )}
        {m.charged === 'maybe' && (
          <div className="mt-0.5 flex items-center gap-1 text-2xs text-warning" data-may-be-charged>
            <AlertTriangle className="size-3" />
            It may have been charged.
          </div>
        )}
        {m.error?.moderation?.categories?.length ? (
          <div className="mt-0.5 text-2xs text-muted-foreground">
            Flagged: {m.error.moderation.categories.join(', ')}
          </div>
        ) : null}
        <div className="mt-2 flex items-center gap-2 text-2xs">
          {again ?? (
            <Button size="xs" variant="outline" onClick={retry}>
              <RefreshCw /> Retry
            </Button>
          )}
          {m.error?.link && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => run(api.openExternal(m.error!.link!.url))}
              data-error-link
            >
              {m.error.link.label}
            </Button>
          )}
        </div>
      </div>
    )
  // You pressed Stop: shown at once, while it waits for the provider (its id, the cancel).
  if (m.stopping && (m.status === 'sending' || m.status === 'streaming'))
    return (
      <div
        className="mt-1 flex items-center gap-2 text-2xs text-muted-foreground"
        data-status="stopping"
        role="status"
      >
        <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
        Stopping…
      </div>
    )
  if (m.status === 'stopped')
    return (
      <div
        className="mt-1 flex items-center gap-2 text-2xs text-muted-foreground"
        data-status="stopped"
      >
        Stopped.
        {m.charged === 'maybe' && ' It may have been charged.'}
        {again ?? (
          <button type="button" className="text-primary hover:underline" onClick={retry}>
            Retry
          </button>
        )}
      </div>
    )
  return null
}

/**
 * A message's footer (model, cost and its action icons): always shown (1.7.1;
 * before, only on hover). Only the actions that apply to the message; on the
 * phone only what it can do there (Copy, and Branch unless it's read-only).
 */
const FOOTER = 'mt-1 flex items-center gap-1 text-2xs text-subtle-foreground'

/**
 * A new chat from this message: everything up to it, or (`before`, your own
 * message) everything before it, with your message back in the composer.
 */
function branchFrom(m: Message, before: boolean, set: (p: { sessions: Session[] }) => void): void {
  api.branchSession(m.sessionId, m.id, before).then(
    (s) => {
      if (before) {
        startDraft(s.id, m.text, m.attachments)
        // Its files come back in the composer too (Phase 11).
        if (m.files?.length) fileTrays.set(s.id, [...m.files])
        // An "Animate SVG" message is one again in the new chat.
        if (m.animate) animateInComposer(s.id, { sourceId: m.animate.sourceId })
        // The drawing it was changing, too (1.14.0).
        if (m.drawFrom) animateInComposer(s.id, { sourceId: m.drawFrom, change: true })
      }
      toast.success('Branched', { description: s.title })
      void api.listSessions().then((sessions) => set({ sessions }))
      openSession(s.id)
    },
    (e: unknown) => toast.error('Couldn’t branch', { description: errorMessage(e) })
  )
}

/** One of a message's action icons: a real button (Tab, Enter, Space), named, with its tooltip. */
function ActionIcon({
  label,
  tip,
  onClick,
  children
}: {
  label: string
  tip: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip content={tip}>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={label}
        data-message-action={label}
        className="size-7 text-subtle-foreground hover:text-foreground"
        onClick={onClick}
      >
        {children}
      </Button>
    </Tooltip>
  )
}

/**
 * Branch and Edit & resend are writes: the phone shows them only when it isn't
 * read-only. Live: an open chat re-renders when the PC changes the setting.
 */
const useCanBranch = (): boolean => !useSyncExternalStore(subscribePhoneReadOnly, phoneReadOnly)

/** The one finished image a reply made, if it made exactly one. */
function onlyImage(m: Message): string | undefined {
  const done = (m.items ?? []).filter(
    (i): i is ReplyImage => i.type === 'image' && i.status === 'done' && !!i.assetId
  )
  return done.length === 1 ? done[0].assetId : undefined
}

/**
 * Regenerate (1.7.1): only on a reply with exactly one finished image that
 * can be regenerated (still in the library, not a video or a conversion), on
 * the PC. It opens that image's own Regenerate dialog (its estimate and OK).
 */
function RegenerateIcon({ m, assetId }: { m: Message; assetId: string }) {
  const [asset, setAsset] = useState<Asset | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let live = true
    void api.getAsset(assetId).then((a) => live && setAsset(a))
    return () => {
      live = false
    }
  }, [assetId])
  if (
    !asset ||
    asset.media === 'video' ||
    asset.lineage?.kind === 'convert' ||
    isCodeDrawing(asset)
  )
    return null
  return (
    <>
      <ActionIcon
        label="Regenerate"
        tip="Make this image again (shows the cost first)"
        onClick={() => setOpen(true)}
      >
        <RefreshCw />
      </ActionIcon>
      {open && (
        <ImageActionDialog
          sessionId={m.sessionId}
          asset={asset}
          kind="regenerate"
          open={open}
          onOpenChange={setOpen}
        />
      )}
    </>
  )
}

/** Replies that are finished one way or another (not still being written or waiting). */
const BRANCHABLE = new Set<Message['status']>(['done', 'stopped', 'interrupted', 'failed'])

export const MessageView = memo(function MessageView({
  m,
  asked
}: {
  m: Message
  /** A prompt helper reply's request (Phase 14b). */
  asked?: Message
}) {
  const catalog = useCatalog()
  const set = useApp((s) => s.set)
  const canBranch = useCanBranch()
  if (m.role === 'user')
    return (
      <div className="group flex justify-end" data-message="user" data-message-id={m.id}>
        <div className="max-w-[78%]">
          {!!m.files?.length && <FileChips files={m.files} className="mb-1.5 justify-end" />}
          {!!m.attachments?.length && (
            <ul
              className="mb-1.5 flex flex-wrap justify-end gap-1.5"
              aria-label="Images sent with this message"
              data-user-attachments
            >
              {m.attachments.map((a) => (
                <li
                  key={a.assetId}
                  className="checkerboard relative size-14 overflow-hidden rounded-lg border border-border"
                  title={`${a.role === 'edit' ? 'Edited' : 'Reference'}${a.maskId ? ' · with a mask' : a.markupId ? ' · with markup' : ''}${a.changes?.length ? ` · sent as a copy (${a.changes.map((c) => COPY_CHANGE_LABEL[c]).join(', ')})` : ''}`}
                >
                  <img
                    // Its thumbnail, never the full file (1.10.0: one may be 8K).
                    src={imageUrl(a.assetId, 'thumb-256')}
                    alt={a.role === 'edit' ? 'The image to edit' : 'A reference image'}
                    className="size-full object-cover"
                  />
                  <span className="absolute top-0.5 left-0.5 rounded bg-background/85 px-1 text-[10px]">
                    {a.role === 'edit'
                      ? a.maskId
                        ? 'Mask'
                        : a.markupId
                          ? 'Markup'
                          : 'Edit'
                      : 'Ref'}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {m.action && (
            <div className="mb-1 text-right text-2xs text-muted-foreground" data-user-action>
              {m.action.kind === 'variation'
                ? 'Variations'
                : m.action.kind === 'regenerate'
                  ? 'Regenerate'
                  : 'Remove background'}
            </div>
          )}
          {m.helper && (
            <div className="mb-1 text-right text-2xs text-muted-foreground" data-helper-request>
              <Sparkles className="mr-1 inline size-3" />
              Prompt helper
            </div>
          )}
          <div
            data-user-text
            className="selectable rounded-2xl rounded-br-md bg-secondary px-4 py-2.5 text-[14px] leading-[1.6] whitespace-pre-wrap"
          >
            {m.text}
          </div>
          <div className={cn(FOOTER, 'justify-end')} data-message-actions>
            {m.send && (
              <span className="mr-1">
                {m.send.mode === 'direct'
                  ? `Direct · ${sentModelLabel(catalog, m.send.imageModel)}`
                  : m.send.mode === 'general'
                    ? `General · ${sentModelLabel(catalog, m.send.chatModel)}`
                    : `${sentModelLabel(catalog, m.send.chatModel)} · ${drawsCode(m.send) ? 'Code drawing' : sentModelLabel(catalog, m.send.imageModel)}`}
              </span>
            )}
            {m.text && (
              <ActionIcon label="Copy" tip="Copy" onClick={() => run(api.copyText(m.text))}>
                <Copy />
              </ActionIcon>
            )}
            {m.status === 'done' && canBranch && (
              <ActionIcon
                label="Edit & resend"
                tip="Edit and send again: opens a new chat with everything before this message, and this message in the box. This chat isn’t changed."
                onClick={() => branchFrom(m, true, set)}
              >
                <Pencil />
              </ActionIcon>
            )}
          </div>
        </div>
      </div>
    )
  // Regenerate: the PC only (as on the image card), a reply with exactly one finished image.
  const regen = m.status === 'done' && !onPhone() ? onlyImage(m) : undefined
  return (
    <div className="group" data-message="assistant" data-message-id={m.id} data-status={m.status}>
      {m.notices?.map((n) => (
        <div
          key={n}
          className="mb-2 flex items-start gap-2 rounded-lg bg-secondary px-3 py-2 text-2xs text-muted-foreground"
          data-notice
        >
          <Info className="mt-px size-3.5 shrink-0" /> {n}
        </div>
      ))}
      {m.helper && m.text ? <PromptCard m={m} asked={asked} /> : <Reply m={m} />}
      <Status m={m} />
      <div className={FOOTER} data-message-actions>
        {m.cost && (
          <span className="mr-1" title={costBreakdown(m.cost)} data-message-cost>
            {formatCost(m.cost)}
          </span>
        )}
        {m.text && (
          <ActionIcon
            label="Copy"
            tip="Copy"
            // A Prompt card copies its prompt: never the "Settings:" note (Phase 14b).
            onClick={() => run(api.copyText(m.helper ? splitHelperReply(m.text).prompt : m.text))}
          >
            <Copy />
          </ActionIcon>
        )}
        {regen && <RegenerateIcon key={regen} m={m} assetId={regen} />}
        {BRANCHABLE.has(m.status) && canBranch && (
          <ActionIcon
            label="Branch"
            tip="Branch: a new chat with everything up to here"
            onClick={() => branchFrom(m, false, set)}
          >
            <GitBranch />
          </ActionIcon>
        )}
      </div>
    </div>
  )
})
