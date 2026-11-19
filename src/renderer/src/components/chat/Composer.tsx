// The composer: a multiline input, the two model pickers (Chat, with the
// reasoning effort, and Create with Image / Video tabs), an options popover
// for the image model (drawn from its capability map), Chat / Direct mode, the estimated cost next to Send, and
// Send (Ctrl+Enter) / Stop. While a reply is under way you can keep sending:
// messages wait in the queue under the composer.

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ArrowUp,
  ChevronDown,
  Loader2,
  SlidersHorizontal,
  Square,
  TriangleAlert
} from 'lucide-react'
import type { Draft, Estimate, SendOptions } from '@shared/chat'
import { coerceEffort, coerceImageOptions } from '@shared/options'
import type { ModelKind, ModelRef } from '@shared/providers/types'
import { api, errorMessage } from '@/lib/api'
import { imageCapsOf, modelInfo, useCatalog } from '@/lib/models'
import { cn, MOD } from '@/lib/utils'
import { formatCost } from '@/lib/cost'
import { ModelPicker } from '../models/ModelPicker'
import { Button } from '../ui/button'
import { Kbd } from '../ui/kbd'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Segmented } from '../ui/segmented'
import { Tooltip } from '../ui/tooltip'
import {
  BackgroundControl,
  CountControl,
  ExtrasControls,
  FormatControl,
  PartialsControl,
  QualityControl,
  SizeControl
} from '../settings/GenerationControls'

function OptionRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1">
      <span className="text-[12.5px] text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

/**
 * Unsent text per chat ('' is Home), kept while the window is open: switching
 * chats unmounts the composer, and coming back brings your draft back.
 */
const drafts = new Map<string, string>()

export function Composer({
  sessionId,
  busy,
  onSend,
  autoFocus
}: {
  /** null: a new chat (Home); the chat is made when you send. */
  sessionId: string | null
  busy: boolean
  onSend: (draft: Draft) => Promise<void>
  autoFocus?: boolean
}) {
  const catalog = useCatalog()
  const draftKey = sessionId ?? ''
  const [text, setTextState] = useState(() => drafts.get(draftKey) ?? '')
  const setText = (v: string): void => {
    setTextState(v)
    if (v) drafts.set(draftKey, v)
    else drafts.delete(draftKey)
  }
  const [opts, setOpts] = useState<SendOptions | null>(null)
  const [estimate, setEstimate] = useState<Estimate | null>(null)
  const [sending, setSending] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let live = true
    void api.sendDefaults(sessionId).then((o) => {
      if (live) setOpts(o)
    })
    return () => {
      live = false
    }
  }, [sessionId])

  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus, sessionId])

  // The estimate follows what you type and choose (debounced).
  useEffect(() => {
    if (!opts) return
    const t = window.setTimeout(() => {
      api.estimate(sessionId, { ...opts, text: text || ' ' }).then(
        (e) => setEstimate(e),
        () => undefined
      )
    }, 300)
    return () => window.clearTimeout(t)
  }, [opts, text, sessionId])

  if (!opts) return <div className="h-[120px]" />

  const imageInfo = modelInfo(catalog, opts.imageModel)
  const imageCaps = imageCapsOf(catalog, opts.imageModel)
  const imageLabel = imageInfo?.label ?? opts.imageModel.model
  // The effort as the chat model allows it now: one OpenAI refused (remembered
  // for the model) shows, and is sent, as the nearest allowed value.
  const effort = coerceEffort(opts.reasoningEffort, modelInfo(catalog, opts.chatModel)?.chat).value

  const change = (patch: Partial<SendOptions>): void => {
    const next = { ...opts, ...patch, image: { ...opts.image, ...(patch.image ?? {}) } }
    setOpts(next)
    // A chat keeps its own choices (they win over the global defaults).
    if (sessionId) void api.setSessionOptions(sessionId, next).catch(() => undefined)
  }
  const pick = (kind: ModelKind, r: ModelRef): void => {
    if (kind === 'chat') {
      const e = coerceEffort(opts.reasoningEffort, modelInfo(catalog, r)?.chat)
      change({ chatModel: r, reasoningEffort: e.value })
      if (e.changes.length) toast('Adjusted', { description: e.changes.join(' · ') })
    } else if (kind === 'video') change({ videoModel: r })
    else {
      const info = modelInfo(catalog, r)
      const c = coerceImageOptions(opts.image, imageCapsOf(catalog, r), info?.label)
      change({ imageModel: r, image: c.value })
      if (c.changes.length)
        toast(`Adjusted for ${info?.label ?? r.model}`, { description: c.changes.join(' · ') })
    }
  }

  /**
   * While a reply is under way nothing here stops it, except "Stop and send
   * now": Ctrl+Enter queues (sent when the reply finishes), "Send now" adds it
   * at the reply's next step (between tool calls), or when it finishes.
   */
  const send = async (how: 'queue' | 'steer' | 'stop' = 'queue'): Promise<void> => {
    if (!text.trim() || sending) return
    setSending(true)
    try {
      const draft = {
        ...opts,
        reasoningEffort: effort,
        text,
        ...(how === 'steer' && busy ? { steer: true } : {})
      }
      if (how === 'stop' && sessionId && busy) {
        // Queued, then sent at once: the reply is stopped and this goes now.
        const m = await api.send(sessionId, draft)
        await api.stopAndSendNow(sessionId, m.id)
      } else await onSend(draft)
      setText('')
    } catch (e) {
      toast.error('Not sent', { description: errorMessage(e) })
    } finally {
      setSending(false)
      ref.current?.focus()
    }
  }

  const direct = opts.mode === 'direct'
  const confirm = estimate?.confirm

  return (
    <div className="rounded-2xl border border-border bg-card shadow-card" data-composer>
      <textarea
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            // While busy: queued (sent when the reply finishes); never stops it.
            void send('queue')
          }
        }}
        rows={3}
        placeholder={
          direct
            ? 'Your exact prompt goes to the image model…'
            : busy
              ? 'Keep typing: it’s sent when the reply finishes…'
              : 'Describe an image, or ask for a change…'
        }
        aria-label="Message"
        className="block max-h-[40vh] min-h-[72px] w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[14px] outline-none placeholder:text-subtle-foreground"
      />
      <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5">
        <Segmented
          ariaLabel="Mode"
          value={opts.mode}
          onChange={(mode) => change({ mode })}
          options={[
            {
              value: 'chat',
              label: 'Chat',
              title: 'The chat model talks with you and makes images'
            },
            { value: 'direct', label: 'Direct', title: 'Your exact prompt goes to the image model' }
          ]}
        />
        {direct ? (
          <span
            className="text-2xs text-muted-foreground"
            data-direct-hint
            title="Direct mode sends your exact prompt to the image model: no chat model, so no reasoning effort"
          >
            Chat &amp; reasoning: not used in Direct mode
          </span>
        ) : (
          <ModelPicker
            kinds={['chat']}
            ariaLabel="Chat model"
            prefix="Chat"
            value={{ chat: opts.chatModel }}
            onPick={pick}
            effort={{
              value: effort,
              onChange: (reasoningEffort) => change({ reasoningEffort })
            }}
            className="h-7 max-w-[280px] border-transparent bg-secondary text-[12.5px] shadow-none"
            trigger={undefined}
          />
        )}
        <ModelPicker
          kinds={['image', 'video']}
          ariaLabel="Create model"
          value={{ image: opts.imageModel, video: opts.videoModel }}
          onPick={pick}
          className="h-7 max-w-[240px] border-transparent bg-secondary text-[12.5px] shadow-none"
        />
        <Popover>
          <Tooltip content="Options">
            <PopoverTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label="Options">
                <SlidersHorizontal />
              </Button>
            </PopoverTrigger>
          </Tooltip>
          <PopoverContent className="w-[420px]" align="start" data-options-popover>
            <div className="mb-1 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
              {imageLabel}
            </div>
            <OptionRow label="Size">
              <SizeControl
                key={opts.imageModel.model}
                value={opts.image.size}
                caps={imageCaps}
                label={imageLabel}
                width={220}
                onChange={(size) => change({ image: { ...opts.image, size } })}
              />
            </OptionRow>
            {imageCaps.qualities.length > 0 && (
              <OptionRow label="Quality">
                <QualityControl
                  value={opts.image.quality}
                  caps={imageCaps}
                  label={imageLabel}
                  onChange={(quality) => change({ image: { ...opts.image, quality } })}
                />
              </OptionRow>
            )}
            <OptionRow label="Images">
              <CountControl
                value={opts.image.count}
                max={
                  imageCaps.singleImageFormats?.includes(opts.image.format) ? 1 : imageCaps.maxCount
                }
                onChange={(count) => change({ image: { ...opts.image, count } })}
              />
            </OptionRow>
            {imageCaps.formats.length > 1 && (
              <OptionRow label="Format">
                <FormatControl
                  value={opts.image.format}
                  caps={imageCaps}
                  label={imageLabel}
                  onChange={(format) => change({ image: { ...opts.image, format } })}
                />
              </OptionRow>
            )}
            {imageCaps.backgrounds.length > 1 && (
              <OptionRow label="Background">
                <BackgroundControl
                  value={opts.image.background}
                  format={opts.image.format}
                  caps={imageCaps}
                  label={imageLabel}
                  onChange={(background) => change({ image: { ...opts.image, background } })}
                />
              </OptionRow>
            )}
            {imageCaps.maxPartialImages > 0 && (
              <OptionRow label="Previews">
                <PartialsControl
                  value={opts.stream ? opts.image.partialImages : 0}
                  caps={imageCaps}
                  format={opts.image.format}
                  onChange={(n) =>
                    change({ stream: n > 0, image: { ...opts.image, partialImages: n } })
                  }
                />
              </OptionRow>
            )}
            <ExtrasControls
              values={opts.image}
              caps={imageCaps}
              onChange={(id, v) =>
                change({ image: { ...opts.image, extras: { ...opts.image.extras, [id]: v } } })
              }
              row={(spec, control) => (
                <OptionRow key={spec.id} label={spec.label}>
                  {control}
                </OptionRow>
              )}
            />
          </PopoverContent>
        </Popover>
        <div className="ml-auto flex items-center gap-2">
          <span
            className={cn(
              'flex items-center gap-1 text-2xs tabular-nums',
              confirm ? 'text-warning' : 'text-muted-foreground'
            )}
            data-estimate
            title={
              estimate
                ? `${estimate.models}${estimate.includesImage ? ' · includes one image (the chat may make none, or more)' : ''}${confirm ? `\n${confirm.message}` : ''}`
                : undefined
            }
          >
            {!estimate ? <Loader2 className="size-3 animate-spin" /> : null}
            {confirm && <TriangleAlert className="size-3" />}
            {estimate
              ? `≈ ${formatCost(estimate.cost)}${confirm ? (confirm.blocked ? ' · over daily cap' : ' · asks first') : ''}`
              : ''}
          </span>
          {busy && sessionId && (
            <Tooltip content="Stop the reply (its text so far is kept)">
              <Button
                size="icon-sm"
                variant="outline"
                aria-label="Stop"
                onClick={() => void api.stop(sessionId)}
              >
                <Square className="fill-current" />
              </Button>
            </Tooltip>
          )}
          {busy ? (
            <div className="flex items-center">
              <Tooltip content="Added at the reply’s next step (it keeps what it did), or when it finishes. Ctrl+Enter queues it instead.">
                <Button
                  size="sm"
                  variant="primary"
                  className="rounded-r-none"
                  disabled={!text.trim() || sending}
                  onClick={() => void send('steer')}
                  aria-label="Send now"
                >
                  {sending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
                  Send now
                </Button>
              </Tooltip>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="sm"
                    variant="primary"
                    className="rounded-l-none border-l border-white/20 px-1.5"
                    disabled={!text.trim() || sending}
                    aria-label="More ways to send"
                  >
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => void send('queue')}>
                    Queue: send when the reply finishes ({MOD}↵)
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void send('stop')}>
                    Stop the reply and send now
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={!text.trim() || sending}
              onClick={() => void send()}
              aria-label="Send"
            >
              {sending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
              Send
              <Kbd className="border-white/30 bg-transparent text-white/80">{MOD}↵</Kbd>
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
