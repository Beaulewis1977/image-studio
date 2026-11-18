// Dates for model shutdowns and spending days. Pure functions.

/** YYYY-MM-DD of a date value (a date string or unix seconds), or undefined. */
export function normalizeDate(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v))
    return new Date(v * 1000).toISOString().slice(0, 10)
  if (typeof v !== 'string' || !v.trim()) return undefined
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(v.trim())
  if (m) return m[1]
  const t = Date.parse(v)
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().slice(0, 10)
}

/** Today (YYYY-MM-DD, UTC) is on or after the shutdown date. */
export function isShutDown(date: string | undefined, now: Date): boolean {
  return !!date && now.toISOString().slice(0, 10) >= date
}

/** Days until a shutdown date (0 on the day), for the "retiring" warning. */
export function daysUntil(date: string, now: Date): number {
  const end = Date.parse(`${date}T00:00:00Z`)
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`)
  return Math.round((end - today) / 86_400_000)
}

export function formatDay(date: string): string {
  const t = Date.parse(`${date}T12:00:00Z`)
  if (Number.isNaN(t)) return date
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  })
}

/** "Retiring Dec 1, 2026 (14 days)" style warning, or null. */
export function retirementNote(date: string | undefined, now: Date): string | null {
  if (!date) return null
  const d = daysUntil(date, now)
  if (d < 0) return `Shut down on ${formatDay(date)}`
  const when = d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`
  return `Retiring ${formatDay(date)} (${when})`
}

/** The local calendar day (YYYY-MM-DD) of a time: spending days follow your PC's clock. */
export function localDay(t: number | Date): string {
  const d = typeof t === 'number' ? new Date(t) : t
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
