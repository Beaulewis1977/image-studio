// The gallery's file dialogs (Phase 4): Locate… for a missing image, Import
// from library folder, and Rename (from a chat's image card). Both say what will happen before anything does:
// Locate… shows what the chosen file is next to what was recorded (and that a
// file outside the library is copied in, yours only read); Import lists the
// files it found and adds only the ones you leave ticked, where they are.

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { FolderInput, Loader2, Pencil, TriangleAlert } from 'lucide-react'
import type { ImportScan, LocateCheck, LocateResult, RenameEffect } from '@shared/gallery'
import { formatBytes, plural } from '@shared/format'
import { api, errorMessage } from '@/lib/api'
import { renameImage, useGallery } from '@/lib/gallery'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

/** Locate… : pick a file (the native dialog), see what it is, then use it. */
export function LocateDialog({
  id,
  name,
  recorded,
  onClose
}: {
  id: string
  name: string
  recorded: { format: string; width?: number; height?: number }
  onClose: () => void
}) {
  const [check, setCheck] = useState<LocateCheck | null>(null)
  const [others, setOthers] = useState<LocateResult['others'] | null>(null)
  const [busy, setBusy] = useState(false)

  // The file dialog opens first; cancelling it closes everything.
  useEffect(() => {
    let live = true
    api.locatePick(id).then(
      (c) => {
        if (!live) return
        if (c) setCheck(c)
        else onClose()
      },
      (e: unknown) => {
        toast.error('Couldn’t use that file', { description: errorMessage(e) })
        onClose()
      }
    )
    return () => {
      live = false
    }
  }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  const use = async (): Promise<void> => {
    if (!check) return
    setBusy(true)
    try {
      const r = await api.locate(id, check.token)
      toast.success(
        r.copied ? 'Found: a copy is in your library folder' : 'Found: the image is linked again',
        r.copied ? { description: 'Your file was only read; it stays where it is.' } : undefined
      )
      if (r.others.length) setOthers(r.others)
      else onClose()
    } catch (e) {
      toast.error('Couldn’t use that file', { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  const linkOthers = async (): Promise<void> => {
    if (!others) return
    setBusy(true)
    try {
      const n = await api.locateOthers(others.map((o) => ({ id: o.id, token: o.token })))
      toast.success(`Linked ${plural(n, 'more image')}`)
      onClose()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const dims = (x: { width?: number; height?: number }): string =>
    x.width && x.height ? `${x.width}×${x.height}` : 'size unknown'

  if (others)
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-w-md" data-locate-others>
          <DialogHeader
            title={`${plural(others.length, 'other missing image')} ${others.length === 1 ? 'is' : 'are'} in that folder too`}
            description="Link them as well? Each is matched by its file name."
          />
          <ul className="mx-5 my-2 max-h-48 list-disc overflow-y-auto pl-5 text-[13px]">
            {others.map((o) => (
              <li key={o.id}>{o.name}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              Not now
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => void linkOthers()}>
              Link {plural(others.length, 'image')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )

  if (!check) return null
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md" data-locate-check={check.match}>
        <DialogHeader
          title={`Use “${check.name}” for “${name}”?`}
          icon={
            check.match === 'different' ? (
              <TriangleAlert className="size-4 text-amber-500" />
            ) : undefined
          }
          description={
            check.match === 'same'
              ? 'It’s the same file (its bytes match what was saved).'
              : check.match === 'similar'
                ? 'It looks the same (type and size match).'
                : 'This file looks different from the one that was saved.'
          }
        />
        <dl className="mx-5 my-2 grid grid-cols-[110px_1fr] gap-y-1 text-[13px]">
          <dt className="text-muted-foreground">Recorded</dt>
          <dd>
            {recorded.format.toUpperCase()} · {dims(recorded)}
          </dd>
          <dt className="text-muted-foreground">This file</dt>
          <dd>
            {check.found.format.toUpperCase()} · {dims(check.found)} ·{' '}
            {formatBytes(check.found.bytes)}
          </dd>
        </dl>
        <p className="mx-5 mb-3 text-[12.5px] text-muted-foreground">
          {check.inside
            ? 'It’s in your library folder: the image is linked to it where it is. Nothing is moved or changed.'
            : 'It’s outside your library folder: a copy goes into the library (in “Located”). Your file is only read, never moved or changed.'}
        </p>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void use()} data-locate-use>
            {busy && <Loader2 className="animate-spin" />}
            {check.match === 'different'
              ? 'Use it anyway'
              : check.inside
                ? 'Link it'
                : 'Copy it in'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Import from library folder: files the app doesn't know, added where they are. */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const [scan, setScan] = useState<ImportScan | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    api.scanLibrary().then(
      (s) => {
        if (!live) return
        setScan(s)
        setChosen(new Set(s.files.map((f) => f.id)))
      },
      (e: unknown) => {
        toast.error('Couldn’t look in the library folder', { description: errorMessage(e) })
        onClose()
      }
    )
    return () => {
      live = false
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (): Promise<void> => {
    if (!scan) return
    setBusy(true)
    try {
      const n = await api.importFiles(scan.token, [...chosen])
      toast.success(`Added ${plural(n, 'image')} to the gallery`, {
        description: 'They stay where they are in your library folder.'
      })
      onClose()
    } catch (e) {
      toast.error('Couldn’t import', { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg" data-import-dialog>
        <DialogHeader
          icon={<FolderInput className="size-4" />}
          title="Import from library folder"
          description="Images in your library folder that the app doesn’t know yet (for example, ones you copied there). They’re added where they are: nothing is moved, renamed or changed."
        />
        <div className="mx-5 my-2">
          {!scan ? (
            <div className="flex items-center gap-2 py-6 text-[13px] text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Looking…
            </div>
          ) : scan.files.length === 0 ? (
            <p className="py-6 text-[13px] text-muted-foreground">
              Every image in the library folder is already in the gallery.
            </p>
          ) : (
            <>
              <label className="mb-1 flex items-center gap-2 text-[12.5px] text-muted-foreground">
                <Checkbox
                  checked={
                    chosen.size === scan.files.length ? true : chosen.size ? 'indeterminate' : false
                  }
                  onCheckedChange={(v) =>
                    setChosen(v ? new Set(scan.files.map((f) => f.id)) : new Set())
                  }
                  aria-label="Choose all"
                />
                {plural(scan.files.length, 'image')} found
                {scan.more ? ` (and ${scan.more} more: import these, then look again)` : ''}
              </label>
              <ul
                className="max-h-72 overflow-y-auto rounded-md border border-border"
                data-import-files
              >
                {scan.files.map((f) => (
                  <li key={f.id} className="flex items-center gap-2 px-2 py-1 text-[12.5px]">
                    <Checkbox
                      checked={chosen.has(f.id)}
                      onCheckedChange={(v) =>
                        setChosen((c) => {
                          const n = new Set(c)
                          if (v) n.add(f.id)
                          else n.delete(f.id)
                          return n
                        })
                      }
                      aria-label={f.name}
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">
                      {f.name}
                    </span>
                    {f.sidecar && (
                      <span
                        className="text-2xs text-muted-foreground"
                        title="Its prompt and model are read from the app’s .json next to it"
                      >
                        + details
                      </span>
                    )}
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {formatBytes(f.bytes)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || !scan || chosen.size === 0}
            onClick={() => void run()}
            data-import-run
          >
            Add {plural(chosen.size, 'image')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * What a rename will do, said before you rename (from the main process's own
 * checks). `unknown`: the check itself failed (e.g. the drive isn't there).
 */
type Shown = RenameEffect | 'unknown'
const EFFECT_TEXT: Record<Exclude<Shown, 'unknown'>, string> = {
  file: 'Its file in your library folder gets the new name too. Another file is never replaced: a taken name gets a number.',
  pending:
    'Only the name in the app changes for now. When the image moves into your library folder, its file is named by your file name pattern (with this name only if the pattern uses {title}).',
  outside:
    'Only the name in the app changes: this file isn’t in your library folder, so its own name stays.',
  trash:
    'Only the name in the app changes: an image in the Trash uses the same file, so the file keeps its name.',
  missing:
    'Its file isn’t where it was saved, so it can’t be renamed. Find it with Locate… in the gallery first.'
}

/**
 * Rename an image from a chat's image card: the gallery's rename (the file in
 * the library folder gets the new name too, never over another file). What it
 * will do is said first (some images change only their name in the app). While
 * it works the dialog can't be closed (a rename can't be taken back halfway);
 * if it can't (e.g. the file is open in another app), the message says why and
 * the dialog stays open with your name in it, to try again.
 */
export function RenameImageDialog({
  id,
  name,
  onClose
}: {
  id: string
  name: string
  /** `renamed`: the name changed (the card re-reads the image). */
  onClose: (renamed: boolean) => void
}) {
  const [draft, setDraft] = useState(name)
  const [effect, setEffect] = useState<Shown | null>(null)
  const [checkError, setCheckError] = useState('')
  const [mine, setMine] = useState(false)
  /** Taken before the first await: Enter pressed again can't start a second rename. */
  const inFlight = useRef(false)
  /** This image's rename running now (this dialog's, or one started in the gallery). */
  const saving = useGallery((s) => s.savingNames[id])
  const busy = mine || saving !== undefined
  useEffect(() => {
    let live = true
    api.renameEffect(id).then(
      (e) => live && setEffect(e),
      (e: unknown) => {
        if (!live) return
        setCheckError(errorMessage(e))
        setEffect('unknown')
      }
    )
    return () => {
      live = false
    }
  }, [id])

  const save = async (): Promise<void> => {
    if (inFlight.current || id in useGallery.getState().savingNames) return
    if (!effect || effect === 'missing') return
    const to = draft.trim()
    if (!to || to === name) return onClose(false)
    inFlight.current = true
    setMine(true)
    const ok = await renameImage(id, to)
    inFlight.current = false
    setMine(false)
    if (ok) onClose(true)
  }
  const close = (): void => {
    if (!inFlight.current) onClose(false)
  }
  const block = (e: Event): void => {
    if (inFlight.current) e.preventDefault()
  }
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent
        className="max-w-md"
        hideClose={mine}
        onEscapeKeyDown={block}
        onInteractOutside={block}
        data-rename-image-dialog
        data-effect={effect ?? undefined}
        aria-busy={busy || undefined}
      >
        <DialogHeader
          icon={<Pencil className="size-4" />}
          title="Rename image"
          description={
            !effect
              ? 'Checking its file…'
              : effect === 'unknown'
                ? `Couldn’t check what renaming will do (${checkError}). If you rename it, the app checks again and says whether its file got the new name.`
                : EFFECT_TEXT[effect]
          }
        />
        <form
          className="mx-5 my-3"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <Input
            autoFocus
            value={saving ?? draft}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            readOnly={busy}
            aria-label="Image name"
            maxLength={200}
            data-rename-input
          />
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={close} disabled={mine}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || !draft.trim() || !effect || effect === 'missing'}
            onClick={() => void save()}
            data-rename-save
          >
            {busy && <Loader2 className="animate-spin" />}
            {busy ? 'Renaming…' : 'Rename'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
