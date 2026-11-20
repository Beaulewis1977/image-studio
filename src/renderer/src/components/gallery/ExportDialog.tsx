// Export (Phase 4): copies of images into a folder you choose. Before
// anything is written, the dialog shows exactly what each file will include:
// its name, where the metadata goes and its exact text, what the file itself
// still carries, and the location data that's taken out. Your images are
// never moved or changed, and nothing is written over another file.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Download, Loader2, MapPinOff } from 'lucide-react'
import {
  EXPORT_FIELDS,
  EXPORT_FIELD_LABEL,
  type ExportOptions,
  type ExportPreview
} from '@shared/gallery'
import { formatBytes, plural } from '@shared/format'
import { api, errorMessage } from '@/lib/api'
import { useApp } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Segmented } from '@/components/ui/segmented'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog'

const AS_LABEL = {
  none: 'No metadata',
  sidecar: 'Metadata in a sidecar .json next to it',
  'png-text': 'Metadata inside the PNG'
} as const

export function ExportDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const settings = useApp((s) => s.settings)
  const [o, setO] = useState<ExportOptions>(() => ({
    metadata: settings.library.export.metadata,
    fields: [...settings.library.export.fields],
    removeLocation: settings.edits.removeLocation
  }))
  const [preview, setPreview] = useState<ExportPreview | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    const t = setTimeout(() => {
      api.exportPreview(ids, o).then(
        (p) => {
          if (live) setPreview(p)
        },
        (e: unknown) => toast.error('Couldn’t prepare the export', { description: errorMessage(e) })
      )
    }, 120)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [ids, o])

  const run = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await api.exportImages(ids, o)
      if (!r) return
      toast.success(`Exported ${plural(r.written, 'image')}`, {
        description: `Copies in ${r.folder}${r.skipped.length ? `. Skipped (file not available): ${r.skipped.join(', ')}` : ''}`
      })
      onClose()
    } catch (e) {
      toast.error('The export stopped', { description: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  const first = preview?.items[0]
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl" data-export-dialog>
        <DialogHeader
          icon={<Download className="size-4" />}
          title={`Export ${plural(ids.length, 'image')}`}
          description="Copies go into a folder you choose. Your images aren’t moved or changed, and no file is written over."
        />
        <div className="grid max-h-[62vh] gap-4 overflow-y-auto px-5 py-3 text-[13px] md:grid-cols-[230px_1fr]">
          <div className="flex flex-col gap-3">
            <div>
              <div className="mb-1 font-medium">Metadata</div>
              <Segmented
                ariaLabel="Metadata"
                value={o.metadata}
                onChange={(metadata) => setO({ ...o, metadata })}
                options={[
                  { value: 'none', label: 'None' },
                  { value: 'sidecar', label: '.json' },
                  { value: 'png-text', label: 'In PNG' }
                ]}
              />
            </div>
            <fieldset className="flex flex-col gap-1.5" disabled={o.metadata === 'none'}>
              <legend className="mb-1 font-medium">Include</legend>
              {EXPORT_FIELDS.map((f) => (
                <label key={f} className="flex items-center gap-2 text-[12.5px]">
                  <Checkbox
                    checked={o.fields.includes(f)}
                    onCheckedChange={(v) =>
                      setO({
                        ...o,
                        fields: EXPORT_FIELDS.filter((x) =>
                          x === f ? v === true : o.fields.includes(x)
                        )
                      })
                    }
                    aria-label={EXPORT_FIELD_LABEL[f]}
                  />
                  {EXPORT_FIELD_LABEL[f]}
                </label>
              ))}
            </fieldset>
            <label className="flex items-start gap-2 text-[12.5px]">
              <Checkbox
                checked={o.removeLocation}
                onCheckedChange={(v) => setO({ ...o, removeLocation: v === true })}
                aria-label="Remove location data"
                className="mt-0.5"
              />
              <span>
                Remove location data
                <span className="block text-2xs text-muted-foreground">
                  Your default: Settings → Edits &amp; references.
                </span>
              </span>
            </label>
          </div>
          <div className="min-w-0" data-export-preview>
            <div className="mb-1 font-medium">What’s written</div>
            {!preview ? (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Reading…
              </div>
            ) : !first ? (
              <p className="text-muted-foreground">None of these images’ files are available.</p>
            ) : (
              <>
                <p className="mb-1.5">
                  <span className="font-mono text-[12px]">{first.fileName}</span>{' '}
                  <span className="text-muted-foreground">({formatBytes(first.bytes)})</span>
                  {preview.count > 1 && (
                    <span className="text-muted-foreground"> · the first of {preview.count}</span>
                  )}
                </p>
                <p className="mb-1 text-[12.5px]" data-export-as>
                  {AS_LABEL[first.metadataAs]}
                  {o.metadata === 'png-text' && first.metadataAs === 'sidecar' && (
                    <span className="text-muted-foreground">
                      {' '}
                      (not a PNG, so a sidecar instead)
                    </span>
                  )}
                </p>
                {first.metadata && (
                  <pre
                    className="mb-2 max-h-48 overflow-auto rounded-md bg-surface p-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap"
                    data-export-metadata
                  >
                    {first.metadataAs === 'png-text'
                      ? JSON.stringify(JSON.parse(first.metadata), null, 2)
                      : first.metadata}
                  </pre>
                )}
                {first.locationRemoved.length > 0 && (
                  <p className="mb-1 flex items-center gap-1.5 text-[12.5px]" data-export-location>
                    <MapPinOff className="size-3.5" /> Taken out: {first.locationRemoved.join(', ')}
                  </p>
                )}
                <p className="text-[12.5px] text-muted-foreground" data-export-carried>
                  {first.carried.length
                    ? `The file also carries: ${first.carried.join('; ')}.`
                    : 'The file carries no other metadata.'}
                </p>
                {preview.items.length > 1 && (
                  <ul className="mt-2 border-t border-border pt-2 text-[12px] text-muted-foreground">
                    {preview.items.slice(1).map((i) => (
                      <li key={i.id} className="truncate">
                        {i.fileName}
                        {i.locationRemoved.length ? ' · location removed' : ''}
                        {i.metadataAs !== first.metadataAs
                          ? ` · ${AS_LABEL[i.metadataAs].toLowerCase()}`
                          : ''}
                      </li>
                    ))}
                    {preview.more > 0 && (
                      <li>and {plural(preview.more, 'more image')} the same way</li>
                    )}
                  </ul>
                )}
                {preview.missing > 0 && (
                  <p className="mt-2 text-[12.5px] text-amber-600">
                    {plural(preview.missing, 'image')} can’t be exported: its file isn’t available.
                  </p>
                )}
              </>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || !first}
            onClick={() => void run()}
            data-export-run
          >
            {busy && <Loader2 className="animate-spin" />}
            Choose folder and export
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
