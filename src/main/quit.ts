// Quitting the app: the window hides at once, the services close (the phone,
// chat, the stores' last saves), and the app exits. It never hangs: after
// QUIT_LIMIT_MS the rest is skipped. Either way, no new file writes start once
// it's leaving, and those under way finish first (write-guard.ts): a settings
// or library write is finished or skipped, never half-written.

/** The whole quit, at most (then the app exits anyway). */
export const QUIT_LIMIT_MS = 10_000
/**
 * How long a file write already under way may still take before the app exits
 * (only a disk that has stopped answering takes this long).
 */
export const WRITE_WAIT_MS = 30_000

export interface QuitSteps {
  /** Hide the windows (quitting can take a few seconds). */
  hide(): void
  /** Close everything, in order. */
  run(): Promise<void>
  /** Stop new file writes and wait for those under way (true: all finished). */
  closeWrites(ms: number): Promise<boolean>
  warn(message: string): void
  /** Leave: `forced` when the steps didn't finish in time. */
  exit(forced: boolean): void
}

export async function quitApp(
  s: QuitSteps,
  limitMs = QUIT_LIMIT_MS,
  writeWaitMs = WRITE_WAIT_MS
): Promise<'clean' | 'forced'> {
  try {
    s.hide()
  } catch {
    // Nothing to hide.
  }
  let timer: NodeJS.Timeout | undefined
  const forced = await Promise.race([
    s.run().then(
      () => false,
      (err: unknown) => {
        s.warn(`Quitting: ${(err as Error)?.message ?? String(err)}`)
        return false
      }
    ),
    new Promise<boolean>((res) => (timer = setTimeout(() => res(true), limitMs)))
  ])
  clearTimeout(timer)
  if (forced) s.warn(`Quitting took more than ${limitMs / 1000} s: the app closes now.`)
  if (!(await s.closeWrites(writeWaitMs)))
    s.warn('A file write was still under way when the app closed (the disk stopped answering).')
  s.exit(forced)
  return forced ? 'forced' : 'clean'
}
