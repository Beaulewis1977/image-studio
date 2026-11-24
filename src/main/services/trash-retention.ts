// Emptying the Trash automatically (Settings → Data, off by default): at
// start, and while the app stays open, every few hours. Only items older
// than the days you chose; the setting is read again at each check, so
// turning it off stops the next one. Phase 8: before, it only ran at start.

export const RETENTION_CHECK_MS = 6 * 60 * 60 * 1000

export interface RetentionDeps {
  /** The days from Settings (0: off). */
  days: () => number
  purge: (days: number) => Promise<unknown>
  warn: (message: string) => void
  every?: number
}

/** One check now (awaited), then one every `every` ms; returns the stop. */
export async function startTrashRetention(d: RetentionDeps): Promise<() => void> {
  let running = false
  let stopped = false
  const check = async (): Promise<void> => {
    const days = d.days()
    if (stopped || running || !(days > 0)) return
    running = true
    try {
      await d.purge(days)
    } catch (err) {
      d.warn(`Emptying old Trash items: ${(err as Error).message}`)
    } finally {
      running = false
    }
  }
  await check()
  const timer = setInterval(() => void check(), d.every ?? RETENTION_CHECK_MS)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
