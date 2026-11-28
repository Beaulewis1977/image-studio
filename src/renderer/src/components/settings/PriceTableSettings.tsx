// Settings → Billing & budget → Price table (Phase 8): each provider's
// bundled, dated prices with their sources, and your own price for any of
// them, used instead in every estimate and cost from then on. Reset (here or
// the section's) goes back to the bundled one.

import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, RotateCcw } from 'lucide-react'
import type { PriceEntry, PriceOverride, PriceTable } from '@shared/pricing'
import type { PriceUnit } from '@shared/providers/types'
import { providerSpending, type SpendingSettings } from '@shared/types'
import { api } from '@/lib/api'
import { Input } from '../ui/input'

type Save = (patch: Partial<SpendingSettings>) => void

const UNIT_LABEL: Record<PriceUnit, string> = {
  input_token: 'Input',
  cached_input_token: 'Cached input',
  cache_write_token: 'Cache write (30 min)',
  cache_write_long_token: 'Cache write (12 h)',
  output_token: 'Output',
  image_input_token: 'Image input',
  cached_image_input_token: 'Cached image input',
  image_output_token: 'Image output',
  image_text_input_token: 'Text input',
  cached_image_text_input_token: 'Cached text input',
  video_output_token: 'Video output',
  image: 'Per image',
  second: 'Per second',
  megapixel: 'Per megapixel',
  credit: 'Per credit'
}

function perLabel(e: PriceEntry): string {
  if (e.per === 1_000_000) return 'per 1M tokens'
  if (e.per === 1) return ''
  return `per ${e.per.toLocaleString('en-US')}`
}

const usd = (v: number): string => `$${v.toLocaleString('en-US', { maximumFractionDigits: 4 })}`

/** One price: the bundled one, and yours (type to set it, clear or ↺ to go back). */
function PriceRow({
  label,
  bundled,
  mine,
  onSet
}: {
  label: string
  bundled: number
  mine: number | undefined
  onSet: (v: number | undefined) => void
}) {
  const [text, setText] = useState(mine === undefined ? '' : String(mine))
  const t = text.trim()
  const n = Number(t)
  const bad = !!t && (!Number.isFinite(n) || n < 0 || n > 1_000_000)
  // Only a higher price is used: a lower one would let real charges past
  // the daily cap and budgets.
  const lower = !bad && !!t && n < bundled
  const commit = (): void => {
    if (bad || lower) return
    const next = t === '' || n === bundled ? undefined : n
    if (next !== mine) onSet(next)
    if (next === undefined) setText('')
  }
  return (
    <tr data-price-row={label}>
      <td className="py-1 pr-3 text-[13px]">{label}</td>
      <td className="py-1 pr-3 text-right text-[13px] text-muted-foreground tabular-nums">
        {usd(bundled)}
      </td>
      <td className="py-1 pr-1">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
          }}
          inputMode="decimal"
          placeholder={String(bundled)}
          aria-label={`Your price: ${label}`}
          aria-invalid={bad || lower}
          title={
            lower
              ? 'Only a higher price can be set (the budgets never count less than the bundled price)'
              : undefined
          }
          className="h-7 w-[96px] text-right text-[12px] tabular-nums"
        />
        {lower && (
          <span className="sr-only" role="status">
            Only a higher price can be set
          </span>
        )}
      </td>
      <td className="w-7 py-1">
        {mine !== undefined && (
          <button
            type="button"
            className="flex size-6 items-center justify-center rounded text-subtle-foreground hover:bg-hover hover:text-foreground"
            aria-label={`Back to the bundled price: ${label}`}
            title="Back to the bundled price"
            onClick={() => {
              setText('')
              onSet(undefined)
            }}
          >
            <RotateCcw className="size-3.5" />
          </button>
        )}
      </td>
    </tr>
  )
}

export function PriceTableField({ spending, save }: { spending: SpendingSettings; save: Save }) {
  const [tables, setTables] = useState<PriceTable[] | null>(null)
  const [query, setQuery] = useState('')
  useEffect(() => {
    let live = true
    api.priceTables().then(
      (t) => live && setTables(t),
      () => live && setTables([])
    )
    return () => {
      live = false
    }
  }, [])

  const setOverride = (provider: string, o: Omit<PriceOverride, 'usd'>, v?: number): void => {
    const cur = providerSpending(spending, provider)
    const rest = (cur.priceOverrides ?? []).filter(
      (x) => !(x.model === o.model && x.unit === o.unit && !!x.long === !!o.long)
    )
    const next = v === undefined ? rest : [...rest, { ...o, usd: v }]
    save({
      providers: {
        ...spending.providers,
        [provider]: { ...cur, priceOverrides: next }
      }
    })
  }

  const q = query.trim().toLowerCase()
  const shown = useMemo(
    () =>
      (tables ?? []).map((t) => {
        const models = new Map<string, PriceEntry[]>()
        for (const e of t.entries)
          if (!q || e.model.toLowerCase().includes(q))
            models.set(e.model, [...(models.get(e.model) ?? []), e])
        return { table: t, models: [...models] }
      }),
    [tables, q]
  )

  if (!tables) return <p className="text-[13px] text-muted-foreground">Loading the prices…</p>
  return (
    <div className="space-y-3" data-price-table>
      <Input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find a model…"
        aria-label="Find a model in the price table"
        className="h-8 w-[260px] text-[12px]"
      />
      {shown.map(({ table, models }) => {
        const mine = providerSpending(spending, table.provider).priceOverrides ?? []
        const find = (model: string, unit: PriceUnit, long: boolean): number | undefined =>
          mine.find((o) => o.model === model && o.unit === unit && !!o.long === long)?.usd
        return (
          <div key={table.provider} data-price-provider={table.provider}>
            <p className="text-2xs text-muted-foreground">
              Checked {table.checked}. Sources:{' '}
              {table.sources.map((u, i) => (
                <span key={u}>
                  {i > 0 && ', '}
                  <button
                    type="button"
                    className="inline-flex items-center gap-0.5 underline-offset-2 hover:underline"
                    onClick={() => void api.openExternal(u).catch(() => undefined)}
                  >
                    {u.replace('https://', '').split('/').slice(-1)[0] || u}{' '}
                    <ExternalLink className="size-3" />
                  </button>
                </span>
              ))}
              {mine.length > 0 && ` · ${mine.length} of your own`}
            </p>
            <div className="mt-1 max-h-[420px] overflow-y-auto rounded-md border border-border">
              {models.length === 0 && (
                <p className="p-3 text-[13px] text-muted-foreground">No model matches “{query}”.</p>
              )}
              {models.map(([model, entries]) => {
                const yours = entries.some(
                  (e) =>
                    find(e.model, e.unit, false) !== undefined ||
                    find(e.model, e.unit, true) !== undefined
                )
                return (
                  <details key={model} className="border-b border-border last:border-0" open={!!q}>
                    <summary className="cursor-default px-3 py-1.5 font-mono text-[12px] hover:bg-hover">
                      {model}
                      {yours && <span className="ml-2 text-2xs text-warning">your prices</span>}
                    </summary>
                    <table className="mb-2 ml-3">
                      <thead>
                        <tr className="text-left text-2xs text-subtle-foreground">
                          <th className="pr-3 font-normal">Price (USD)</th>
                          <th className="pr-3 text-right font-normal">Bundled</th>
                          <th className="font-normal">Yours</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {entries.flatMap((e) => {
                          const per = perLabel(e)
                          const base = `${UNIT_LABEL[e.unit]}${per ? ` ${per}` : ''}`
                          const rows = []
                          if (e.usd !== undefined)
                            rows.push(
                              <PriceRow
                                key={`${e.unit}`}
                                label={base}
                                bundled={e.usd}
                                mine={find(e.model, e.unit, false)}
                                onSet={(v) =>
                                  setOverride(table.provider, { model: e.model, unit: e.unit }, v)
                                }
                              />
                            )
                          if (e.longContext)
                            rows.push(
                              <PriceRow
                                key={`${e.unit}:long`}
                                label={`${base}, over ${(e.longContext.aboveTokens / 1000).toLocaleString('en-US')}K input`}
                                bundled={e.longContext.usd}
                                mine={find(e.model, e.unit, true)}
                                onSet={(v) =>
                                  setOverride(
                                    table.provider,
                                    { model: e.model, unit: e.unit, long: true },
                                    v
                                  )
                                }
                              />
                            )
                          return rows
                        })}
                      </tbody>
                    </table>
                  </details>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}
