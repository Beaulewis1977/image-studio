// File writes that must never be cut in half by a forced quit (settings, the
// app's JSON stores, images moved into the library, sidecars, exports).
//
// Each one runs inside guardWrite(). When the app has to quit after its time
// limit, closeWrites() stops new guarded writes from starting (they throw
// WritesClosedError before touching anything, so the old file stays: the
// write is skipped) and waits for those already under way to finish. Only
// then does the app exit. A write is finished or skipped, never half-written.

export class WritesClosedError extends Error {
  constructor() {
    super('The app is quitting: nothing more is written.')
    this.name = 'WritesClosedError'
  }
}

let closed = false
let inFlight = 0
const idle = new Set<() => void>()

/** Run a file write that mustn't be cut short. Refused (nothing touched) once writes are closed. */
export async function guardWrite<T>(fn: () => Promise<T>): Promise<T> {
  if (closed) throw new WritesClosedError()
  inFlight++
  try {
    return await fn()
  } finally {
    inFlight--
    if (inFlight === 0) for (const f of [...idle]) f()
  }
}

/**
 * No new guarded writes start; resolves true once those under way have
 * finished, or false after `waitMs` (a disk that has stopped answering).
 */
export function closeWrites(waitMs: number): Promise<boolean> {
  closed = true
  if (inFlight === 0) return Promise.resolve(true)
  return new Promise((resolve) => {
    const done = (ok: boolean): void => {
      clearTimeout(timer)
      idle.delete(onIdle)
      resolve(ok)
    }
    const onIdle = (): void => done(true)
    const timer = setTimeout(() => done(false), waitMs)
    idle.add(onIdle)
  })
}

/** Guarded writes under way (for tests). */
export function writesInFlight(): number {
  return inFlight
}

/** For tests: writes open again. */
export function reopenWritesForTests(): void {
  closed = false
}
