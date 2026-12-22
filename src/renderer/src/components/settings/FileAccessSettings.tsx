// Settings → File access (Phase 12a): the folders you approved (Add folder…
// with the Windows folder picker; Remove asks first and has no Undo: adding
// a folder again uses the picker) and the access log. Never reset by
// Settings (not settings at all), never on the phone. Phase 12b: each folder's
// "The AI may read" switch (off until you turn it on).

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { AccessLogEntry, FolderInfo } from '@shared/files'
import { api, errorMessage } from '@/lib/api'
import {
  approveFolderFlow,
  logWords,
  refreshFolders,
  stateWords,
  useFoldersOnShow
} from '@/lib/files'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ConfirmDialog } from '../ConfirmDialog'
import { Row } from './page'

function StateDot({ f }: { f: FolderInfo }) {
  return (
    <span
      className={cn(
        'mt-1.5 size-2 shrink-0 rounded-full',
        f.state === 'ok'
          ? 'bg-success'
          : f.state === 'offline'
            ? 'bg-subtle-foreground'
            : 'bg-warning'
      )}
      title={stateWords(f)}
      aria-label={stateWords(f)}
      role="img"
    />
  )
}

export function ApprovedFolders() {
  const folders = useFoldersOnShow()
  const [busy, setBusy] = useState(false)
  /** The folder whose Remove you pressed: asked first. */
  const [asking, setAsking] = useState<FolderInfo | null>(null)
  const add = async (): Promise<void> => {
    setBusy(true)
    await approveFolderFlow()
    setBusy(false)
  }
  /** The folder whose AI switch is being saved. */
  const [switching, setSwitching] = useState<string | null>(null)
  const setAi = async (f: FolderInfo, on: boolean): Promise<void> => {
    setSwitching(f.id)
    try {
      const r = await api.setFolderAi(f.id, on)
      if (!r.ok) toast.error('Couldn’t change it', { description: r.error })
      else if (!r.saved)
        toast.error('Couldn’t save: it may come back on after a restart', {
          description: `The AI can’t read ${f.name} now, and the app keeps trying to save that.`,
          duration: 15_000
        })
    } catch (e) {
      toast.error('Couldn’t change it', { description: errorMessage(e) })
    } finally {
      setSwitching(null)
      await refreshFolders()
    }
  }
  const remove = async (f: FolderInfo): Promise<void> => {
    try {
      const r = await api.removeFolder(f.id)
      if (!r.ok) {
        toast.error('Couldn’t remove it', { description: r.error })
        return
      }
      if (!r.saved)
        toast.error('Couldn’t save: it may come back after a restart', {
          description: `${f.name} is removed for now, and the app keeps trying to save that.`,
          duration: 15_000
        })
      else
        toast.success(`${f.name} was removed from File access`, {
          description: 'Its files stay where they are. To use it again, add it with Add folder….'
        })
    } catch (e) {
      toast.error('Couldn’t remove it', { description: errorMessage(e) })
    } finally {
      await refreshFolders()
    }
  }
  return (
    <Row
      stack
      label="Approved folders"
      hint="Read-only: the app never writes, renames, moves or deletes anything in them, and never opens a file in another program. Links, junctions and shortcuts inside are listed but never followed; key and credential files are never shown or read. The AI may read: chat models can ask to list, search and read that folder (its name is in the chat’s instructions); each time you see exactly what would be sent, on the PC, and choose Send or Cancel."
    >
      <div className="max-w-[620px] space-y-2">
        {folders === null ? (
          <div className="text-xs text-muted-foreground">Loading…</div>
        ) : folders.length === 0 ? (
          <div
            className="rounded-md border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground"
            data-no-folders
          >
            No folders yet. Approve one to browse it on the Files page and attach its files to a
            chat.
          </div>
        ) : (
          <ul
            aria-label="Approved folders"
            className="divide-y divide-border rounded-md border border-border"
          >
            {folders.map((f) => (
              <li key={f.id} className="flex items-start gap-2.5 px-3 py-2" data-folder-id={f.id}>
                <StateDot f={f} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate text-[13px] font-medium">{f.name}</span>
                    {f.state !== 'ok' && (
                      <span className="text-2xs text-muted-foreground">{stateWords(f)}</span>
                    )}
                  </div>
                  <div className="selectable truncate font-mono text-2xs text-muted-foreground">
                    {f.path}
                  </div>
                  {f.problem && (
                    <div className="mt-0.5 text-2xs leading-relaxed text-warning">{f.problem}</div>
                  )}
                  <label className="mt-1.5 flex items-center gap-2 text-xs">
                    <Switch
                      checked={f.ai}
                      disabled={switching === f.id || !!f.aiNote}
                      onCheckedChange={(on) => void setAi(f, on)}
                      aria-label={`The AI may read ${f.name}`}
                      data-ai-switch
                    />
                    The AI may read
                  </label>
                  {f.aiNote && (
                    <div
                      className="mt-0.5 text-2xs leading-relaxed text-muted-foreground"
                      data-ai-note
                    >
                      {f.aiNote}
                    </div>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${f.name}`}
                  onClick={() => setAsking(f)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void add()}
          data-approve-folder
        >
          Add folder…
        </Button>
      </div>
      <ConfirmDialog
        open={!!asking}
        onOpenChange={(open) => !open && setAsking(null)}
        title={`Remove access to ${asking?.name ?? 'this folder'}?`}
        description="Your files aren’t touched. To use it again, add it with Add folder…."
        confirmLabel="Remove"
        onConfirm={async () => {
          if (asking) await remove(asking)
        }}
      />
    </Row>
  )
}

export function AccessLogView() {
  const folders = useFoldersOnShow()
  const [folderId, setFolderId] = useState('')
  const [refusedOnly, setRefusedOnly] = useState(false)
  const [aiOnly, setAiOnly] = useState(false)
  const [lines, setLines] = useState<AccessLogEntry[] | null>(null)
  const [turn, setTurn] = useState(0)
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    let live = true
    api
      .fileAccessLog({ ...(folderId ? { folderId } : {}), refusedOnly, aiOnly, limit: 200 })
      .then((l) => live && setLines(l))
      .catch(() => live && setLines([]))
    return () => {
      live = false
    }
  }, [folderId, refusedOnly, aiOnly, turn])
  // New lines show as they're written (1.12.1), read together when several
  // come at once (the AI reading files, say).
  useEffect(() => {
    let wait: number | undefined
    const off = api.onFileAccessLogChanged(() => {
      wait ??= window.setTimeout(() => {
        wait = undefined
        setTurn((t) => t + 1)
      }, 200)
    })
    return () => {
      off()
      window.clearTimeout(wait)
    }
  }, [])
  return (
    <Row
      stack
      label="Access log"
      hint="Newest first. Never a file’s content. The AI’s lines (marked AI) say what it listed, searched or read, and whether you chose Send. Kept 90 days (at most 10,000 lines), never backed up or sent to the phone."
    >
      <div className="max-w-[620px] space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <Select
            value={folderId || 'all'}
            onValueChange={(v) => setFolderId(v === 'all' ? '' : v)}
          >
            <SelectTrigger aria-label="Folder" className="h-8 w-48 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All folders</SelectItem>
              {(folders ?? []).map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  {f.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label className="flex items-center gap-2 text-xs">
            <Switch
              checked={refusedOnly}
              onCheckedChange={setRefusedOnly}
              aria-label="Refused only"
            />
            Refused only
          </label>
          <label className="flex items-center gap-2 text-xs">
            <Switch checked={aiOnly} onCheckedChange={setAiOnly} aria-label="The AI only" />
            The AI only
          </label>
          <Button size="sm" variant="ghost" onClick={() => setTurn((t) => t + 1)}>
            Refresh
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!lines?.length}
            onClick={() => setAsking(true)}
          >
            Clear log…
          </Button>
        </div>
        {lines === null ? (
          <div className="text-xs text-muted-foreground">Loading…</div>
        ) : lines.length === 0 ? (
          <div className="text-xs text-muted-foreground" data-log-empty>
            Nothing yet.
          </div>
        ) : (
          <ol
            aria-label="File-access log"
            className="max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border text-xs"
          >
            {lines.map((e, i) => (
              <li key={`${e.t}-${i}`} className="flex gap-3 px-3 py-1.5" data-log-action={e.action}>
                <time className="shrink-0 text-muted-foreground tabular-nums">
                  {new Date(e.t).toLocaleString()}
                </time>
                <span
                  className={cn('min-w-0 break-words', e.action === 'refused' && 'text-warning')}
                >
                  {e.by === 'ai' && (
                    <span
                      className="mr-1.5 rounded bg-muted px-1 py-px text-2xs font-medium text-foreground"
                      data-log-ai
                    >
                      AI
                    </span>
                  )}
                  {logWords(e)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Clear the file-access log?"
        description="Every line goes, for every folder. Your folders and files aren’t touched."
        confirmLabel="Clear log"
        destructive
        onConfirm={async () => {
          try {
            await api.clearFileAccessLog()
            setTurn((t) => t + 1)
          } catch (e) {
            toast.error('Couldn’t clear the log', { description: errorMessage(e) })
          }
        }}
      />
    </Row>
  )
}
