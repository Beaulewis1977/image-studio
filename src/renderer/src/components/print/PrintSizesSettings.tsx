// Settings → Library & files → Print sizes (Phase 14c): yours to add, edit,
// duplicate and remove; the starters only come from their button (names not
// in use). Removing one never changes images already made: each image keeps
// its own copy. They're never reset with the section.

import { useState, type ReactElement } from 'react'
import { Copy, Pencil, Plus, Printer, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import {
  STARTER_PRINT_SIZES,
  describePrint,
  formatLength,
  parseLength,
  printPixels,
  printProblem,
  type PrintSize,
  type PrintUnit
} from '@shared/print'
import { useApp } from '../../lib/store'
import { applySettingsPatch } from '../../lib/settings-actions'
import { api, errorMessage } from '../../lib/api'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Segmented } from '../ui/segmented'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '../ui/dialog'

async function saveSizes(sizes: PrintSize[], what: string): Promise<boolean> {
  const print = useApp.getState().settings.print
  try {
    await applySettingsPatch({ print: { ...print, sizes } })
    return true
  } catch (e) {
    toast.error(`Couldn’t save ${what}`, { description: errorMessage(e) })
    return false
  }
}

const newId = (): string => crypto.randomUUID()

interface FormState {
  name: string
  unit: PrintUnit
  width: string
  height: string
  ppi: string
  bleed: string
  safeInset: string
  corner: string
}

const toForm = (p?: PrintSize): FormState => ({
  name: p?.name ?? '',
  unit: p?.unit ?? 'mm',
  width: p ? formatLength(p.width) : '',
  height: p ? formatLength(p.height) : '',
  ppi: p ? String(p.ppi) : '300',
  bleed: p?.bleed ? formatLength(p.bleed) : '',
  safeInset: p?.safeInset ? formatLength(p.safeInset) : '',
  corner: p?.corner ? formatLength(p.corner) : ''
})

/** The form as a print size, or the reason it isn't one yet. */
function fromForm(f: FormState, id: string): PrintSize | string {
  const width = parseLength(f.width)
  const height = parseLength(f.height)
  if (!width || !height) return 'Enter the width and height (up to 3 decimals).'
  if (!/^\d{2,4}$/.test(f.ppi.trim())) return 'Enter the PPI as a whole number.'
  const opt = (s: string, label: string): number | undefined | string => {
    if (!s.trim()) return undefined
    const v = parseLength(s)
    return v === null ? `Enter the ${label} as a number.` : v
  }
  const bleed = opt(f.bleed, 'bleed')
  const safeInset = opt(f.safeInset, 'safe area')
  const corner = opt(f.corner, 'corner radius')
  for (const v of [bleed, safeInset, corner]) if (typeof v === 'string') return v
  const p: PrintSize = {
    id,
    name: f.name.replace(/\s+/g, ' ').trim(),
    unit: f.unit,
    width,
    height,
    ppi: Number(f.ppi.trim()),
    ...(bleed ? { bleed: bleed as number } : {}),
    ...(safeInset ? { safeInset: safeInset as number } : {}),
    ...(corner ? { corner: corner as number } : {})
  }
  return printProblem(p) ?? p
}

export function PrintSizesSettings() {
  const sizes = useApp((s) => s.settings.print.sizes)
  const [editing, setEditing] = useState<{ size?: PrintSize; copy?: boolean } | null>(null)

  const addStarters = async (): Promise<void> => {
    const taken = new Set(sizes.map((p) => p.name.toLowerCase()))
    const add = STARTER_PRINT_SIZES.filter((p) => !taken.has(p.name.toLowerCase())).map((p) => ({
      ...p,
      id: newId()
    }))
    if (!add.length) return void toast('Every starter print size is already there.')
    if (await saveSizes([...sizes, ...add], 'the print sizes'))
      toast(`Added ${add.length} starter print size${add.length === 1 ? '' : 's'}`)
  }

  const remove = async (p: PrintSize): Promise<void> => {
    if (
      !(await saveSizes(
        sizes.filter((x) => x.id !== p.id),
        'the print sizes'
      ))
    )
      return
    // Undo brings back only this one, into the list as it is then (never the
    // old list); a full list refuses it and changes nothing.
    toast(`Removed ${p.name}`, {
      description: 'Images made with it keep their print size.',
      action: {
        label: 'Undo',
        onClick: () =>
          void api.restorePrintSize(p).then(
            (settings) => useApp.getState().set({ settings }),
            (e: unknown) =>
              toast.error(`Couldn’t bring back ${p.name}`, { description: errorMessage(e) })
          )
      }
    })
  }

  return (
    <div className="flex flex-col gap-2" data-print-sizes>
      <div className="text-[13px] font-medium">Print sizes</div>
      <div className="text-xs text-muted-foreground">
        A document size in mm or inches at a PPI. Picking one in the composer’s Print size sets the
        image size (never the prompt); Save for print writes a PNG at its exact pixels with the PPI
        in it.
      </div>
      {sizes.length === 0 && (
        <div className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
          No print sizes yet.
        </div>
      )}
      {sizes.map((p) => {
        const px = printPixels(p)
        return (
          <div
            key={p.id}
            className="flex items-center gap-2 rounded-lg border border-border px-3 py-2"
            data-print-size={p.name}
          >
            <Printer className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px]">{p.name}</div>
              <div className="text-2xs text-muted-foreground">
                {describePrint(p)} · {p.ppi} PPI · {px.width} × {px.height} px
              </div>
            </div>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Edit ${p.name}`}
              onClick={() => setEditing({ size: p })}
            >
              <Pencil />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Duplicate ${p.name}`}
              onClick={() => setEditing({ size: { ...p, name: `${p.name} copy` }, copy: true })}
            >
              <Copy />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Remove ${p.name}`}
              onClick={() => void remove(p)}
            >
              <Trash2 />
            </Button>
          </div>
        )
      })}
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => setEditing({})}>
          <Plus /> Add print size
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void addStarters()}>
          Add starter print sizes
        </Button>
      </div>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        {editing && (
          <DialogContent aria-label="Print size">
            <DialogHeader
              title={editing.size && !editing.copy ? `Edit ${editing.size.name}` : 'New print size'}
            />
            <PrintForm
              initial={editing.size}
              onCancel={() => setEditing(null)}
              onSave={async (p) => {
                const id = editing.size && !editing.copy ? editing.size.id : newId()
                const next = sizes.some((x) => x.id === id)
                  ? sizes.map((x) => (x.id === id ? { ...p, id } : x))
                  : [...sizes, { ...p, id }]
                if (await saveSizes(next, 'the print size')) setEditing(null)
              }}
            />
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}

function PrintForm({
  initial,
  onCancel,
  onSave
}: {
  initial?: PrintSize
  onCancel: () => void
  onSave: (p: PrintSize) => void
}) {
  const [f, setF] = useState<FormState>(() => toForm(initial))
  const made = fromForm(f, initial?.id ?? 'new')
  const field = (k: keyof FormState, label: string, placeholder = ''): ReactElement => (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <Input
        value={f[k]}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => setF({ ...f, [k]: e.target.value })}
        className="h-8"
      />
    </label>
  )
  return (
    <form
      className="flex flex-col gap-3 px-5 py-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (typeof made !== 'string') onSave(made)
      }}
    >
      {field('name', 'Name', 'Trading card 63×88 mm + bleed')}
      <Segmented
        ariaLabel="Unit"
        value={f.unit}
        onChange={(unit) => setF({ ...f, unit })}
        options={[
          { value: 'mm', label: 'mm' },
          { value: 'in', label: 'Inches' }
        ]}
      />
      <div className="grid grid-cols-3 gap-2">
        {field('width', `Width (${f.unit}, with bleed)`, f.unit === 'mm' ? '69' : '2.72')}
        {field('height', `Height (${f.unit}, with bleed)`, f.unit === 'mm' ? '94' : '3.7')}
        {field('ppi', 'PPI', '300')}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {field('bleed', `Bleed (${f.unit}, optional)`)}
        {field('safeInset', `Safe inset (${f.unit}, optional)`)}
        {field('corner', `Corner radius (${f.unit}, optional)`)}
      </div>
      <div className="text-xs" data-print-form-result>
        {typeof made === 'string' ? (
          <span className="text-muted-foreground">{made}</span>
        ) : (
          (() => {
            const px = printPixels(made)
            return (
              <span>
                {px.width} × {px.height} px at {made.ppi} PPI
              </span>
            )
          })()
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={typeof made === 'string'}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
