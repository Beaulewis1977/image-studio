// The model pickers (image and chat). Settings → Generation defaults and
// Chat model use them now; the composer and project defaults reuse them.
//
// They offer the models your key can use (GET /v1/models) that the app
// knows (shared/openai/capabilities.ts), grouped: current models first,
// then dated snapshots, models being retired (with their shutdown date), and
// newer models the app doesn't fully know yet (common options only). Before
// the list has been read, the known models are offered, marked unchecked.

import { useMemo } from 'react'
import { daysUntil, formatDay, type ModelCatalog } from '@shared/openai/models'
import { GROUP_ORDER, GROUP_TITLE, pickerOptions } from '@shared/openai/picker'
import { RETIRING_DAYS } from '@shared/settings-attention'
import { Badge } from '../ui/badge'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '../ui/select'

function RetireBadge({ date }: { date: string }) {
  const days = daysUntil(date, new Date())
  return (
    <Badge
      variant={days <= RETIRING_DAYS ? 'warning' : 'muted'}
      title={`Shuts down ${formatDay(date)}`}
    >
      Retires {formatDay(date)}
    </Badge>
  )
}

export function ModelSelect({
  kind,
  value,
  onChange,
  catalog,
  className,
  ariaLabel
}: {
  kind: 'image' | 'chat'
  value: string
  onChange: (id: string) => void
  catalog: ModelCatalog | null
  className?: string
  ariaLabel: string
}) {
  const options = useMemo(() => pickerOptions(kind, catalog, value), [kind, catalog, value])
  const current = options.find((o) => o.id === value)
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={ariaLabel}
        className={className ?? 'w-[280px]'}
        data-model-select={kind}
      >
        <SelectValue>
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{current?.label ?? value}</span>
            {current?.shutdownDate && (
              <span className="shrink-0 text-2xs text-warning">retiring</span>
            )}
            {current?.group === 'missing' && (
              <span className="shrink-0 text-2xs text-destructive">unavailable</span>
            )}
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent className="w-[380px]">
        {GROUP_ORDER.map((g) => {
          const items = options.filter((o) => o.group === g)
          if (!items.length) return null
          return (
            <SelectGroup key={g}>
              <SelectLabel>{GROUP_TITLE[g]}</SelectLabel>
              {items.map((o) => (
                <SelectItem
                  key={o.id}
                  data-model-id={o.id}
                  value={o.id}
                  hint={o.hint}
                  disabled={o.group === 'missing' && o.id !== value}
                  badge={
                    o.shutdownDate ? (
                      <RetireBadge date={o.shutdownDate} />
                    ) : o.recommended ? (
                      <Badge variant="accent">Default</Badge>
                    ) : undefined
                  }
                >
                  {o.label}
                </SelectItem>
              ))}
            </SelectGroup>
          )
        })}
      </SelectContent>
    </Select>
  )
}
