// A file tool's card (Phase 12b, hard rule 9): what the AI asked to read from
// your folders, exactly what would be sent (on the PC: the content comes from
// the main process's memory while the card waits, never saved), where it
// goes and how long the provider keeps it, with Send and Cancel. Only the PC
// can Send; the phone sees the card's line and may Cancel. Afterwards: what
// went (its size and SHA-256), or that nothing did.

import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { ReplyTool } from '@shared/chat'
import type { FileCardContent } from '@shared/file-tools'
import { formatBytes, formatUsd } from '@shared/format'
import { api, errorMessage } from '@/lib/api'
import { useCardGuard } from '@/lib/card-guard'
import { onPhone } from '@/lib/platform'
import { Button } from '../ui/button'

const run = (p: Promise<unknown>): void => {
  p.catch((e: unknown) => toast.error('Didn’t work', { description: errorMessage(e) }))
}

/** What's sent, in words: "412 names", "12,345 characters (1–12,345 of 80,000)", "an image, 1.2 MB". */
function fileSizeWords(f: NonNullable<ReplyTool['file']>): string {
  if (f.what === 'names')
    return `${f.count ?? 0} name${f.count === 1 ? '' : 's'} (${(f.chars ?? 0).toLocaleString('en-US')} characters)`
  if (f.what === 'text') {
    const part =
      f.part && (f.part.from > 0 || f.part.to < f.part.of)
        ? ` (${(f.part.from + 1).toLocaleString('en-US')}–${f.part.to.toLocaleString('en-US')} of ${f.part.of.toLocaleString('en-US')})`
        : ''
    return `${(f.chars ?? 0).toLocaleString('en-US')} characters${part}`
  }
  if (f.what === 'image') return `an image, ${formatBytes(f.bytes ?? 0)}`
  return `the whole PDF, ${formatBytes(f.bytes ?? 0)}`
}

/** The content of a waiting card, read from the main process (PC only). */
function useContent(card: string | undefined): FileCardContent | null | 'gone' {
  const [content, setContent] = useState<FileCardContent | null | 'gone'>(null)
  useEffect(() => {
    if (!card || onPhone()) return
    let live = true
    api
      .aiFilePreview(card)
      .then((c) => live && setContent(c ?? 'gone'))
      .catch(() => live && setContent('gone'))
    return () => {
      live = false
    }
  }, [card])
  return content
}

function Preview({ content }: { content: FileCardContent }) {
  const url = useMemo(
    () =>
      content.what === 'image'
        ? URL.createObjectURL(new Blob([content.bytes as BlobPart], { type: content.mime }))
        : null,
    [content]
  )
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url)
    },
    [url]
  )
  const text = (
    <pre
      className="selectable max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 px-2.5 py-2 font-mono text-[11px] leading-relaxed"
      data-file-preview={content.what === 'image' || content.what === 'pdf' ? 'line' : content.what}
      aria-label="Exactly what would be sent"
      tabIndex={0}
    >
      {content.text}
    </pre>
  )
  if (content.what === 'image')
    return (
      <div className="space-y-1.5">
        {text}
        {url && (
          <img
            src={url}
            alt="The image that would be sent (its location data removed)"
            className="max-h-64 max-w-full rounded-md border border-border object-contain"
            data-file-preview="image"
          />
        )}
      </div>
    )
  if (content.what === 'pdf')
    return (
      <div className="space-y-1.5">
        {text}
        <div className="text-muted-foreground" data-file-preview="pdf">
          And the whole PDF ({formatBytes(content.size)}): the app doesn’t show its pages here. The
          next step’s estimate counts it at up to the chat model’s whole input.
        </div>
      </div>
    )
  return text
}

export function FileCardBody({
  item,
  sessionId,
  messageId
}: {
  item: ReplyTool
  sessionId: string
  messageId: string
}) {
  const f = item.file!
  const waiting = item.status === 'waiting' && item.confirm?.reason === 'file'
  const content = useContent(waiting ? item.confirm?.card : undefined)
  // A newly shown card's Send ignores presses for a moment (1.10.2).
  const okReady = useCardGuard(item.confirm?.card ?? '')
  const phone = onPhone()
  return (
    <div className="mt-1.5 space-y-1.5 text-2xs" data-file-card={f.tool}>
      <div className="text-muted-foreground">
        {f.to ? (
          <>
            Goes to <span className="text-foreground">{f.to}</span>, in this reply only.{' '}
          </>
        ) : null}
        {f.keeps}
      </div>
      <div className="text-muted-foreground" data-file-size>
        {fileSizeWords(f)}
        {f.adds && (
          <>
            {' · '}adds about {f.adds.tokens.toLocaleString('en-US')} tokens to the next request
            {f.adds.usd !== null ? ` (≈ ${formatUsd(f.adds.usd)})` : ''}
          </>
        )}
      </div>
      {waiting && !phone && (
        <div className="space-y-2" data-file-waiting>
          {content === null ? (
            <div className="text-muted-foreground">Loading what would be sent…</div>
          ) : content === 'gone' ? (
            <div className="text-muted-foreground">
              This preview isn’t available any more: Cancel, and ask again.
            </div>
          ) : (
            <Preview content={content} />
          )}
          <div className="flex items-center gap-2 rounded-lg bg-warning-soft px-2.5 py-2">
            <span className="flex-1">{item.confirm?.message}</span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => run(api.confirm(sessionId, messageId, item.key, false))}
            >
              Cancel
            </Button>
            <Button
              size="xs"
              variant="primary"
              disabled={!content || content === 'gone'}
              onClick={() => {
                if (okReady())
                  run(api.confirm(sessionId, messageId, item.key, true, item.confirm?.card))
              }}
            >
              Send
            </Button>
          </div>
        </div>
      )}
      {waiting && phone && (
        <div
          className="flex items-center gap-2 rounded-lg bg-warning-soft px-2.5 py-2"
          data-file-waiting-phone
        >
          <span className="flex-1">
            Waiting for your OK on the PC (what would be sent shows there).
          </span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => run(api.confirm(sessionId, messageId, item.key, false))}
          >
            Cancel
          </Button>
        </div>
      )}
      {!waiting && (
        <div data-file-sent={f.sent ? 'yes' : 'no'}>
          {f.sent ? (
            <span>
              Sent · SHA-256 <span className="selectable font-mono">{f.sha256.slice(0, 12)}…</span>
            </span>
          ) : (
            <span className="text-muted-foreground">
              Not sent: nothing from it went to the chat model.
            </span>
          )}
        </div>
      )}
    </div>
  )
}
