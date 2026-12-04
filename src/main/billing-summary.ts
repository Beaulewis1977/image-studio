// The Billing page's numbers (Phase 5), from the app's own spend record
// (db/spend.ndjson), in your time zone: this month by day, the last 12
// months, per provider and per kind (chat, image, video), the projects and
// chats that spent most this month, each credit (remaining, burn rate,
// lasts until renewal?) and each budget. OpenAI's Costs API numbers come
// along when there are some (org-wide for the credit; Image Studio's own
// project, when set, next to the app's own record).

import type { BillingSummary } from '@shared/api'
import { budgetRange, dayKey, monthKey, monthRange, startOfDay, wallClock } from '@shared/billing'
import type { Project, Session } from '@shared/entities'
import { providerSpending, type SpendingSettings } from '@shared/types'
import { providerLabel, type SpendLedger } from './chat/spend'
import type { CostsReader } from './ipc'

export function billingSummary(o: {
  ledger: SpendLedger
  spending: SpendingSettings
  sessions: readonly Session[]
  projects: readonly Project[]
  costs: CostsReader | null
  now: number
  /** Batch jobs (Phase 15): their spend is shown as "Batch: <job name>", never as a chat. */
  batchJobs?: readonly { id: string; name: string }[]
}): BillingSummary {
  const { ledger, now } = o
  const tz = ledger.timeZone()
  const month = monthRange(now, tz)
  const rows = ledger.rowsIn(month)
  const byProvider: Record<string, number> = {}
  const byCategory = { chat: 0, image: 0, video: 0, unsplit: 0 }
  const perDay = new Map<string, number>()
  const perSession = new Map<string, number>()
  for (const r of rows) {
    for (const [p, v] of Object.entries(r.byProvider ?? {}))
      byProvider[p] = (byProvider[p] ?? 0) + v
    if (r.byCategory) {
      byCategory.chat += r.byCategory.chat ?? 0
      byCategory.image += r.byCategory.image ?? 0
      byCategory.video += r.byCategory.video ?? 0
    } else byCategory.unsplit += r.usd
    const d = dayKey(r.at, tz)
    perDay.set(d, (perDay.get(d) ?? 0) + r.usd)
    perSession.set(r.sessionId, (perSession.get(r.sessionId) ?? 0) + r.usd)
  }
  // Every day of the month so far (days with no spend too).
  const w = wallClock(now, tz)
  const days: { day: string; usd: number }[] = []
  for (let d = 1; d <= w.d; d++) {
    const key = dayKey(startOfDay(w.y, w.m, d, tz), tz)
    days.push({ day: key, usd: perDay.get(key) ?? 0 })
  }
  // The last 12 months.
  const months: { month: string; usd: number }[] = []
  for (let i = 11; i >= 0; i--) {
    const start = startOfDay(w.y, w.m - i, 1, tz)
    const r = monthRange(start, tz)
    months.push({ month: monthKey(start, tz), usd: ledger.spentIn(r) })
  }
  const sessions = new Map(o.sessions.map((s) => [s.id, s]))
  const projects = new Map(o.projects.map((p) => [p.id, p]))
  const batchJobs = new Map((o.batchJobs ?? []).map((j) => [`batch:${j.id}`, j.name]))
  const topSessions = [...perSession.entries()]
    .map(([id, usd]) => {
      const s = sessions.get(id)
      // A batch job's spend (its rows are marked batch:<job id>): not a chat.
      if (!s && id.startsWith('batch:'))
        return {
          id,
          title: `Batch: ${batchJobs.get(id) ?? 'a job that’s gone'}`,
          projectId: null,
          usd,
          gone: true
        }
      return {
        id,
        title: s?.title ?? 'A chat in the Trash',
        projectId: s?.projectId ?? null,
        usd,
        gone: !s
      }
    })
    .sort((a, b) => b.usd - a.usd)
    .slice(0, 8)
  const perProject = new Map<string, number>()
  for (const [id, usd] of perSession) {
    const pid = sessions.get(id)?.projectId ?? ''
    perProject.set(pid, (perProject.get(pid) ?? 0) + usd)
  }
  const topProjects = [...perProject.entries()]
    .map(([id, usd]) => ({
      id: id || null,
      name: id ? (projects.get(id)?.name ?? 'A project in the Trash') : 'No project',
      usd
    }))
    .sort((a, b) => b.usd - a.usd)
    .slice(0, 8)
  const credits = Object.keys(o.spending.providers)
    .map((p) => {
      const state = ledger.credit(p)
      return state
        ? {
            provider: p,
            label: providerLabel(p),
            credit: providerSpending(o.spending, p).credit,
            state
          }
        : null
    })
    .filter((c): c is NonNullable<typeof c> => !!c)
  const budgets = ledger.budgets()
  const status = o.costs?.status() ?? null
  const openai = providerSpending(o.spending, 'openai')
  // Image Studio's own OpenAI project, next to the app's own record, over the
  // same days: OpenAI's credit period (or the month), from its first UTC day
  // (OpenAI reports whole UTC days), whether or not a budget is on.
  const period = budgetRange(openai.credit, now, tz)
  const since = Math.floor(period.start / 86_400_000) * 86_400_000
  const projectOn =
    !!status?.project &&
    !!openai.costsProjectId &&
    openai.costsProjectId === status.project.projectId
  const projectReported = projectOn
    ? status!.project!.buckets.filter((b) => b.start >= since).reduce((s, b) => s + b.usd, 0)
    : null
  const projectLocal = projectOn ? ledger.spentIn({ start: since, end: now + 1 }, 'openai') : null
  return {
    now,
    timeZone: tz,
    month,
    totals: {
      month: rows.reduce((s, r) => s + r.usd, 0),
      today: ledger.today().spent,
      todayVideo: ledger.todayVideo(),
      byProvider,
      byCategory
    },
    days,
    months,
    topSessions,
    topProjects,
    credits,
    budgets,
    warnAt: o.spending.warnAt,
    costs: status,
    projectReported,
    projectLocal,
    projectSince: projectOn ? since : null
  }
}
