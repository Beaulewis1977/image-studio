// The price and reply-length fields a model you price yourself has: a custom
// endpoint's models (Phase 10a) and new chat models from OpenAI's or Google's
// list (1.9.0, the Model manager). A blank price is unknown: the daily cap
// stops the model, and otherwise each request asks first.

import { useId, useState } from 'react'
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

/** The most a Longest reply can be. */
const MAX_REPLY = 1_000_000

const tokens = (n: number): string => n.toLocaleString('en-US')

/**
 * The most output tokens one reply may have (sent with every request). It
 * never shows a number that wasn't saved (round 2 of the 1.9.0 review, P2
 * #7): one out of range says so and goes back to the saved value, and so does
 * one whose save failed.
 */
export function LongestReplyInput({
  value,
  onSave,
  min = 1
}: {
  value: number
  /** Saves it: a promise of false (or one that fails) means it wasn't saved. */
  onSave: (n: number) => void | Promise<boolean>
  /** The least it takes (a new OpenAI or Google model: 16, max_output_tokens' minimum). */
  min?: number
}) {
  const [text, setText] = useState(String(value))
  const [error, setError] = useState<string | null>(null)
  // What's saved is what shows: a newly saved value (from here or anywhere) replaces the text.
  const [shown, setShown] = useState(value)
  if (shown !== value) {
    setShown(value)
    setText(String(value))
  }
  const errorId = useId()
  const back = (why: string): void => {
    setError(why)
    setText(String(value))
  }
  const commit = (): void => {
    const t = text.trim()
    const n = Math.round(Number(t))
    if (!t || !Number.isFinite(n) || n < min || n > MAX_REPLY) {
      back(`Enter ${tokens(min)} to ${tokens(MAX_REPLY)} tokens: it stays at ${tokens(value)}.`)
      return
    }
    setError(null)
    setText(String(n))
    if (n === value) return
    const notSaved = `That wasn’t saved: it stays at ${tokens(value)}.`
    void Promise.resolve(onSave(n)).then(
      (ok) => {
        if (ok === false) back(notSaved)
      },
      () => back(notSaved)
    )
  }
  return (
    <>
      <label className="flex items-center gap-1">
        Longest reply
        <Input
          value={text}
          onChange={(ev) => {
            setText(ev.target.value)
            setError(null)
          }}
          onBlur={commit}
          aria-label="Longest reply (tokens)"
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          title={min > 1 ? `At least ${min}` : undefined}
          inputMode="numeric"
          className="h-7 w-[80px] text-right tabular-nums"
        />
        tokens
      </label>
      {error && (
        <span id={errorId} role="alert" className="text-2xs text-destructive" data-longest-error>
          {error}
        </span>
      )}
    </>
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
