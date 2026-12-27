// Save for print (Phase 14c): one image (card ⋯, Detail panel) or many (the
// gallery's selection). Shows what each image gets (trimmed, resized, or cut
// to another shape, which needs your OK), then asks for the folder (it starts
// in the last one for this project); names already there ask "Keep both" or
// Cancel. Afterwards: Open (Windows' default app) and Show in folder.

import { useEffect, useState } from 'react'
import { FolderOpen, ExternalLink, Printer } from 'lucide-react'
import type { PrintItem, PrintSaveResult } from '@shared/api'
import type { PrintSize } from '@shared/print'
import { api, errorMessage } from '../../lib/api'
import { useApp } from '../../lib/store'
import { imageUrl } from '../../lib/image-url'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '../ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

function describe(it: PrintItem): string {
  const from = `${it.from.width} × ${it.from.height}`
  const to = `${it.to.width} × ${it.to.height} px at ${it.ppi} PPI`
  if (it.how === 'exact') return `${from}: already ${to}; only the PPI is written`
  if (it.how === 'draw')
    return `drawn at ${to} from its shapes, sharp at any size${it.cut && (it.cut.x > 2 || it.cut.y > 2) ? `, trimmed ${it.cut.x} × ${it.cut.y} px` : ''}`
  if (it.how === 'trim')
    return `${from} → ${to}: trims ${it.cut?.x ?? 0} across, ${it.cut?.y ?? 0} down`
  const scale =
    (it.factor ?? 1) > 1 ? `enlarged ×${it.factor} (no new detail)` : `reduced ×${it.factor}`
  return `${from} → ${to}: ${scale}, then trims ${it.cut?.x ?? 0} across, ${it.cut?.y ?? 0} down`
}

/** The kept part of a crop, over the image (a preview; nothing is changed). */
function CropPreview({ it }: { it: PrintItem }) {
  const sw = it.to.width + (it.cut?.x ?? 0)
  const sh = it.to.height + (it.cut?.y ?? 0)
  const left = (100 * Math.floor((it.cut?.x ?? 0) / 2)) / sw
  const top = (100 * Math.floor((it.cut?.y ?? 0) / 2)) / sh
  return (
    <div className="relative inline-block" data-crop-preview>
      <img src={imageUrl(it.id, 'thumb-256')} alt="" className="max-h-32 rounded opacity-50" />
      <div
        className="absolute border-2 border-primary"
        style={{
          left: `${left}%`,
          top: `${top}%`,
          width: `${(100 * it.to.width) / sw}%`,
          height: `${(100 * it.to.height) / sh}%`
        }}
      />
    </div>
  )
}

export function PrintSaveDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const sizes = useApp((s) => s.settings.print.sizes)
  const [print, setPrint] = useState<PrintSize | undefined>()
  const [items, setItems] = useState<PrintItem[] | null>(null)
  const [cropOk, setCropOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ask, setAsk] = useState<{ token: string; folder: string; taken: string[] } | null>(null)
  const [done, setDone] = useState<PrintSaveResult | null>(null)

  useEffect(() => {
    let live = true
    api
      .printPlan(ids, print)
      .then((r) => {
        if (!live) return
        setItems(r)
        // A new plan (another print size): its crop needs your OK again.
        setCropOk(false)
      })
      .catch((e: unknown) => live && setError(errorMessage(e)))
    return () => {
      live = false
    }
  }, [ids, print])

  const crops = items?.filter((it) => !it.problem && it.crop) ?? []
  const ready = items?.filter((it) => !it.problem && (!it.crop || cropOk)) ?? []
  // Nothing is saved while a plan loads, or while a crop waits for your OK.
  const waiting = !items || (crops.length > 0 && !cropOk)

  const save = async (folder: { token: string }, keepBoth: boolean): Promise<void> => {
    setBusy(true)
    try {
      setDone(
        await api.printSave(folder.token, ids, { ...(print ? { print } : {}), keepBoth, cropOk })
      )
      setAsk(null)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const start = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const f = await api.printFolder(ids)
      if (!f) return
      if (f.taken.length) setAsk(f)
      else await save(f, false)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-xl" aria-label="Save for print">
        <DialogHeader
          icon={<Printer className="size-4" />}
          title={ids.length === 1 ? 'Save for print' : `Save ${ids.length} images for print`}
          description="A PNG at the print size’s exact pixels with the PPI written in, named after the image. Never stretched, never over a file; location and text metadata are left out of the file (a sidecar file keeps it when Export is set to one)."
        />
        <div className="flex max-h-[55vh] flex-col gap-2 overflow-auto px-5 py-2 text-[13px]">
          {/* Always here, so a pick can be changed (images made for a print size keep theirs). */}
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">Print size for images made without one:</span>
            <Select
              value={print?.id ?? ''}
              onValueChange={(id) => {
                // A new print size: its plan and any crop need your OK again (at once).
                setItems(null)
                setCropOk(false)
                setPrint(sizes.find((p) => p.id === id))
              }}
            >
              <SelectTrigger aria-label="Print size for Save for print" className="w-[220px]">
                <SelectValue placeholder={sizes.length ? 'Pick one' : 'None in Settings yet'} />
              </SelectTrigger>
              <SelectContent>
                {sizes.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!items && !error && <div className="text-muted-foreground">Checking…</div>}
          {items?.map((it) => (
            <div
              key={it.id}
              className="rounded-lg border border-border px-3 py-2"
              data-print-item={it.id}
            >
              <div className="flex items-center gap-2">
                <span className="truncate font-medium">{it.fileName}</span>
                {it.print && <span className="text-2xs text-muted-foreground">{it.print}</span>}
              </div>
              <div
                className={
                  it.problem ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
                }
              >
                {it.problem ?? describe(it)}
              </div>
              {!it.problem && it.crop && ids.length <= 4 && <CropPreview it={it} />}
            </div>
          ))}
          {crops.length > 0 && (
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={cropOk}
                onCheckedChange={(v) => setCropOk(v === true)}
                aria-label="Cut off part of the image"
              />
              {crops.length === 1
                ? 'This image is another shape: cut'
                : `${crops.length} images are another shape: cut`}{' '}
              off what’s outside the print (shown above)
            </label>
          )}
          {ask && (
            <div
              className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs"
              data-print-taken
            >
              {ask.taken.length === 1
                ? `${ask.taken[0]} is already in ${ask.folder}.`
                : `${ask.taken.length} of these names are already in ${ask.folder}.`}{' '}
              Keep both (the new one gets a number), or cancel. Nothing is ever written over.
            </div>
          )}
          {done && (
            <div className="flex flex-col gap-1.5" data-print-done>
              {done.saved.map((s) => (
                <div key={s.token} className="flex items-center gap-2">
                  <span className="flex-1 truncate">Saved {s.name}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void api.printOpen(s.token).catch((e: unknown) => setError(errorMessage(e)))
                    }
                  >
                    <ExternalLink /> Open
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void api.printShow(s.token).catch((e: unknown) => setError(errorMessage(e)))
                    }
                  >
                    <FolderOpen /> Show in folder
                  </Button>
                </div>
              ))}
              {done.skipped.map((s) => (
                <div key={s.name} className="text-xs text-muted-foreground">
                  Not saved: {s.name}: {s.why}
                </div>
              ))}
            </div>
          )}
          {error && <div className="text-xs text-destructive">{error}</div>}
        </div>
        <DialogFooter>
          {done ? (
            <Button onClick={onClose}>Done</Button>
          ) : ask ? (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setAsk(null)}>
                Cancel
              </Button>
              <Button disabled={busy || waiting} onClick={() => void save(ask, true)}>
                Keep both
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={busy || waiting || !ready.length} onClick={() => void start()}>
                Choose folder and save
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
