// Quitting the app: the window hides at once, the services close (the phone,
// chat, the stores' last saves), and the app exits. It never hangs: after
// QUIT_LIMIT_MS the rest is skipped. Either way, no new file writes start once
// it's leaving, and those under way get WRITE_WAIT_MS to finish
// (write-guard.ts).
//
// Writes during the steps are the shutdown's own saves (the window is hidden,
// the phone is stopped first and chat sends nothing new), so they're allowed.
// The guarded writes are also safe to cut at almost any moment: JSON stores
// and settings are written to a temp file and renamed; new files (sidecars,
// exports) appear under their name only when complete (writeNewFile); journal
// rows are appended (a torn last row is skipped when read); a library move is
// a hard link. On a drive without hard links (FAT/exFAT, some network
// shares) a new file's name is claimed with an empty file first and the
// complete file renamed over it (cut in between: an empty file, never a
// partial one), and a library move is a copy straight under its new name, so
// one cut mid-copy (only if the disk stalls past WRITE_WAIT_MS) can leave a
// partial copy there. The original is always kept, and moves the Trash and the
// gallery journal are put right at the next start.

/** The whole quit, at most (then the app exits anyway). */
export const QUIT_LIMIT_MS = 10_000
/**
 * How long file writes already under way may still take before the app exits
 * (only a disk that has stopped answering takes this long).
 */
export const WRITE_WAIT_MS = 5_000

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

/** What the app asks before quitting while a clip is being made (Phase 9b). */
export const VIDEO_QUIT_MESSAGE =
  'A video is still being made. If you quit now it’s lost and may still be charged. Quit anyway?'

/**
 * Before the window closes or the app quits: while a video is being made it
 * asks first (once per quit), and quits itself on a yes. A clip can't be
 * picked up after a restart (Google keeps nothing), so quitting loses it.
 */
export class VideoQuitGuard {
  private okd = false
  private asking = false

  constructor(
    private readonly busy: () => boolean,
    private readonly ask: (message: string) => Promise<boolean>,
    private readonly quit: () => void
  ) {}

  /** True: go on now. False: held (it asks; on a yes it quits again itself). */
  allow(): boolean {
    if (this.okd || !this.busy()) return true
    if (!this.asking) {
      this.asking = true
      void this.ask(VIDEO_QUIT_MESSAGE).then(
        (yes) => {
          this.asking = false
          if (!yes) return
          this.okd = true
          this.quit()
        },
        () => {
          this.asking = false
        }
      )
    }
    return false
  }
}
