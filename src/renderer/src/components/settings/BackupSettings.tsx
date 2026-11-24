// Settings → Data → Backup and import (Phase 8). A backup is one .zip of the
// app's records (never keys or phone pairings), with the library's images
// only if you tick them. Import keeps your current data as a dated copy
// beside the data folder (nothing is deleted) and restarts the app.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Archive, FolderInput, Loader2 } from 'lucide-react'
import type { BackupChoice, BackupSizeInfo } from '@shared/api'
import { formatBytes, plural } from '@shared/format'
import { api, errorMessage } from '@/lib/api'
import { ConfirmDialog } from '../ConfirmDialog'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Row } from './page'

export function BackupFields() {
  const [size, setSize] = useState<BackupSizeInfo | null>(null)
  const [library, setLibrary] = useState(false)
  const [busy, setBusy] = useState<'backup' | 'import' | null>(null)
  const [choice, setChoice] = useState<BackupChoice | null>(null)
  useEffect(() => {
    let live = true
    api.backupSize().then(
      (s) => live && setSize(s),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [])

  const backUp = async (): Promise<void> => {
    setBusy('backup')
    try {
      const done = await api.createBackup(library)
      if (done)
        toast.success('Backed up', {
          description: `${done.name}: ${plural(done.files, 'file')}, ${formatBytes(done.bytes)}. Your keys aren’t in it.`
        })
    } catch (e) {
      toast.error('Couldn’t back up', { description: errorMessage(e) })
    } finally {
      setBusy(null)
    }
  }

  const choose = async (): Promise<void> => {
    try {
      const c = await api.chooseBackup()
      if (c) setChoice(c)
    } catch (e) {
      toast.error('That backup can’t be imported', { description: errorMessage(e) })
    }
  }

  const importNow = async (): Promise<void> => {
    if (!choice) return
    setBusy('import')
    try {
      await api.importBackup(choice.token)
      toast('Importing: the app restarts to finish', { duration: 10_000 })
    } catch (e) {
      setBusy(null)
      toast.error('Couldn’t import', { description: errorMessage(e) })
    }
  }

  const m = choice?.manifest
  return (
    <div className="space-y-3" data-backup>
      <Row
        label="Back up"
        hint={
          size
            ? `One .zip of your chats, projects, image records, settings and the Trash list (${plural(size.files, 'file')}, ${formatBytes(size.bytes)}). Your API keys and phone pairings are never in it.`
            : 'One .zip of your chats, projects, image records, settings and the Trash list. Your API keys and phone pairings are never in it.'
        }
      >
        <Button size="sm" variant="outline" onClick={() => void backUp()} disabled={!!busy}>
          {busy === 'backup' ? <Loader2 className="animate-spin" /> : <Archive />} Back up…
        </Button>
      </Row>
      <label className="flex items-start gap-2 text-[13px]">
        <Checkbox
          checked={library}
          onCheckedChange={(v) => setLibrary(v === true)}
          disabled={!size || size.libraryTooBig}
          aria-label="Include the library’s images"
          className="mt-0.5"
        />
        <span>
          Include the library’s images
          {size && (
            <span className="text-muted-foreground">
              {' '}
              ({plural(size.libraryFiles, 'file')}, {formatBytes(size.libraryBytes)})
              {size.libraryTooBig &&
                ': more than one backup can hold (about 3.9 GB). Copy the library folder yourself.'}
            </span>
          )}
        </span>
      </label>
      <Row
        label="Import a backup"
        hint="Your current data is kept as a dated copy beside the app’s data folder (nothing is deleted), and the app restarts. Your key and phone pairings stay as they are."
      >
        <Button size="sm" variant="outline" onClick={() => void choose()} disabled={!!busy}>
          <FolderInput /> Import a backup…
        </Button>
      </Row>
      <ConfirmDialog
        open={!!choice}
        onOpenChange={(o) => !o && busy !== 'import' && setChoice(null)}
        title="Replace the app’s data with this backup?"
        description={
          m
            ? `${choice!.name}, made ${new Date(m.createdAt).toLocaleString()} by version ${m.appVersion}: ${plural(m.files, 'file')} (${formatBytes(m.bytes)})${m.libraryFiles ? ` and ${plural(m.libraryFiles, 'library image')} (${formatBytes(m.libraryBytes)})` : ''}.`
            : undefined
        }
        confirmLabel={busy === 'import' ? 'Importing…' : 'Import and restart'}
        onConfirm={importNow}
      >
        <ul
          className="list-disc space-y-1 pl-5 text-[13px] text-muted-foreground"
          data-import-facts
        >
          <li>
            Your current chats, projects, records and settings are kept as a dated copy beside the
            data folder. Nothing is deleted.
          </li>
          <li>Your API key, phone pairings and ffmpeg stay as they are.</li>
          <li>
            Phone access starts off afterwards, whatever the backup’s settings say. Turn it on again
            in Settings → Phone &amp; remote.
          </li>
          {m?.libraryFiles ? (
            <li>
              Its images go into your library folder. A file already there is never replaced: a
              different one with the same name gets “(restored)”.
            </li>
          ) : (
            <li>
              No images are in it: the records point at the files where they were (Check for missing
              files finds any that aren’t there).
            </li>
          )}
          <li>The app restarts to finish.</li>
        </ul>
      </ConfirmDialog>
    </div>
  )
}
