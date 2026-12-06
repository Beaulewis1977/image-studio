// Waiting for the event, never the clock (1.8.1). A test that waits for
// background work (a reply going on, a read-back after a restart) waits for
// the change that work makes, not for a time slot: a busy machine makes it
// slower, never makes it fail. The only limit left is the test's own timeout.

import type { JobJournal } from '../src/main/chat/jobs'
import type { ChatService } from '../src/main/chat/service'

/**
 * Resolves once `ok()` is true: checked now, and again after every change the
 * chat service reports for the session (one check at a time).
 */
export function untilChat(
  chat: ChatService,
  sid: string,
  ok: () => boolean | Promise<boolean>
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let done = false
    let checking: Promise<void> = Promise.resolve()
    const off = chat.onChange((c) => {
      if (c.sessionId === sid) check()
    })
    function check(): void {
      checking = checking
        .then(async () => {
          if (done || !(await ok())) return
          done = true
          off()
          resolve()
        })
        .catch((err: unknown) => {
          done = true
          off()
          reject(err as Error)
        })
    }
    check()
  })
}

/** Resolves when the journal closes (ends or settles) the job: its record is then as it ended. */
export function untilClosed(jobs: JobJournal, jobId: string): Promise<void> {
  return new Promise<void>((resolve) => {
    if (jobs.get(jobId)?.state !== 'running' && jobs.get(jobId)?.state !== 'submitting') {
      resolve()
      return
    }
    const off = jobs.onClose((id) => {
      if (id !== jobId) return
      off()
      resolve()
    })
  })
}

/**
 * Resolves after the next call of `obj[name]` whose arguments match has
 * finished (its promise settled), then puts the method back as it was.
 */
export function afterCall<T extends object>(
  obj: T,
  name: keyof T & string,
  match: (...args: unknown[]) => boolean = () => true
): Promise<void> {
  const target = obj as Record<string, unknown>
  const own = Object.prototype.hasOwnProperty.call(target, name)
  const original = target[name] as (...a: unknown[]) => unknown
  return new Promise<void>((resolve) => {
    target[name] = function (this: unknown, ...args: unknown[]): unknown {
      const out = original.apply(this, args)
      if (match(...args)) {
        if (own) target[name] = original
        else delete target[name]
        void Promise.resolve(out).then(
          () => resolve(),
          () => resolve()
        )
      }
      return out
    }
  })
}
