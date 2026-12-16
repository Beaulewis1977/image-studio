// The queue under the composer: messages you sent while a reply was under
// way, in order. Edit or remove one, or "Stop and send now". A message that
// needs your OK (over your per-request limit, unknown price, video) waits
// here with Send / Remove; the daily cap can't be confirmed past. After a
// restart the queue waits for you ("Resume queue"), never sending by itself.

import { useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, MoreHorizontal, Pause, Pencil, Play, X } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import type { Message } from '@shared/chat'
import { confirmLabel } from '@shared/gate'
import { upscaleTitle } from '@shared/upscale'
import { onlyOnPc } from '@/lib/platform'
import { api, errorMessage } from '@/lib/api'
import { Button } from '../ui/button'
import { Textarea } from '../ui/input'
import { Tooltip } from '../ui/tooltip'

const run = (p: Promise<unknown>): void => {
  p.catch((e: unknown) => toast.error('Didn’t work', { description: errorMessage(e) }))
}

function Row({ m, busy }: { m: Message; busy: boolean }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(m.text)
  /** An Upscale (1.10.0) sends no words: nothing to edit, its title instead. */
  const upscale = m.action?.kind === 'upscale'
  return (
    <li className="rounded-lg border border-border bg-card px-3 py-2" data-queued={m.status}>
      {editing ? (
        <div className="space-y-1.5">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            aria-label="Edit queued message"
            autoFocus
          />
          <div className="flex justify-end gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setText(m.text)
                setEditing(false)
              }}
            >
              Cancel
            </Button>
            <Button
              size="xs"
              variant="primary"
              onClick={() => {
                run(api.editQueued(m.sessionId, m.id, text))
                setEditing(false)
              }}
            >
              Save
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <div
            className="min-w-0 flex-1 truncate text-[13px]"
            title={m.text}
            {...(upscale ? { 'data-queued-upscale': true } : {})}
          >
            {upscale ? upscaleTitle(m.send?.image.extras.image_size) : m.text}
            {busy && m.status === 'queued' && (
              <div className="mt-0.5 text-2xs text-muted-foreground" data-queue-when>
                {m.steer ? 'Will be added at the next step' : 'Will send when the reply finishes'}
              </div>
            )}
          </div>
          {!upscale && (
            <Tooltip content="Edit">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Edit"
                onClick={() => setEditing(true)}
              >
                <Pencil />
              </Button>
            </Tooltip>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-xs" variant="ghost" aria-label="More">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => run(api.stopAndSendNow(m.sessionId, m.id))}>
                {busy ? 'Stop the reply and send this now' : 'Send this now'}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Tooltip content="Remove">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Remove"
              onClick={() => run(api.removeQueued(m.sessionId, m.id))}
            >
              <X />
            </Button>
          </Tooltip>
        </div>
      )}
      {m.status === 'waiting' && m.confirm && (
        <div
          className="mt-1.5 flex items-center gap-2 rounded-md bg-warning-soft px-2 py-1.5 text-2xs"
          data-needs-ok
        >
          <AlertTriangle className="size-3.5 shrink-0 text-warning" />
          <span className="flex-1">{m.confirm.message}</span>
          {onlyOnPc(m.confirm) ? (
            <span
              className="shrink-0 rounded-full bg-background/70 px-2 py-0.5 font-medium text-foreground"
              data-pc-only
            >
              Confirm this on your PC
            </span>
          ) : (
            !m.confirm.blocked && (
              <Button
                size="xs"
                variant="primary"
                onClick={() => run(api.confirm(m.sessionId, m.id, null, true))}
              >
                {confirmLabel(m.confirm)}
              </Button>
            )
          )}
        </div>
      )}
    </li>
  )
}

export function QueueList({
  sessionId,
  queue,
  paused,
  busy
}: {
  sessionId: string
  queue: Message[]
  paused: boolean
  busy: boolean
}) {
  if (!queue.length) return null
  return (
    <div className="mb-2" data-queue>
      <div className="mb-1 flex items-center gap-2 px-1 text-2xs text-muted-foreground">
        {paused ? <Pause className="size-3" /> : null}
        <span>
          {queue.length} waiting
          {paused
            ? ' · the queue is paused'
            : busy
              ? ' · sent in order when the reply finishes'
              : ''}
        </span>
        {paused && (
          <Button
            size="xs"
            variant="outline"
            className="ml-auto"
            onClick={() => run(api.resumeQueue(sessionId))}
          >
            <Play /> Resume queue
          </Button>
        )}
      </div>
      <ol className="space-y-1.5">
        {queue.map((m) => (
          <Row key={m.id} m={m} busy={busy} />
        ))}
      </ol>
    </div>
  )
}
