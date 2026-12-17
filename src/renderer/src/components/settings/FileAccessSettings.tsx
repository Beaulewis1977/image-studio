// Settings → File access (Phase 12a): the folders you approved (Add folder…
// with the Windows folder picker, Remove with Undo) and the access log. Never
// reset by Settings (not settings at all), never on the phone.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { AccessLogEntry, FolderInfo } from '@shared/files'
import { api, errorMessage } from '@/lib/api'
import { logWords, refreshFolders, stateWords, useFoldersOnShow } from '@/lib/files'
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
  const add = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await api.approveFolder()
      if (!r) return
      if (!r.ok) {
        toast.error('That folder wasn’t approved', { description: r.error })
        return
      }
      toast.success(`${r.folder.name} is approved (read-only)`)
    } catch (e) {
      toast.error('Couldn’t approve a folder', { description: errorMessage(e) })
    } finally {
      setBusy(false)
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
      toast.success(`${f.name} was removed from File access`, {
        description: 'Its files stay where they are.',
        action: {
          label: 'Undo',
          onClick: () =>
            void api.undoRemoveFolder(f.id).then(
              async (u) => {
                await refreshFolders()
                if (u.ok) toast('Put back')
                else toast.error('Couldn’t undo', { description: u.error })
              },
              (e: unknown) => toast.error('Couldn’t undo', { description: errorMessage(e) })
            )
        }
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
      hint="Read-only: the app never writes, renames, moves or deletes anything in them, and never opens a file in another program. Links, junctions and shortcuts inside are listed but never followed; key and credential files are never shown or read."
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
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${f.name}`}
                  onClick={() => void remove(f)}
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
    </Row>
  )
}

export function AccessLogView() {
  const folders = useFoldersOnShow()
  const [folderId, setFolderId] = useState('')
  const [refusedOnly, setRefusedOnly] = useState(false)
  const [lines, setLines] = useState<AccessLogEntry[] | null>(null)
  const [turn, setTurn] = useState(0)
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    let live = true
    api
      .fileAccessLog({ ...(folderId ? { folderId } : {}), refusedOnly, limit: 200 })
      .then((l) => live && setLines(l))
      .catch(() => live && setLines([]))
    return () => {
      live = false
    }
  }, [folderId, refusedOnly, turn])
  return (
    <Row
      stack
      label="Access log"
      hint="Newest first. Never a file’s content. Kept 90 days (at most 10,000 lines), never backed up or sent to the phone."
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
