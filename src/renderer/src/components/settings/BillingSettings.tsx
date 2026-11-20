// Settings → Billing & budget (Phase 5): the OpenAI monthly API credit
// (amount, renewal day, the balance you entered, paid credits or
// auto-recharge, what it covers), the budgets (overall and OpenAI, each
// with a hard stop), the warning levels, the time zone, and Image Studio's
// own OpenAI project for the Costs API.

import { useState } from 'react'
import type { BudgetLimit, CreditSettings, SpendingSettings } from '@shared/types'
import { DEFAULT_PROVIDER_SPENDING, providerSpending } from '@shared/types'
import { systemTimeZone } from '@shared/billing'
import { formatUsd } from '@shared/format'
import { Row } from './page'
import { Checkbox, Switch } from '../ui/checkbox'
import { Input } from '../ui/input'

type Save = (patch: Partial<SpendingSettings>) => void

/** A dollar amount saved when you leave it (or press Enter). */
function Usd({
  value,
  label,
  min = 0,
  disabled,
  onSave
}: {
  value: number
  label: string
  min?: number
  disabled?: boolean
  onSave: (v: number) => void
}) {
  const [text, setText] = useState(String(value))
  const n = Number(text.replace(/[$,\s]/g, ''))
  const bad = !Number.isFinite(n) || n < min || n > 1_000_000
  const commit = (): void => {
    if (!bad && n !== value) onSave(Math.round(n * 100) / 100)
  }
  return (
    <span className="flex items-center gap-1.5">
      <span className="text-[13px] text-muted-foreground">$</span>
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        inputMode="decimal"
        aria-label={label}
        aria-invalid={bad}
        disabled={disabled}
        className="h-8 w-[90px] text-right tabular-nums"
      />
    </span>
  )
}

function withOpenAI(
  s: SpendingSettings,
  patch: Partial<typeof DEFAULT_PROVIDER_SPENDING>
): Partial<SpendingSettings> {
  const cur = providerSpending(s, 'openai')
  return { providers: { ...s.providers, openai: { ...cur, ...patch } } }
}

export function CreditFields({ spending, save }: { spending: SpendingSettings; save: Save }) {
  const c = providerSpending(spending, 'openai').credit
  const put = (patch: Partial<CreditSettings>): void =>
    save(withOpenAI(spending, { credit: { ...c, ...patch } }))
  const tz = spending.timeZone ?? systemTimeZone()
  return (
    <div className="space-y-1" data-credit-settings>
      <Row
        label="OpenAI monthly API credit"
        hint="The API credit that comes with your ChatGPT plan, for the linked API organization: e.g. $100 a month on Pro. It renews each billing period and doesn’t roll over; the first period may be prorated (enter its balance below)."
      >
        <div className="flex items-center gap-2">
          <Usd
            key={`m${c.monthlyUsd}`}
            value={c.monthlyUsd}
            label="Monthly credit"
            disabled={!c.enabled}
            onSave={(monthlyUsd) => put({ monthlyUsd })}
          />
          <Switch
            checked={c.enabled}
            onCheckedChange={(enabled) => put({ enabled })}
            aria-label="Track the monthly API credit"
          />
        </div>
      </Row>
      <Row
        label="Renews on day"
        hint={`The day of the month your ChatGPT plan renews (at midnight, ${tz}). A short month renews on its last day.`}
      >
        <Input
          key={`r${c.renewalDay}`}
          defaultValue={String(c.renewalDay)}
          onBlur={(e) => {
            const n = Number(e.target.value)
            if (Number.isInteger(n) && n >= 1 && n <= 31 && n !== c.renewalDay)
              put({ renewalDay: n })
            else e.target.value = String(c.renewalDay)
          }}
          inputMode="numeric"
          aria-label="Renewal day"
          disabled={!c.enabled}
          className="h-8 w-[64px] text-right tabular-nums"
        />
      </Row>
      <Row
        label="Balance now"
        hint={
          c.balance
            ? `You entered ${formatUsd(c.balance.usd)} on ${new Date(c.balance.at).toLocaleString('en-US', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' })}. Image Studio counts from it until the credit renews (Billing → Match my balance updates it).`
            : 'What OpenAI’s billing page shows now (e.g. the prorated first period). Image Studio counts from it until the credit renews.'
        }
      >
        <Usd
          key={`b${c.balance?.at ?? 0}`}
          value={c.balance?.usd ?? 0}
          label="Balance now"
          disabled={!c.enabled}
          onSave={(usd) => put({ balance: { usd, at: Date.now() } })}
        />
      </Row>
      <Row
        label="I have paid credits or auto-recharge"
        hint="On: past the free credit, OpenAI uses your paid credits (billed to your card), and the app asks before anything goes past it. Off: OpenAI refuses requests once the credit is used up."
      >
        <Switch
          checked={c.paidFallback}
          onCheckedChange={(paidFallback) => put({ paidFallback })}
          aria-label="I have paid credits or auto-recharge"
          disabled={!c.enabled}
        />
      </Row>
      <Row
        label="What the credit covers"
        hint="OpenAI: all paid API usage in the linked organization (Responses API, Images API, built-in tools…; not Codex through API keys). Untick a kind of spend it doesn’t cover for you."
      >
        <div className="flex items-center gap-3 text-[13px]">
          {(['chat', 'image', 'video'] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5">
              <Checkbox
                checked={c.covers[k]}
                onCheckedChange={(v) => put({ covers: { ...c.covers, [k]: v === true } })}
                disabled={!c.enabled}
                aria-label={`Covers ${k}`}
              />
              {k === 'chat' ? 'Chat' : k === 'image' ? 'Images' : 'Video'}
            </label>
          ))}
        </div>
      </Row>
    </div>
  )
}

function BudgetRow({
  label,
  hint,
  value,
  onSave
}: {
  label: string
  hint: string
  value: BudgetLimit
  onSave: (v: BudgetLimit) => void
}) {
  return (
    <Row label={label} hint={hint}>
      <div className="flex items-center gap-3">
        <Usd
          key={`${value.usd}`}
          value={value.usd}
          min={0.01}
          label={`${label} amount`}
          disabled={!value.enabled}
          onSave={(usd) => onSave({ ...value, usd })}
        />
        <label className="flex items-center gap-1.5 text-[12.5px]">
          <Checkbox
            checked={value.hardStop}
            onCheckedChange={(v) => onSave({ ...value, hardStop: v === true })}
            disabled={!value.enabled}
            aria-label={`${label}: hard stop`}
          />
          Hard stop
        </label>
        <Switch
          checked={value.enabled}
          onCheckedChange={(enabled) => onSave({ ...value, enabled })}
          aria-label={label}
        />
      </div>
    </Row>
  )
}

export function BudgetFields({ spending, save }: { spending: SpendingSettings; save: Save }) {
  const o = providerSpending(spending, 'openai')
  const levels = spending.warnAt.join('% and ')
  return (
    <div className="space-y-1" data-budget-settings>
      <BudgetRow
        label="Monthly budget, all providers"
        hint={`Per calendar month. Warns at ${levels}%. Hard stop: anything that would go over waits for “Send anyway” on this PC (the phone can’t send past it).`}
        value={spending.overall}
        onSave={(overall) => save({ overall })}
      />
      <BudgetRow
        label="OpenAI budget"
        hint={`Image Studio’s own OpenAI spend, ${o.credit.enabled ? 'per credit period (renewal to renewal)' : 'per calendar month'}. Warns at ${levels}%.`}
        value={o.budget}
        onSave={(budget) => save(withOpenAI(spending, { budget }))}
      />
    </div>
  )
}

export function WarnAtField({ spending, save }: { spending: SpendingSettings; save: Save }) {
  const [text, setText] = useState(spending.warnAt.join(', '))
  const parse = (t: string): number[] | null => {
    const ns = t
      .split(/[,\s%]+/)
      .filter(Boolean)
      .map(Number)
    return ns.length <= 3 && ns.every((n) => Number.isInteger(n) && n >= 1 && n <= 100)
      ? ns.sort((a, b) => a - b)
      : null
  }
  const v = parse(text)
  return (
    <Row
      label="Warn at"
      hint="Budget shares (%) that show a warning with the estimate (and a toast once per budget period)."
    >
      <span className="flex items-center gap-1.5">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => v && v.join() !== spending.warnAt.join() && save({ warnAt: v })}
          aria-label="Warn at"
          aria-invalid={!v}
          className="h-8 w-[110px] text-right tabular-nums"
        />
        <span className="text-[13px] text-muted-foreground">%</span>
      </span>
    </Row>
  )
}

export function TimeZoneField({ spending, save }: { spending: SpendingSettings; save: Save }) {
  const pc = systemTimeZone()
  const [text, setText] = useState(spending.timeZone ?? '')
  const ok = (tz: string): boolean => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz })
      return true
    } catch {
      return false
    }
  }
  const t = text.trim()
  const bad = !!t && !ok(t)
  return (
    <Row
      label="Time zone"
      hint={`Days, months, renewals and the daily cap follow it. Empty: this PC’s (${pc}).`}
    >
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (bad) return
          const next = t || null
          if (next !== spending.timeZone) save({ timeZone: next })
        }}
        placeholder={pc}
        aria-label="Time zone"
        aria-invalid={bad}
        className="h-8 w-[200px]"
      />
    </Row>
  )
}

export function CostsProjectField({ spending, save }: { spending: SpendingSettings; save: Save }) {
  const cur = providerSpending(spending, 'openai').costsProjectId
  const [text, setText] = useState(cur ?? '')
  const t = text.trim()
  const bad = !!t && !/^proj_[A-Za-z0-9_-]{1,100}$/.test(t)
  return (
    <Row
      label="OpenAI project for Image Studio (optional)"
      hint="If you made a separate OpenAI project (and key) for this app, enter its id (proj_…): with an Admin key, Billing shows OpenAI’s exact number for Image Studio next to its own record."
    >
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (bad) return
          const next = t || null
          if (next !== cur) save(withOpenAI(spending, { costsProjectId: next }))
        }}
        placeholder="proj_…"
        aria-label="OpenAI project id"
        aria-invalid={bad}
        className="h-8 w-[220px] font-mono text-[12px]"
      />
    </Row>
  )
}
