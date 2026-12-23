// Settings → Billing & budget (Phase 5; per provider from Phase 9a): each
// provider's credit (amount, renewal day, the balance you entered, what's
// billed past it, what it covers, whether it carries over), the budgets
// (overall and per provider, each with a hard stop), the warning levels, the
// time zone, and Image Studio's own OpenAI project for the Costs API.

import { useState } from 'react'
import type { BudgetLimit, CreditSettings, SpendingSettings } from '@shared/types'
import { DEFAULT_CREDIT, DEFAULT_PROVIDER_SPENDING, providerSpending } from '@shared/types'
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

function withProvider(
  s: SpendingSettings,
  provider: string,
  patch: Partial<typeof DEFAULT_PROVIDER_SPENDING>
): Partial<SpendingSettings> {
  const cur = providerSpending(s, provider)
  return { providers: { ...s.providers, [provider]: { ...cur, ...patch } } }
}

/** What each provider's credit is, in its own words (and a new one's starting values). */
interface CreditCopy {
  label: string
  hint: string
  renews: string
  balance: string
  fallback: string
  fallbackHint: string
  covers: string
  /** The credit's values when you first turn it on. */
  start?: Partial<CreditSettings>
  /** Show "Unused credit carries over" (OpenAI's never does). */
  rollover: boolean
}

const COPY: Record<string, CreditCopy> = {
  openai: {
    label: 'OpenAI monthly API credit',
    hint: 'The API credit that comes with your ChatGPT plan, for the linked API organization: e.g. $100 a month on Pro. It renews each billing period and doesn’t roll over; the first period may be prorated (enter its balance below).',
    renews: 'The day of the month your ChatGPT plan renews',
    balance: 'What OpenAI’s billing page shows now (e.g. the prorated first period).',
    fallback: 'I have paid credits or auto-recharge',
    fallbackHint:
      'On: past the free credit, OpenAI uses your paid credits (billed to your card), and the app asks before anything goes past it. Off: OpenAI refuses requests once the credit is used up.',
    covers:
      'OpenAI: all paid API usage in the linked organization (Responses API, Images API, built-in tools…; not Codex through API keys). Untick a kind of spend it doesn’t cover for you.',
    rollover: false
  },
  google: {
    label: 'Google AI Pro monthly credit',
    hint: 'Google AI Pro includes $10 a month of Google Developer Program credit for the Gemini API, claimed in Google AI Studio for a paid key. Each month’s grant lasts 12 months, so what’s left carries over. Google has no API for the balance: enter what AI Studio’s Billing page shows.',
    renews: 'The day of the month the new grant arrives',
    balance: 'Your promotional credit left, as AI Studio’s Billing page shows it.',
    fallback: 'Past the credit, use my Prepay balance',
    fallbackHint:
      'On (Google’s paid tier needs a Prepay balance): past the free credit, requests draw on your Prepay balance, billed to your card, and the app asks before anything goes past it. Credits pause while the Prepay balance is $0.',
    covers:
      'Google: Gemini API usage with a paid key (chat and images). Untick a kind of spend it doesn’t cover for you.',
    start: { monthlyUsd: 10, rollsOver: true, paidFallback: true },
    rollover: true
  },
  anthropic: {
    label: 'Anthropic monthly API credit',
    hint: 'The Claude API credit that comes with a Claude Max ($100 a month), Ultra ($200) or Team plan, once you’ve claimed it on claude.ai (Settings → Billing) for your Claude Console organization. It renews each billing cycle and doesn’t roll over. Anthropic has no API for the balance: enter what the Console’s Billing page shows.',
    renews: 'The day of the month your Claude plan renews',
    balance: 'Your credit left, as the Claude Console’s Billing page shows it.',
    fallback: 'I have bought credits or auto-reload',
    fallbackHint:
      'On: past the free credit, Anthropic uses the credits you bought (billed to your card), and the app asks before anything goes past it. Off: Anthropic refuses requests once the credit is used up.',
    covers:
      'Anthropic: all Claude API usage in the linked organization (other apps’ too, so match the balance now and then; not Claude Code). Untick a kind of spend it doesn’t cover for you.',
    start: { monthlyUsd: 100, rollsOver: false, paidFallback: false },
    rollover: false
  }
}

const copyOf = (provider: string, label: string): CreditCopy =>
  COPY[provider] ?? {
    label: `${label} credit`,
    hint: `A prepaid ${label} credit, if you have one. Anything it doesn’t cover is billed to your card.`,
    renews: 'The day of the month it renews',
    balance: `What ${label} shows as your balance now.`,
    fallback: 'Past the credit, bill my card',
    fallbackHint:
      'On: past the credit, requests go on and are billed to your card (the app asks first).',
    covers: 'Untick a kind of spend it doesn’t cover for you.',
    rollover: true
  }

export function CreditFields({
  spending,
  save,
  provider = 'openai',
  label = 'OpenAI'
}: {
  spending: SpendingSettings
  save: Save
  provider?: string
  label?: string
}) {
  const copy = copyOf(provider, label)
  const saved = spending.providers[provider]
  // A provider not set up yet starts from its own values (Google: $10, carries over).
  const c: CreditSettings = saved ? saved.credit : { ...DEFAULT_CREDIT, ...copy.start }
  const put = (patch: Partial<CreditSettings>): void =>
    save(withProvider(spending, provider, { credit: { ...c, ...patch } }))
  const tz = spending.timeZone ?? systemTimeZone()
  const name = (s: string): string => (provider === 'openai' ? s : `${label}: ${s}`)
  const counts = c.rollsOver ? ', adding each month’s grant' : ' until the credit renews'
  return (
    <div
      className="space-y-1"
      {...(provider === 'openai'
        ? { 'data-credit-settings': '' }
        : { 'data-provider-credit': provider })}
    >
      <Row label={copy.label} hint={copy.hint}>
        <div className="flex items-center gap-2">
          <Usd
            key={`m${c.monthlyUsd}`}
            value={c.monthlyUsd}
            label={name('Monthly credit')}
            disabled={!c.enabled}
            onSave={(monthlyUsd) => put({ monthlyUsd })}
          />
          <Switch
            checked={c.enabled}
            onCheckedChange={(enabled) => put({ enabled })}
            aria-label={
              provider === 'openai' ? 'Track the monthly API credit' : `Track the ${label} credit`
            }
          />
        </div>
      </Row>
      <Row
        label="Renews on day"
        hint={`${copy.renews} (at midnight, ${tz}). A short month renews on its last day.`}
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
          aria-label={name('Renewal day')}
          disabled={!c.enabled}
          className="h-8 w-[64px] text-right tabular-nums"
        />
      </Row>
      <Row
        label="Balance now"
        hint={
          c.balance
            ? `You entered ${formatUsd(c.balance.usd)} on ${new Date(c.balance.at).toLocaleString('en-US', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' })}. Image Studio counts from it${counts} (Billing → Match my balance updates it).`
            : `${copy.balance} Image Studio counts from it${counts}.`
        }
      >
        <Usd
          key={`b${c.balance?.at ?? 0}`}
          value={c.balance?.usd ?? 0}
          label={name('Balance now')}
          disabled={!c.enabled}
          onSave={(usd) => put({ balance: { usd, at: Date.now() } })}
        />
      </Row>
      {copy.rollover && (
        <Row
          label="Unused credit carries over"
          hint="On: each month’s grant is added and lasts 12 months. Google doesn’t say how old the grants in your balance are, so the balance you enter counts until the next renewal: enter it again then (Billing → Update the balance). Off: it starts again at the monthly amount each renewal."
        >
          <Switch
            checked={c.rollsOver}
            onCheckedChange={(rollsOver) => put({ rollsOver })}
            aria-label={name('Unused credit carries over')}
            disabled={!c.enabled}
          />
        </Row>
      )}
      <Row label={copy.fallback} hint={copy.fallbackHint}>
        <Switch
          checked={c.paidFallback}
          onCheckedChange={(paidFallback) => put({ paidFallback })}
          aria-label={name(copy.fallback)}
          disabled={!c.enabled}
        />
      </Row>
      <Row label="What the credit covers" hint={copy.covers}>
        <div className="flex items-center gap-3 text-[13px]">
          {(['chat', 'image', 'video'] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5">
              <Checkbox
                checked={c.covers[k]}
                onCheckedChange={(v) => put({ covers: { ...c.covers, [k]: v === true } })}
                disabled={!c.enabled}
                aria-label={name(`Covers ${k}`)}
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
  onSave,
  always = false
}: {
  label: string
  hint: string
  value: BudgetLimit
  onSave: (v: BudgetLimit) => void
  /** Always on and always a hard stop (the batch budget): only its amount changes. */
  always?: boolean
}) {
  const on = always || value.enabled
  return (
    <Row label={label} hint={hint}>
      <div className="flex items-center gap-3">
        <Usd
          key={`${value.usd}`}
          value={value.usd}
          min={0.01}
          label={`${label} amount`}
          disabled={!on}
          onSave={(usd) => onSave({ ...value, usd })}
        />
        {!always && (
          <label className="flex items-center gap-1.5 text-[12.5px]">
            <Checkbox
              checked={value.hardStop}
              onCheckedChange={(v) => onSave({ ...value, hardStop: v === true })}
              disabled={!value.enabled}
              aria-label={`${label}: hard stop`}
            />
            Hard stop
          </label>
        )}
        {!always && (
          <Switch
            checked={value.enabled}
            onCheckedChange={(enabled) => onSave({ ...value, enabled })}
            aria-label={label}
          />
        )}
      </div>
    </Row>
  )
}

export function BudgetFields({
  spending,
  save,
  providers = [{ id: 'openai', label: 'OpenAI' }]
}: {
  spending: SpendingSettings
  save: Save
  /** The providers to show a budget for (those with a key). */
  providers?: { id: string; label: string }[]
}) {
  const levels = spending.warnAt.join('% and ')
  return (
    <div className="space-y-1" data-budget-settings>
      <BudgetRow
        label="Monthly budget, all providers"
        hint={`Per calendar month. Warns at ${levels}%. Hard stop: anything that would go over waits for “Send anyway” on this PC (the phone can’t send past it).`}
        value={spending.overall}
        onSave={(overall) => save({ overall })}
      />
      {providers.map((p) => {
        const o = providerSpending(spending, p.id)
        return (
          <BudgetRow
            key={p.id}
            label={`${p.label} budget`}
            hint={`Image Studio’s own ${p.label} spend, ${o.credit.enabled ? 'per credit period (renewal to renewal)' : 'per calendar month'}. Warns at ${levels}%.`}
            value={o.budget}
            onSave={(budget) => save(withProvider(spending, p.id, { budget }))}
          />
        )
      })}
      {spending.video && (
        <div data-video-budget>
          <BudgetRow
            label="Video budget"
            hint={`Video from every provider, per calendar month, on top of the budgets above. Every video asks first, and its hard stop counts the most a clip can cost. Video isn’t counted or stopped by the daily cap. Warns at ${levels}%.`}
            value={spending.video}
            onSave={(video) => save({ video })}
          />
        </div>
      )}
    </div>
  )
}

/** Settings → Batch (Phase 15): the batch budget. */
export function BatchBudgetField({ spending, save }: { spending: SpendingSettings; save: Save }) {
  const levels = spending.warnAt.join('% and ')
  return (
    <div data-batch-budget>
      <BudgetRow
        label="Batch budget"
        hint={`Batch chunks, per calendar month, on top of the OpenAI and overall budgets (they count it too). The daily cap never counts or stops a batch. Always on and always a hard stop (only the amount changes): a chunk that would go over it isn’t sent (no Send anyway); raise the budget first. Warns at ${levels}%.`}
        value={spending.batch}
        onSave={(batch) => save({ batch: { ...batch, enabled: true, hardStop: true } })}
        always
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
          if (next !== cur) save(withProvider(spending, 'openai', { costsProjectId: next }))
        }}
        placeholder="proj_…"
        aria-label="OpenAI project id"
        aria-invalid={bad}
        className="h-8 w-[220px] font-mono text-[12px]"
      />
    </Row>
  )
}
