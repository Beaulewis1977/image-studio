// Videos that finish in the background (Phase 9b; the simple design approved
// 2026-11-28, round 3). A clip is one streamed request while the app runs:
// its call returns to the chat model once Google has it, and the clip runner
// waits for the stream in the clip's card, so the chat isn't blocked.
//
//   - one clip at a time, in every chat: the lock lives in memory only, and
//     it's freed whenever the clip's stream ends, however it ends;
//   - it's back: its cost counted (once, by its journal id; its bound when
//     no usage was reported, never $0), then the clip saved to the library
//     and its card (the library alone when its chat is gone or in the Trash);
//   - its stream ended without a clip (the network, too big, any error, or
//     Stop): it's over, "may have been charged", its bound held until the end
//     of the month. Nothing is ever sent again or checked at Google (it keeps
//     nothing: `store: false`);
//   - the app closed while a clip was being made: at the next start it's
//     marked the same way ("may have been charged"), never sent or checked.

import type { ReplyTool, SessionActivity } from '@shared/chat'
import { toErrorInfo } from '@shared/errors'
import { asHeld, costOf } from '@shared/pricing'
import type { Cost, UsageLine } from '@shared/providers/types'
import { log } from '../core/logger'
import type { ProviderRegistry } from '../providers/registry'
import { ProviderError, type ResultRef } from '../providers/types'
import type { JobJournal, JobRecord } from './jobs'
import { heldCost, type PaidWork } from './paid-work'
import type { Runtime } from './runtime'

/** What the clip runner needs from the chat service. */
export interface ClipHost {
  jobs: JobJournal
  paid: PaidWork
  registry: ProviderRegistry
  /** The clip's chat, open, while it's there (null: deleted or in the Trash). */
  chat(sid: string): Promise<Runtime | null>
  patchItem(
    sid: string,
    rt: Runtime,
    id: string,
    key: string,
    fn: (i: ReplyTool) => ReplyTool,
    sync?: boolean
  ): void
  /**
   * Save a clip: into its card and the library, or the library alone when
   * its chat is gone (`rt` null). Nothing is saved (all failed) when a result
   * doesn't pass the MP4 check.
   */
  saveClip(
    job: JobRecord,
    rt: Runtime | null,
    results: ResultRef[],
    cost: Cost
  ): Promise<{ ids: string[]; failed: number }>
  setActivity(sid: string, a: SessionActivity | null): void
}

/** What a clip came back with. */
export interface ClipBack {
  usage: UsageLine[]
  results?: ResultRef[]
}

interface Clip {
  job: JobRecord
  abort: AbortController
  done: Promise<void>
}

const NOT_SAVED =
  'Google made it and it was paid for, but it couldn’t be saved here (it isn’t a playable MP4, or the app couldn’t write it).'
const STOPPED = 'Stopped. Google can’t cancel a clip, so it may still be charged; it’s lost.'
/** The card's note for a clip that was being made when the app closed. */
export const LOST_AT_CLOSE =
  'The app closed while this clip was being made, so it’s lost. It may have been charged.'

export class ClipRunner {
  private readonly clips = new Map<string, Clip>()
  private readonly stopped = new Set<string>()
  /** One clip at a time (memory only): who holds it. */
  private held: string | null = null
  private closing = false

  constructor(private readonly h: ClipHost) {}

  /** A clip is being made right now (in any chat). */
  busy(): boolean {
    return this.held !== null
  }

  /** Take the one-clip lock for `key` (synchronously). False: another clip is being made. */
  lock(key: string): boolean {
    if (this.held !== null && this.held !== key) return false
    this.held = key
    return true
  }

  /** Let go of the lock `key` holds (once its clip's stream has ended, however it ended). */
  unlock(key: string): void {
    if (this.held === key) this.held = null
  }

  /**
   * A video call handed over once Google has it (or its clip is back):
   * `running` resolves when the stream ends. The lock `lock` is let go then.
   */
  adopt(o: {
    job: JobRecord
    running: Promise<ClipBack>
    abort: AbortController
    lock: string
  }): void {
    const { job } = o
    const done = (async () => {
      let back: ClipBack
      try {
        back = await o.running
      } catch (err) {
        await this.ended(job.id, err)
        return
      }
      await this.complete(job.id, back)
    })()
      .catch((err: unknown) =>
        log.warn(`Couldn’t finish clip ${job.id}: ${(err as Error).message}`)
      )
      .finally(() => {
        this.unlock(o.lock)
        this.clips.delete(job.id)
        this.stopped.delete(job.id)
      })
    this.clips.set(job.id, { job, abort: o.abort, done })
  }

  /** Stop on a clip's card: its stream closes, and it's over (it may still be charged). */
  stop(sid: string, messageId: string, key: string): boolean {
    for (const c of this.clips.values())
      if (c.job.sessionId === sid && c.job.messageId === messageId && c.job.key === key) {
        this.stopped.add(c.job.id)
        c.abort.abort()
        return true
      }
    return false
  }

  /**
   * At start: a video job the journal still has open. One whose cost was
   * written down came back: it's counted (once, by its id) and closed, never
   * held again. Any other was being made when the app closed: it's over,
   * "may have been charged" (its bound held until the end of the month),
   * never sent again or checked.
   */
  async lostAtClose(job: JobRecord): Promise<void> {
    const rt = await this.h.chat(job.sessionId).catch(() => null)
    const key = job.key ?? 'direct-video'
    if (job.settle) {
      await this.count(job, rt, job.settle.cost, job.settle.at ?? job.updatedAt)
      await this.h.jobs.end(job.id, 'done')
      return
    }
    await this.h.paid.endPaid(job, 'failed', job.hold ?? 0)
    // Saved before its cost could be written down: the clip stays as it is.
    const saved = rt?.log
      .get(job.messageId)
      ?.items?.some((i) => i.type === 'image' && i.key === `${key}#0` && i.status === 'done')
    if (rt && !saved)
      this.h.patchItem(job.sessionId, rt, job.messageId, key, (i) => ({
        ...i,
        status: 'failed',
        progress: undefined,
        note: LOST_AT_CLOSE
      }))
  }

  /** Quitting: every clip's stream closes (each is marked lost at the next start). */
  close(): void {
    this.closing = true
    for (const c of this.clips.values()) c.abort.abort()
  }

  /** Wait for the clips under way to stop (quitting). */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.clips.values()].map((c) => c.done))
  }

  /**
   * It's back: the only copy saved first (its chat looked up right then),
   * then its cost counted (once, by its id; its bound when no usage was
   * reported, never $0), then closed. A write that fails after the save
   * never undoes it: the next start counts what was written down.
   */
  private async complete(jobId: string, back: ClipBack): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job) return
    const sid = job.sessionId
    const key = job.key ?? 'direct-video'
    // At the prices it was held with (1.9.1; a clip from before: today's).
    const priced = costOf(back.usage, asHeld(this.h.registry.prices(), job.prices))
    // No usage reported: what it could have cost counts, never $0.
    const cost = priced.usd > 0 ? priced : (heldCost(job) ?? priced)
    let saved = false
    try {
      const rt = await this.h.chat(sid).catch(() => null)
      const { ids, failed } = await this.h.saveClip(job, rt, back.results ?? [], cost)
      saved = ids.length > 0 && failed === 0
    } catch (err) {
      log.warn(`Clip ${jobId} couldn’t be saved: ${(err as Error).message}`)
    }
    const rt = await this.h.chat(sid).catch(() => null)
    if (rt) {
      this.h.patchItem(sid, rt, job.messageId, key, (i) => ({
        ...i,
        status: saved ? 'done' : 'failed',
        progress: undefined,
        ...(saved ? {} : { note: NOT_SAVED })
      }))
      await rt.log.flush().catch(() => undefined)
      this.h.setActivity(sid, saved ? 'finished' : 'failed')
    }
    try {
      const at = Date.now()
      await this.h.jobs.settling(job.id, cost, false, false, at)
      await this.count(job, rt, cost, at)
    } catch (err) {
      log.warn(`Clip ${jobId}’s cost couldn’t be written yet: ${(err as Error).message}`)
      return
    }
    await this.h.jobs.end(job.id, 'done')
  }

  /** Its cost, counted once by its id (in its reply too, while its chat and message are there). */
  private async count(job: JobRecord, rt: Runtime | null, cost: Cost, at: number): Promise<void> {
    if (rt?.log.get(job.messageId))
      await this.h.paid.charge(job.sessionId, rt, job.messageId, job.id, cost, at)
    else await this.h.paid.chargeGone(this.h.jobs.get(job.id) ?? job, cost, at)
  }

  /**
   * Its stream ended without a clip. Quitting: left open (marked lost at the
   * next start). Otherwise it's over: "may have been charged" unless Google
   * said it wasn't, its bound held until the end of the month.
   */
  private async ended(jobId: string, err: unknown): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job || this.closing) return
    const stopped = this.stopped.has(jobId)
    const info = err instanceof ProviderError ? err.info : toErrorInfo(err)
    await this.h.paid.endPaid(job, stopped ? 'cancelled' : 'failed', job.hold ?? 0, err)
    const rt = await this.h.chat(job.sessionId).catch(() => null)
    if (!rt) return
    this.h.patchItem(job.sessionId, rt, job.messageId, job.key ?? 'direct-video', (i) => ({
      ...i,
      status: stopped ? 'cancelled' : 'failed',
      progress: undefined,
      ...(stopped ? { note: STOPPED } : { error: info }),
      ...(err instanceof ProviderError && err.charged === 'no' ? { charged: 'no' as const } : {})
    }))
    this.h.setActivity(job.sessionId, 'failed')
  }
}
