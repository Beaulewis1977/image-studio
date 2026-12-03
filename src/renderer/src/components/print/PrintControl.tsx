// The composer's (and a project's) Print size choice (Phase 14c): picking one
// sets the image size to the smallest one the model makes that covers it with
// the same shape. Nothing reaches the prompt. A print size applies only while
// the size and format are still the ones it set.

import type { ImageCaps } from '@shared/providers/types'
import {
  NO_PRINT_FORMATS,
  describeRequest,
  printFits,
  requestFor,
  type PrintSize
} from '@shared/print'
import { useApp } from '../../lib/store'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

const NONE = '__none'

export function PrintControl({
  value,
  image,
  caps,
  onChange,
  width = 220
}: {
  value: PrintSize | undefined
  image: { size: string; format: string }
  caps: ImageCaps
  /** A print size and the size it sets, or null for none. */
  onChange: (p: PrintSize | null, size?: string) => void
  width?: number
}) {
  const sizes = useApp((s) => s.settings.print.sizes)
  const rules = caps.sizes.custom
  const why = !rules
    ? 'This model doesn’t take custom sizes.'
    : NO_PRINT_FORMATS.includes(image.format)
      ? 'Print sizes are for still images (PNG, JPEG, WebP).'
      : !sizes.length
        ? 'Add print sizes in Settings → Library & files.'
        : null
  const on = printFits(value, image, rules) ? value : undefined
  const req = on ? requestFor(on, rules) : null
  return (
    <div className="flex flex-col items-end gap-1">
      <Select
        value={on ? on.id : NONE}
        disabled={!!why}
        onValueChange={(id) => {
          const p = sizes.find((x) => x.id === id)
          if (!p) return onChange(null)
          const r = requestFor(p, rules)
          if (r) onChange(p, `${r.width}x${r.height}`)
        }}
      >
        <SelectTrigger aria-label="Print size" style={{ width }}>
          <SelectValue>{on ? on.name : 'None'}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>None</SelectItem>
          {sizes.map((p) => {
            const ok = !!requestFor(p, rules)
            return (
              <SelectItem
                key={p.id}
                value={p.id}
                disabled={!ok}
                hint={ok ? undefined : 'This shape can’t be made by this model'}
              >
                {p.name}
              </SelectItem>
            )
          })}
        </SelectContent>
      </Select>
      {why && <div className="max-w-[300px] text-right text-2xs text-muted-foreground">{why}</div>}
      {on && req && (
        <div className="max-w-[300px] text-right text-2xs text-muted-foreground" data-print-line>
          {describeRequest(on, req)}
        </div>
      )}
      {value && !on && !why && (
        <div className="max-w-[300px] text-right text-2xs text-muted-foreground">
          {value.name} no longer matches the size: pick it again.
        </div>
      )}
    </div>
  )
}
