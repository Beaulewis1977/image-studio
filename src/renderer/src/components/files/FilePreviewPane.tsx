// The Files page's preview pane (Phase 12a): what the selected file is, read
// once it has stayed selected for a moment (moving through a folder doesn't
// read every file), and the only place its actions are, so you always see a
// file before you use it:
// - an image: Attach as the image to edit / as a reference;
// - a text file or PDF: Attach as a file (to discuss);
// - anything: Show in folder (selects it in Explorer; nothing is opened).
// An attach sends the preview's SHA-256: a file changed since isn't attached
// (and the preview reads it again). Over 40 MP the preview is a 512 px
// picture made from the same read as that SHA-256. An image's Attach waits
// until its preview has shown. An online-only file is read only when you ask.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Cloud, FolderOpen, ImagePlus, Images, Paperclip } from 'lucide-react'
import { PREVIEW_DELAY_MS, REFUSED, type FilePreview, type FileResult } from '@shared/files'
import { MAX_FILES_PER_MESSAGE, tooManyFiles } from '@shared/documents'
import { formatBytes } from '@shared/format'
import { api, errorMessage } from '@/lib/api'
import { documentsFor, sendResultToComposer } from '@/lib/attachments'
import { kindWords, NEW_CHAT, showInFolder, type FileItem } from '@/lib/files'
import { openSession, useApp } from '@/lib/store'
import { Button } from '../ui/button'

type Loaded = { key: string; r?: FileResult<{ preview: FilePreview }>; url?: string }

export function FilePreviewPane({
  folderId,
  item,
  target,
  onOpenFolder
}: {
  folderId: string
  item: FileItem | null
  /** The chat attaches go to (a chat's id, or NEW_CHAT: Home's composer). */
  target: string
  onOpenFolder: (item: FileItem) => void
}) {
  /** The file you asked to read although it's online-only (its key). */
  const [forced, setForced] = useState<string | null>(null)
  const [turn, setTurn] = useState(0)
  const [state, setState] = useState<Loaded | null>(null)
  /** The preview whose image has shown (its key): an image's Attach waits for it. */
  const [shown, setShown] = useState<string | null>(null)
  /** The preview whose image couldn't be shown (its key). */
  const [broken, setBroken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const file = item?.kind === 'file' ? item : null
  const key = file ? [folderId, ...file.path, file.modified, file.size, turn].join('\u0000') : ''
  const force = forced === key

  useEffect(() => {
    if (!file) return
    let live = true
    let own: string | undefined
    // Read once it has stayed selected for a moment.
    const t = window.setTimeout(() => {
      void api.previewFile(folderId, file.path, force).then(
        (r) => {
          let url: string | undefined
          if (r.ok && r.preview.kind === 'image')
            url = own = URL.createObjectURL(
              new Blob([r.preview.bytes as BlobPart], { type: r.preview.mime })
            )
          // Over 40 MP: the picture made from the same read as its SHA-256.
          else if (r.ok && r.preview.kind === 'large' && r.preview.thumb)
            url = own = URL.createObjectURL(
              new Blob([r.preview.thumb as BlobPart], { type: 'image/webp' })
            )
          if (live) {
            // A new read: its picture must show again before Attach.
            setShown(null)
            setBroken(null)
            setState({ key, r, ...(url ? { url } : {}) })
          } else if (own) URL.revokeObjectURL(own)
        },
        (e: unknown) =>
          live && setState({ key, r: { ok: false, code: 'failed', error: errorMessage(e) } })
      )
    }, PREVIEW_DELAY_MS)
    return () => {
      live = false
      window.clearTimeout(t)
      if (own) URL.revokeObjectURL(own)
    }
    // `file` is the same entry while `key` is the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, force])

  const sessions = useApp((s) => s.sessions)
  if (!item)
    return (
      <div className="p-5 text-[13px] text-muted-foreground" data-preview-empty>
        Select a file to see it here.
      </div>
    )

  const head = (
    <div className="space-y-0.5 px-4 pt-4">
      <div className="text-[14px] font-medium break-words">{item.name}</div>
      <div className="text-xs text-muted-foreground">
        {kindWords(item)}
        {item.kind === 'file' ? ` · ${formatBytes(item.size)}` : ''}
        {item.modified ? ` · ${new Date(item.modified).toLocaleString()}` : ''}
      </div>
    </div>
  )
  const show = (
    <Button size="sm" variant="ghost" onClick={() => void showInFolder(folderId, item.path)}>
      <FolderOpen /> Show in folder
    </Button>
  )

  if (item.kind !== 'file')
    return (
      <div className="flex flex-col gap-3" data-preview={item.kind}>
        {head}
        <div className="px-4 text-[13px] text-muted-foreground">
          {item.kind === 'folder'
            ? 'A folder.'
            : item.kind === 'link'
              ? REFUSED.link
              : REFUSED.shortcut}
        </div>
        <div className="flex flex-wrap gap-2 px-4">
          {item.kind === 'folder' && (
            <Button size="sm" variant="outline" onClick={() => onOpenFolder(item)}>
              Open
            </Button>
          )}
          {show}
        </div>
      </div>
    )

  const loaded = state?.key === key ? state : null
  const r = loaded?.r
  const p = r?.ok ? r.preview : null
  const sha = p && 'sha256' in p ? p.sha256 : null
  /** An image is attached only once you've seen it (its preview has shown). */
  const unseen = (p?.kind === 'image' || p?.kind === 'large') && shown !== key

  const title =
    target === NEW_CHAT ? 'a new chat' : (sessions.find((s) => s.id === target)?.title ?? 'a chat')
  const attach = async (role: 'edit' | 'reference'): Promise<void> => {
    if (!sha || !file || unseen) return
    const inbox = target === NEW_CHAT ? '' : target
    // A text file or PDF: room for it in that message (at most 10), before it's copied in.
    if (p?.kind === 'text' || p?.kind === 'pdf') {
      const many = tooManyFiles(1, MAX_FILES_PER_MESSAGE - documentsFor(inbox))
      if (many) {
        toast.error(`${file.name} wasn’t attached`, { description: many })
        return
      }
    }
    setBusy(true)
    try {
      const res = await api.attachFromFolder(folderId, file.path, sha, inbox)
      if (!res.ok) {
        toast.error(`${file.name} wasn’t attached`, { description: res.error })
        if (res.error === REFUSED.mismatch) setTurn((t) => t + 1)
        return
      }
      sendResultToComposer(inbox, res, role)
      toast.success(`Added to ${title}`, {
        description: file.name,
        action: {
          label: 'Open',
          onClick: () => (inbox ? openSession(inbox) : useApp.getState().set({ view: 'home' }))
        }
      })
    } catch (e) {
      toast.error(`${file.name} wasn’t attached`, { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="flex min-h-0 flex-col gap-3"
      data-preview={p?.kind ?? (r ? 'refused' : 'loading')}
    >
      {head}
      <div className="min-h-0 px-4">
        {!loaded || !r ? (
          <div className="text-xs text-muted-foreground">Loading…</div>
        ) : !r.ok ? (
          <div className="text-[13px] text-warning" data-preview-refused>
            {r.error}
          </div>
        ) : p?.kind === 'image' ? (
          <img
            src={loaded.url}
            alt={item.name}
            className="max-h-[52vh] w-full rounded-md object-contain"
            onLoad={() => setShown(key)}
            data-preview-image
          />
        ) : p?.kind === 'large' ? (
          <div className="space-y-2">
            {loaded.url && broken !== key && (
              <img
                src={loaded.url}
                alt={item.name}
                className="max-h-[52vh] w-full rounded-md object-contain"
                onLoad={() => setShown(key)}
                onError={() => setBroken(key)}
                data-preview-image
              />
            )}
            <div className="text-xs text-muted-foreground" data-preview-large>
              {loaded.url && broken !== key
                ? `Large image (${p.width}×${p.height}, over 40 MP): shown as a smaller preview. The file itself is what’s attached, with the app’s rules for large images.`
                : `Large image (${p.width}×${p.height}, over 40 MP): no smaller preview could be made, so it can’t be attached from here.`}
            </div>
          </div>
        ) : p?.kind === 'text' ? (
          <div className="space-y-1">
            <pre
              className="selectable max-h-[52vh] overflow-auto rounded-md border border-border bg-surface p-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap"
              data-preview-text
            >
              {p.text}
            </pre>
            {p.cut && (
              <div className="text-2xs text-muted-foreground">
                Showing the first 256 KB of {p.chars.toLocaleString()} characters.
              </div>
            )}
          </div>
        ) : p?.kind === 'pdf' ? (
          <div className="text-[13px] text-muted-foreground" data-preview-pdf>
            A PDF ({formatBytes(p.size)}). Its pages aren’t shown here; it goes to the chat model as
            the PDF.
          </div>
        ) : p?.kind === 'online' ? (
          <div className="space-y-2" data-preview-online>
            <div className="flex items-start gap-2 text-[13px] text-muted-foreground">
              <Cloud className="mt-0.5 size-4 shrink-0" aria-hidden />
              Online-only: reading it makes your cloud app (OneDrive) download it first.
            </div>
            <Button size="sm" variant="outline" onClick={() => setForced(key)}>
              Load preview
            </Button>
          </div>
        ) : (
          <div className="text-[13px] text-muted-foreground" data-preview-none>
            {p?.kind === 'none' ? p.why : ''}
          </div>
        )}
      </div>
      {/* A narrow pane (a small window): a button's label wraps instead of being cut off. */}
      <div className="flex flex-wrap gap-2 px-4 pb-4 [&>button]:h-auto [&>button]:min-h-8 [&>button]:max-w-full [&>button]:py-1.5 [&>button]:text-left [&>button]:whitespace-normal">
        {sha && (p?.kind === 'image' || p?.kind === 'large') && (
          <>
            <Button size="sm" disabled={busy || unseen} onClick={() => void attach('edit')}>
              <ImagePlus /> Attach as the image to edit
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || unseen}
              onClick={() => void attach('reference')}
            >
              <Images /> Attach as a reference
            </Button>
          </>
        )}
        {sha && (p?.kind === 'text' || p?.kind === 'pdf') && (
          <Button size="sm" disabled={busy} onClick={() => void attach('edit')}>
            <Paperclip /> Attach as a file
          </Button>
        )}
        {show}
      </div>
    </div>
  )
}
