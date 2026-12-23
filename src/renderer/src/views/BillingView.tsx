// The Billing page (Phase 5): each credit (remaining, spent this period,
// burn rate, lasts until renewal?), "Match my balance", OpenAI's Costs API
// numbers when there's an Admin key, the budgets with their 75% / 90% marks,
// this month by day and the last 12 months, per provider and per kind, and
// the projects and chats that spent most. Plain bars, no chart library.

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { RefreshCw, Settings as SettingsIcon, Wallet } from 'lucide-react'
import type { BillingSummary, PendingCheck } from '@shared/api'
import { formatRelative, formatUsd } from '@shared/format'
import { balanceStale } from '@shared/billing'
import { api, errorMessage } from '@/lib/api'
import { loadBillingAlert, openProject, openSession, useApp } from '@/lib/store'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { ConfirmDialog } from '@/components/ConfirmDialog'

const usd = (n: number): string => formatUsd(n)

function dateIn(t: number, tz: string): string {
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz })
}

function Card({
  title,
  children,
  actions
}: {
  title: string
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-4 shadow-card" aria-label={title}>
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </div>
      {children}
    </section>
  )
}

/** A bar: used share, the limit's warning marks, and over the limit in red. */
function Bar({ used, limit, marks = [] }: { used: number; limit: number; marks?: number[] }) {
  const share = limit > 0 ? used / limit : 0
  return (
    <div className="relative h-2 overflow-hidden rounded-full bg-secondary" aria-hidden>
      <div
        className={cn(
          'h-full rounded-full',
          share > 1 ? 'bg-destructive' : share >= 0.9 ? 'bg-warning' : 'bg-primary'
        )}
        style={{ width: `${Math.min(100, share * 100)}%` }}
      />
      {marks.map((m) => (
        <span
          key={m}
          className="absolute top-0 h-full w-px bg-foreground/30"
          style={{ left: `${m}%` }}
        />
      ))}
    </div>
  )
}

function MatchDialog({
  open,
  onOpenChange,
  current,
  onDone
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  current: number | null
  onDone: () => void
}) {
  const [text, setText] = useState(current !== null ? current.toFixed(2) : '')
  const [busy, setBusy] = useState(false)
  const value = Number(text.replace(/[$,\s]/g, ''))
  const ok = text.trim() !== '' && Number.isFinite(value) && value >= 0 && value <= 1_000_000
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm" data-match-balance>
        <DialogHeader
          title="Match my balance"
          description="Enter the credit balance OpenAI’s billing page shows now. Image Studio counts from it until the credit renews. No Admin key needed."
        />
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!ok || busy) return
            setBusy(true)
            api.matchBalance(value).then(
              () => {
                setBusy(false)
                onOpenChange(false)
                toast.success('Balance matched')
                onDone()
              },
              (err: unknown) => {
                setBusy(false)
                toast.error('Not saved', { description: errorMessage(err) })
              }
            )
          }}
        >
          <div className="px-5 py-3">
            <label className="block text-[13px]">
              <span className="mb-1 block font-medium">Balance now (USD)</span>
              <Input
                value={text}
                onChange={(e) => setText(e.target.value)}
                inputMode="decimal"
                placeholder="e.g. 34.91"
                aria-label="Balance now"
                autoFocus
              />
            </label>
            <button
              type="button"
              className="mt-2 text-2xs text-primary hover:underline"
              onClick={() =>
                void api.openExternal(
                  'https://platform.openai.com/settings/organization/billing/overview'
                )
              }
            >
              Open OpenAI’s billing page
            </button>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ok || busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Replies you stopped that are still checked at OpenAI at every start (a
 * cancel it never confirmed, or images it finished that aren't saved yet).
 * After 7 days one can be marked resolved: no more checks, record kept.
 */
function PendingChecks({
  items,
  tz,
  onDone
}: {
  items: PendingCheck[]
  tz: string
  onDone: () => void
}) {
  const [asking, setAsking] = useState<PendingCheck | null>(null)
  if (!items.length) return null
  return (
    <Card title="Still being checked">
      <p className="mb-2 text-[12.5px] text-muted-foreground">
        Replies you stopped that OpenAI hasn’t confirmed as ended (or whose images aren’t saved
        yet). They’re checked again at every start. What each held counts only on the day it was
        sent.
      </p>
      <ul className="space-y-1.5 text-[13px]" data-pending-checks>
        {items.map((c) => (
          <li key={c.jobId} className="flex items-center gap-2" data-pending-check={c.jobId}>
            <span className="w-14 shrink-0 text-muted-foreground">{dateIn(c.at, tz)}</span>
            {c.gone ? (
              <span className="truncate text-muted-foreground">{c.sessionTitle}</span>
            ) : (
              <button
                type="button"
                className="truncate hover:underline"
                onClick={() => openSession(c.sessionId)}
              >
                {c.sessionTitle}
              </button>
            )}
            <span className="shrink-0 text-2xs text-muted-foreground">
              {c.why === 'cancel' ? 'Stop not confirmed' : 'Images not saved yet'}
              {c.heldUsd > 0 ? ` · held ${usd(c.heldUsd)} on ${dateIn(c.at, tz)}` : ''}
            </span>
            <span className="ml-auto shrink-0">
              {c.canResolve ? (
                <Button size="xs" variant="outline" onClick={() => setAsking(c)}>
                  Mark as resolved
                </Button>
              ) : (
                <span className="text-2xs text-muted-foreground" data-pending-wait>
                  Can be resolved after 7 days
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={!!asking}
        onOpenChange={(o) => !o && setAsking(null)}
        title="Mark as resolved?"
        description={
          asking
            ? `Image Studio stops checking this reply at OpenAI: no more read-backs or cancels${
                asking.why === 'images' ? ', and its unsaved images aren’t fetched' : ''
              }. Its record is kept, and what it held still counts only on ${dateIn(asking.at, tz)}. If OpenAI charged for it, that shows on your OpenAI bill.`
            : undefined
        }
        confirmLabel="Mark as resolved"
        onConfirm={async () => {
          if (!asking) return
          await api.resolvePendingCheck(asking.jobId).then(
            () => toast.success('Marked as resolved'),
            (e: unknown) =>
              toast.error('Couldn’t mark it resolved', { description: errorMessage(e) })
          )
          onDone()
        }}
      />
    </Card>
  )
}

export function BillingView() {
  const set = useApp((s) => s.set)
  const keys = useApp((s) => s.keys)
  const [sum, setSum] = useState<BillingSummary | null>(null)
  const [pending, setPending] = useState<PendingCheck[]>([])
  const [matching, setMatching] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const load = useCallback(() => {
    void api.billingSummary().then(
      (s) => {
        setSum(s)
        // The sidebar's dot follows what the page shows (OpenAI's numbers may be newer).
        void loadBillingAlert()
      },
      (e: unknown) => toast.error('Couldn’t load billing', { description: errorMessage(e) })
    )
    void api.pendingChecks().then(setPending, () => undefined)
  }, [])
  const refresh = useCallback(() => {
    setRefreshing(true)
    void api
      .refreshCosts()
      .then((s) => {
        if (s.error) toast.error(s.error.title, { description: s.error.message })
      })
      .finally(() => {
        setRefreshing(false)
        load()
      })
  }, [load])
  const admin = !!keys?.admin
  useEffect(() => {
    load()
    // OpenAI's numbers when you open the page (with an Admin key; quietly).
    if (admin) void api.refreshCosts().then(load, () => undefined)
  }, [load, admin])

  const toSettings = (): void => set({ view: 'settings', settingsSection: 'billing.credit' })
  if (!sum) return <main aria-label="Billing" className="h-full bg-background" aria-busy="true" />
  const tz = sum.timeZone
  const openai = sum.credits.find((c) => c.provider === 'openai')
  const maxDay = Math.max(0.01, ...sum.days.map((d) => d.usd))
  const maxMonth = Math.max(0.01, ...sum.months.map((m) => m.usd))
  const costs = sum.costs
  return (
    <main aria-label="Billing" className="flex h-full flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-y-auto" data-nav-scroll="main">
        <div className="mx-auto max-w-4xl space-y-4 px-8 py-6">
          <div className="flex items-center gap-3">
            <Wallet className="size-5 text-muted-foreground" />
            <h1 className="text-xl font-semibold tracking-[-0.01em]">Billing</h1>
            <span className="text-2xs text-muted-foreground">
              Days and months in {tz}. Costs are worked out from each provider’s price table.
            </span>
            <Button size="sm" variant="ghost" className="ml-auto" onClick={toSettings}>
              <SettingsIcon /> Billing settings
            </Button>
          </div>

          {openai ? (
            <Card
              title="OpenAI monthly API credit"
              actions={
                <>
                  {costs?.available && (
                    <Button size="xs" variant="ghost" onClick={refresh} disabled={refreshing}>
                      <RefreshCw className={cn(refreshing && 'animate-spin')} /> Refresh
                    </Button>
                  )}
                  <Button size="xs" variant="secondary" onClick={() => setMatching(true)}>
                    Match my balance…
                  </Button>
                </>
              }
            >
              <div data-credit="openai">
                <div className="flex items-baseline gap-2">
                  <span
                    className={cn(
                      'text-2xl font-semibold tabular-nums',
                      openai.state.remaining < 0 && 'text-destructive'
                    )}
                    data-credit-remaining
                  >
                    {openai.state.remaining < 0
                      ? `Over by ${usd(-openai.state.remaining)}`
                      : usd(openai.state.remaining)}
                  </span>
                  <span className="text-[13px] text-muted-foreground">
                    left of {usd(openai.state.startedWith)}
                    {openai.state.fromBalance ? ' (from the balance you entered)' : ''}
                  </span>
                </div>
                <div className="mt-2">
                  <Bar
                    used={openai.state.startedWith - Math.max(0, openai.state.remaining)}
                    limit={openai.state.startedWith}
                  />
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-4">
                  <div>
                    <div className="text-2xs text-muted-foreground">Spent this period</div>
                    <div className="tabular-nums">{usd(openai.state.spent)}</div>
                  </div>
                  <div>
                    <div className="text-2xs text-muted-foreground">Burn rate</div>
                    <div className="tabular-nums">{usd(openai.state.burnPerDay)}/day</div>
                  </div>
                  <div>
                    <div className="text-2xs text-muted-foreground">Renews</div>
                    <div>{dateIn(openai.state.period.end, tz)}</div>
                  </div>
                  <div data-credit-lasts={openai.state.lasts ? 'yes' : 'no'}>
                    <div className="text-2xs text-muted-foreground">Lasts until renewal?</div>
                    <div className={cn(!openai.state.lasts && 'text-warning')}>
                      {openai.state.lasts
                        ? 'Yes, at this rate'
                        : `No: runs out about ${dateIn(openai.state.runsOutAt ?? sum.now, tz)}`}
                    </div>
                  </div>
                </div>
                <p className="mt-3 text-2xs text-muted-foreground" data-credit-source>
                  {openai.state.source === 'outside'
                    ? `Spend from OpenAI’s Costs API (all apps and keys in your organization)${costs?.org ? `, read ${formatRelative(costs.org.fetchedAt)}` : ''}, plus what Image Studio spent since. OpenAI’s numbers can lag by hours.`
                    : 'Spend from Image Studio’s own record: other apps using your organization’s credit aren’t counted. Add an Admin key (Settings → Providers & accounts) for OpenAI’s own numbers, or use Match my balance now and then.'}
                  {openai.credit.paidFallback
                    ? ' Past the credit, requests are billed to your card (paid credits or auto-recharge).'
                    : ' When the credit is used up, OpenAI refuses requests until it renews.'}
                </p>
                {openai.state.uncertainUsd ? (
                  <p className="mt-1 text-2xs text-warning" data-credit-uncertain>
                    Includes {usd(openai.state.uncertainUsd)} other apps spent on the day of the
                    renewal (or of your matched balance): OpenAI reports whole UTC days and can
                    report a charge late, so some of it may be from before. Match my balance makes
                    it exact.
                  </p>
                ) : null}
                {costs?.error && (
                  <p className="mt-1 text-2xs text-warning">
                    Couldn’t read OpenAI’s costs: {costs.error.message}
                  </p>
                )}
              </div>
            </Card>
          ) : (
            <Card title="OpenAI monthly API credit">
              <p className="text-[13px] text-muted-foreground">
                Enter your plan’s monthly API credit (amount and renewal day) to see what’s left,
                your burn rate and whether it lasts until it renews.
              </p>
              <Button size="sm" className="mt-3" onClick={toSettings}>
                Set up the credit
              </Button>
            </Card>
          )}

          {sum.credits
            .filter((c) => c.provider !== 'openai')
            .map((c) => (
              <Card
                key={c.provider}
                title={
                  c.provider === 'google'
                    ? 'Google AI Pro monthly credit'
                    : c.provider === 'anthropic'
                      ? 'Anthropic monthly API credit'
                      : `${c.label} credit`
                }
                actions={
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() =>
                      set({
                        view: 'settings',
                        settingsSection:
                          c.provider === 'google'
                            ? 'billing.google-credit'
                            : c.provider === 'anthropic'
                              ? 'billing.anthropic-credit'
                              : 'billing.credit'
                      })
                    }
                  >
                    Update the balance…
                  </Button>
                }
              >
                <div data-credit={c.provider}>
                  <div className="flex items-baseline gap-2">
                    <span
                      className={cn(
                        'text-2xl font-semibold tabular-nums',
                        c.state.remaining < 0 && 'text-destructive'
                      )}
                      data-credit-remaining
                    >
                      {c.state.remaining < 0
                        ? `Over by ${usd(-c.state.remaining)}`
                        : usd(c.state.remaining)}
                    </span>
                    <span className="text-[13px] text-muted-foreground">
                      left
                      {c.credit.rollsOver
                        ? ' (unused credit carries over)'
                        : ` of ${usd(c.state.startedWith)}`}
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-3">
                    <div>
                      <div className="text-2xs text-muted-foreground">Spent this period</div>
                      <div className="tabular-nums">{usd(c.state.spent)}</div>
                    </div>
                    <div>
                      <div className="text-2xs text-muted-foreground">Burn rate</div>
                      <div className="tabular-nums">{usd(c.state.burnPerDay)}/day</div>
                    </div>
                    <div>
                      <div className="text-2xs text-muted-foreground">
                        {c.credit.rollsOver ? 'Next grant' : 'Renews'}
                      </div>
                      <div>
                        {dateIn(c.state.period.end, tz)}
                        {c.credit.rollsOver ? ` (+${usd(c.credit.monthlyUsd)})` : ''}
                      </div>
                    </div>
                  </div>
                  {balanceStale(c.credit, sum.now, tz) && (
                    <p className="mt-2 text-2xs text-warning" data-credit-stale>
                      The balance you entered is from before the last renewal, so it no longer
                      counts (Google doesn’t say how old the grants in it are, and a grant lasts 12
                      months). Enter what AI Studio’s Billing page shows now.
                    </p>
                  )}
                  <p className="mt-3 text-2xs text-muted-foreground" data-credit-source>
                    Spend from Image Studio’s own record: other apps using the same credit aren’t
                    counted, and {c.label} has no API for the balance, so enter what its billing
                    page shows now and then.
                    {c.credit.paidFallback
                      ? ' Past the credit, requests are billed to your card.'
                      : ` When the credit is used up, ${c.label} refuses requests.`}
                  </p>
                </div>
              </Card>
            ))}

          {sum.budgets.length > 0 && (
            <Card title="Budgets">
              <ul className="space-y-3" data-budgets>
                {sum.budgets.map((b) => {
                  const used = b.spentUsd + b.reservedUsd
                  return (
                    <li key={b.scope} data-budget={b.scope}>
                      <div className="mb-1 flex items-baseline gap-2 text-[13px]">
                        <span className="font-medium">
                          {b.scope === 'overall' ? 'All providers' : b.label}
                        </span>
                        <span className="text-2xs text-muted-foreground">
                          {dateIn(b.range.start, tz)} – {dateIn(b.range.end - 1, tz)}
                          {b.hardStop ? ' · hard stop' : ''}
                        </span>
                        <span className="ml-auto tabular-nums">
                          {usd(used)} of {usd(b.limitUsd)}
                        </span>
                      </div>
                      <Bar used={used} limit={b.limitUsd} marks={sum.warnAt} />
                    </li>
                  )
                })}
              </ul>
            </Card>
          )}

          {sum.projectReported !== null && (
            <Card title="Image Studio’s OpenAI project">
              <p className="text-[13px] text-muted-foreground" data-project-reported>
                Since {dateIn(sum.projectSince ?? sum.month.start, 'UTC')} (UTC days): OpenAI
                reports {usd(sum.projectReported)}; Image Studio’s own record:{' '}
                {usd(sum.projectLocal ?? 0)}. Budgets use Image Studio’s own record.
              </p>
            </Card>
          )}

          <Card title={`This month: ${usd(sum.totals.month)}`}>
            <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-[12.5px]" data-month-totals>
              <span>Today: {usd(sum.totals.today)}</span>
              {(sum.totals.todayVideo?.spent ?? 0) + (sum.totals.todayVideo?.reserved ?? 0) > 0 && (
                <span data-today-video>
                  Video today: {usd(sum.totals.todayVideo!.spent)}
                  {sum.totals.todayVideo!.reserved > 0
                    ? ` (+${usd(sum.totals.todayVideo!.reserved)} held for clips under way)`
                    : ''}
                </span>
              )}
              {Object.entries(sum.totals.byProvider).map(([p, v]) => (
                <span key={p}>
                  {`${sum.credits.find((c) => c.provider === p)?.label ?? (p === 'openai' ? 'OpenAI' : p === 'google' ? 'Google Gemini' : p)}: ${usd(v)}`}
                </span>
              ))}
              {Object.entries(sum.totals.unpriced ?? {}).map(([p, n]) => (
                <span key={`unpriced:${p}`} className="text-warning" data-unpriced={p}>
                  {`${sum.credits.find((c) => c.provider === p)?.label ?? (p === 'openai' ? 'OpenAI' : p === 'google' ? 'Google Gemini' : p)}: ${n} ${n === 1 ? 'request' : 'requests'} with no price set (not counted)`}
                </span>
              ))}
              <span className="text-muted-foreground">
                Chat {usd(sum.totals.byCategory.chat)} · Images {usd(sum.totals.byCategory.image)} ·
                Video {usd(sum.totals.byCategory.video)}
                {sum.totals.byCategory.unsplit > 0
                  ? ` · not split (before 0.5.0) ${usd(sum.totals.byCategory.unsplit)}`
                  : ''}
              </span>
            </div>
            <div className="flex h-28 items-end gap-0.5" data-days aria-label="Spend by day">
              {sum.days.map((d) => (
                <div
                  key={d.day}
                  title={`${d.day}: ${usd(d.usd)}`}
                  className="flex-1 rounded-t bg-primary/70"
                  style={{ height: `${Math.max(d.usd > 0 ? 3 : 1, (d.usd / maxDay) * 100)}%` }}
                />
              ))}
            </div>
          </Card>

          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Projects this month">
              {sum.topProjects.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">Nothing spent yet this month.</p>
              ) : (
                <ul className="space-y-1 text-[13px]" data-top-projects>
                  {sum.topProjects.map((p) => (
                    <li key={p.id ?? 'none'} className="flex items-center gap-2">
                      {p.id ? (
                        <button
                          type="button"
                          className="truncate hover:underline"
                          onClick={() => openProject(p.id!)}
                        >
                          {p.name}
                        </button>
                      ) : (
                        <span className="truncate text-muted-foreground">{p.name}</span>
                      )}
                      <span className="ml-auto tabular-nums">{usd(p.usd)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Chats this month">
              {sum.topSessions.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">Nothing spent yet this month.</p>
              ) : (
                <ul className="space-y-1 text-[13px]" data-top-chats>
                  {sum.topSessions.map((s) => (
                    <li key={s.id} className="flex items-center gap-2">
                      {s.gone ? (
                        <span className="truncate text-muted-foreground">{s.title}</span>
                      ) : (
                        <button
                          type="button"
                          className="truncate hover:underline"
                          onClick={() => openSession(s.id)}
                        >
                          {s.title}
                        </button>
                      )}
                      <span className="ml-auto tabular-nums">{usd(s.usd)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          {sum.batchJobs.length > 0 && (
            <Card title="Batch jobs this month">
              <ul className="space-y-1 text-[13px]" data-batch-jobs>
                {sum.batchJobs.map((j) => (
                  <li key={j.id} className="flex items-center gap-2" data-batch-job={j.id}>
                    <span
                      className={cn('truncate', j.state !== 'shown' && 'text-muted-foreground')}
                    >
                      {j.name}
                      {j.state === 'trashed' && ' (in the Trash)'}
                      {j.state === 'removed' && ' (removed)'}
                    </span>
                    <span className="ml-auto tabular-nums">{usd(j.usd)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <PendingChecks items={pending} tz={tz} onDone={load} />

          <Card title="The last 12 months">
            <ul className="space-y-1 text-[12.5px]" data-months>
              {sum.months.map((m) => (
                <li key={m.month} className="flex items-center gap-3">
                  <span className="w-16 shrink-0 text-muted-foreground">{m.month}</span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-secondary">
                    <div
                      className="h-full rounded-full bg-primary/70"
                      style={{ width: `${(m.usd / maxMonth) * 100}%` }}
                    />
                  </div>
                  <span className="w-16 shrink-0 text-right tabular-nums">{usd(m.usd)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
      <MatchDialog
        key={matching ? 'open' : 'closed'}
        open={matching}
        onOpenChange={setMatching}
        current={openai ? Math.max(0, openai.state.remaining) : null}
        onDone={load}
      />
    </main>
  )
}
