// Files attached to discuss (Phase 11): text files and PDFs, as chips above
// the message box (in the composer) or under your message (in the chat). The
// app never shows their contents; they go to the chat model with every later
// message in the chat.

import { FileText, X } from 'lucide-react'
import { describeFile, type MessageFile } from '@shared/documents'
import { cn } from '@/lib/utils'

export function FileChips({
  files,
  onRemove,
  className
}: {
  files: readonly MessageFile[]
  onRemove?: (assetId: string) => void
  className?: string
}) {
  if (!files.length) return null
  return (
    <ul className={cn('flex flex-wrap gap-1.5', className)} aria-label="Attached files">
      {files.map((f) => (
        <li
          key={f.assetId}
          className="flex max-w-[260px] items-center gap-1.5 rounded-lg border border-border bg-secondary/60 px-2 py-1 text-[12px]"
          data-file-chip={f.assetId}
          title={`${f.name} · ${describeFile(f)}`}
        >
          <FileText className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{f.name}</span>
          <span className="shrink-0 text-2xs text-muted-foreground">{describeFile(f)}</span>
          {onRemove && (
            <button
              type="button"
              aria-label={`Remove ${f.name}`}
              className="rounded p-0.5 text-muted-foreground hover:bg-secondary"
              onClick={() => onRemove(f.assetId)}
            >
              <X className="size-3" />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

/** The composer's files, and why they can't go (when no image tray shows it). */
export function FileTray({
  files,
  problem,
  onRemove
}: {
  files: readonly MessageFile[]
  problem?: string
  onRemove: (assetId: string) => void
}) {
  if (!files.length) return null
  return (
    <div className="border-b border-border px-3 pt-2.5 pb-2" data-file-tray>
      <FileChips files={files} onRemove={onRemove} />
      {problem && (
        <p className="mt-1.5 text-2xs text-warning" data-file-problem>
          {problem}
        </p>
      )}
    </div>
  )
}
