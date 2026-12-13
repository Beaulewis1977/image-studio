// The price and reply-length fields a model you price yourself has: a custom
// endpoint's models (Phase 10a) and new chat models from OpenAI's or Google's
// list (1.9.0, the Model manager). A blank price is unknown: the daily cap
// stops the model, and otherwise each request asks first.

import { useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Input } from '@/components/ui/input'

export function PriceInput({
  label,
  value,
  onSave,
  positive = false
}: {
  label: string
  value: number | null
  onSave: (v: number | null) => void
  /** More than $0 only (an OpenAI or Google model: a $0 would switch off the cap and budgets). */
  positive?: boolean
}) {
  const [text, setText] = useState(value === null ? '' : String(value))
  const parsed = text.trim() === '' ? null : Number(text)
  const ok = parsed === null || (Number.isFinite(parsed) && (positive ? parsed > 0 : parsed >= 0))
  return (
    <label className="flex items-center gap-1 text-xs">
      {label} $
      <Input
        value={text}
        onChange={(ev) => setText(ev.target.value)}
        onBlur={() => ok && parsed !== value && onSave(parsed)}
        aria-label={label}
        aria-invalid={!ok}
        title={!ok && positive ? 'Enter a price above $0' : undefined}
        inputMode="decimal"
        placeholder="—"
        className="h-7 w-[80px] text-right tabular-nums"
      />
    </label>
  )
}

/** The most output tokens one reply may have (sent with every request). */
export function LongestReplyInput({
  value,
  onSave,
  min = 1
}: {
  value: number
  onSave: (n: number) => void
  /** The least it takes (a new OpenAI or Google model: 16, max_output_tokens' minimum). */
  min?: number
}) {
  return (
    <label className="flex items-center gap-1">
      Longest reply
      <Input
        defaultValue={String(value)}
        onBlur={(ev) => {
          const n = Math.round(Number(ev.target.value))
          if (Number.isFinite(n) && n >= min && n <= 1_000_000 && n !== value) onSave(n)
        }}
        aria-label="Longest reply (tokens)"
        title={min > 1 ? `At least ${min}` : undefined}
        inputMode="numeric"
        className="h-7 w-[80px] text-right tabular-nums"
      />
      tokens
    </label>
  )
}

/** What a model with a price missing does (the same words for endpoints and new models). */
export function MissingPricesNote({ missing, capOn }: { missing: string[]; capOn: boolean }) {
  if (!missing.length) return null
  return (
    <p
      className={`flex items-center gap-1 text-xs ${capOn ? 'text-warning' : 'text-muted-foreground'}`}
      data-missing-prices
    >
      {capOn && <TriangleAlert className="size-3.5" />}
      No {missing.join(' or ')} price entered:{' '}
      {capOn
        ? 'with the daily cap on it can’t be sent (the cap can’t hold an unknown price).'
        : 'it asks before each request.'}
    </p>
  )
}
