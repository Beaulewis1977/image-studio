// Videos that finish in the background (Phase 9b, approved 2026-11-28). A
// video call returns to the chat model once its provider has an id for it
// (journaled first), and the clip runner finishes it in its card. The clip
// runner is the only thing that ends a video job (after a restart, a Retry,
// a chat that's gone or in the Trash: they all hand it here):
//
//   - it's back: its cost counted first (once, by its journal id; its bound
//     when the provider reports no usage, never $0), then the clip checked to
//     look like a real MP4 and saved to the library and its card (the library
//     alone when its chat is gone or in the Trash). One that couldn't be saved
//     stays open and is fetched again (by its id) at the next start;
//   - any other end (Google failed it, gone, checks timed out, too large, the
//     network, a local error) closes it, its hold kept until the end of the
//     month as "may have been charged". One Google didn't say is over keeps a
//     "Check again" (GET only), which saves it if it's there and fits;
//   - Stop on its card stops waiting (Gemini can't cancel an Omni clip), and
//     the clip is still checked by its id: one Google finishes anyway is
//     paid for, so it's saved, marked "finished after you stopped it".
//
// Nothing is ever deleted at Google: its own Logs retention does that.
// The chat isn't blocked: none of this holds the chat's reply slot.

import type { ReplyTool, SessionActivity } from '@shared/chat'
import { appError, toErrorInfo } from '@shared/errors'
import { costOf } from '@shared/pricing'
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
   * doesn't look like a real MP4.
   */
  saveClip(
    job: JobRecord,
    rt: Runtime | null,
    results: ResultRef[],
    cost: Cost
  ): Promise<{ ids: string[]; failed: number }>
  keepUnsaved(sid: string, rt: Runtime, asstId: string, job: JobRecord, failed: number): boolean
  setActivity(sid: string, a: SessionActivity | null): void
}

/** What a clip came back with. */
export interface ClipBack {
  usage: UsageLine[]
  results?: ResultRef[]
}

interface Clip {
  jobId: string
  abort: AbortController
  done: Promise<void>
}

/** The card's note for a clip that finished after you stopped waiting. */
export const FINISHED_AFTER_STOP =
  'Finished after you stopped it (Google still made it, so it was paid for and saved).'
const STOPPED_CHECKING =
  'You stopped waiting. Google can’t cancel a clip, so it’s checked until Google says it’s done; it’s saved if Google still makes it.'
const CHECKING_AGAIN = 'Checking at Google again (nothing is sent or paid for again).'
/** The card's note for a clip that's back but couldn't be saved here. */
export const NOT_SAVED =
  'Google made it, but it couldn’t be saved here yet. It’s fetched again by its id the next time the app starts (it’s never made or paid for again).'
const NO_ID =
  'The app closed before Google gave this clip an id, so it can’t be checked. It may have been charged.'

/** Open, in the journal's words (under way, or its end not written yet). */
const open = (j: JobRecord): boolean =>
  j.state === 'submitting' || j.state === 'running' || j.state === 'unknown'

export class ClipRunner {
  private readonly clips = new Map<string, Clip>()
  private closing = false

  constructor(private readonly h: ClipHost) {}

  /** Clips being made or checked right now (their journal ids). */
  active(): string[] {
    return [...this.clips.keys()]
  }

  /** Whether this chat has a clip under way. */
  busy(sid: string): boolean {
    return [...this.clips.keys()].some((id) => this.h.jobs.get(id)?.sessionId === sid)
  }

  /**
   * A video call handed over by the tool runner (or Direct mode) once its
   * provider had its id (or its clip): `running` resolves when it's back.
   */
  adopt(o: { job: JobRecord; running: Promise<ClipBack>; abort: AbortController }): void {
    const { job } = o
    this.track(job.id, o.abort, async () => {
      let back: ClipBack
      try {
        back = await o.running
      } catch (err) {
        await this.ended(job.id, err)
        return
      }
      await this.complete(job.id, back)
    })
  }

  /**
   * A video job left open (found at start, or by a Retry): picked up here,
   * never anywhere else. With no id it can't be checked (it's over, "may have
   * been charged"); one already saved and counted is closed; anything else is
   * checked by its id (never sent again).
   */
  recover(job: JobRecord): void {
    if (this.clips.has(job.id) || this.closing || !open(job)) return
    if (!job.handle) {
      const abort = new AbortController()
      this.track(job.id, abort, () =>
        this.ended(
          job.id,
          new ProviderError({ ...appError('network', 'No id from Google', NO_ID) }, 'maybe')
        )
      )
      return
    }
    if (job.settle && !job.unsaved) {
      this.track(job.id, new AbortController(), () => this.closeSaved(job.id))
      return
    }
    this.resume(job)
  }

  /**
   * "Check again" on a clip that ended without Google saying it's over
   * (checks timed out, too large, the network): read by its id (GET only),
   * and saved if it's there and fits. False: there's nothing to check.
   */
  async checkAgain(sid: string, messageId: string, key: string): Promise<boolean> {
    const job = this.h.jobs
      .forMessage(messageId)
      .find((j) => j.sessionId === sid && j.key === key && j.op === 'video')
    if (!job?.handle || open(job) || (job.settle && !job.unsaved) || this.clips.has(job.id))
      return false
    const rt = await this.h.chat(sid)
    if (rt)
      this.h.patchItem(sid, rt, messageId, key, (i) => ({
        ...i,
        status: 'running',
        detached: true,
        checkAgain: undefined,
        error: undefined,
        note: CHECKING_AGAIN
      }))
    this.resume(job)
    return true
  }

  /**
   * Check a clip by its id until it's done (after a restart, after you
   * stopped waiting, or Check again), and save it. Nothing is sent again.
   */
  private resume(job: JobRecord): void {
    if (this.clips.has(job.id) || this.closing) return
    const abort = new AbortController()
    this.track(job.id, abort, async () => {
      const p = this.h.registry.get(job.provider)
      let back: ClipBack
      try {
        if (!p?.video?.resume || !job.handle)
          throw new ProviderError(
            appError(
              'unknown',
              'Can’t be checked',
              'This clip’s provider can’t be asked about it any more. It may have been charged.'
            ),
            'maybe',
            true
          )
        back = await p.video.resume(job.handle, {
          signal: abort.signal,
          onJob: async () => undefined,
          onProgress: () => undefined
        })
      } catch (err) {
        await this.ended(job.id, err)
        return
      }
      await this.complete(job.id, back)
    })
  }

  private track(jobId: string, abort: AbortController, run: () => Promise<void>): void {
    const done = run()
      .catch((err: unknown) => log.warn(`Couldn’t finish clip ${jobId}: ${(err as Error).message}`))
      .finally(() => {
        if (this.clips.get(jobId)?.done === done) this.clips.delete(jobId)
      })
    this.clips.set(jobId, { jobId, abort, done })
  }

  /**
   * Stop on a clip's card: written down first (synced), then the wait stops.
   * The clip is still checked by its id, and saved if Google makes it.
   */
  async stop(sid: string, messageId: string, key: string): Promise<boolean> {
    const job = this.h.jobs
      .forMessage(messageId)
      .find(
        (j) => j.sessionId === sid && j.key === key && j.op === 'video' && j.state === 'running'
      )
    if (!job) return false
    const at = Date.now()
    await this.h.jobs.setClip(job.id, { clipStopped: at })
    const rt = await this.h.chat(sid)
    if (rt)
      this.h.patchItem(sid, rt, messageId, key, (i) => ({
        ...i,
        stoppedAt: i.stoppedAt ?? at,
        note: STOPPED_CHECKING
      }))
    // Its stream closes; checking it by its id goes on (its end starts it).
    this.clips.get(job.id)?.abort.abort()
    return true
  }

  /** Quitting: every wait stops; clips under way stay open and are checked at the next start. */
  close(): void {
    this.closing = true
    for (const c of this.clips.values()) c.abort.abort()
  }

  /** Wait for the clips under way to stop (quitting). */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.clips.values()].map((c) => c.done))
  }

  /**
   * It's back: its cost counted first (once, by its id; its bound when no
   * usage was reported), then saved. One that couldn't be saved stays open
   * (counted, so it never holds up the next clip) and is fetched again at the
   * next start; it's never made or paid for again.
   */
  private async complete(jobId: string, back: ClipBack): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job) return
    const sid = job.sessionId
    const key = job.key ?? 'direct-video'
    try {
      const rt = await this.h.chat(sid)
      const cost = await this.count(job, rt, back.usage)
      const { ids, failed } = await this.h.saveClip(job, rt, back.results ?? [], cost)
      const unsaved = failed > 0 || ids.length === 0
      if (rt) {
        this.h.patchItem(sid, rt, job.messageId, key, (i) => ({
          ...i,
          status: 'done',
          progress: undefined,
          checkAgain: undefined,
          error: undefined,
          note: unsaved ? NOT_SAVED : job.clipStopped ? FINISHED_AFTER_STOP : undefined
        }))
        if (unsaved) this.h.keepUnsaved(sid, rt, job.messageId, job, 1)
        await rt.log.flush()
        this.h.setActivity(sid, 'finished')
      }
      if (!unsaved) await this.h.jobs.end(job.id, 'done')
    } catch (err) {
      log.warn(`Clip ${jobId} is back but couldn’t be saved yet: ${(err as Error).message}`)
    }
  }

  /** Its cost, counted once by its id (in its reply too, while its chat is there). */
  private async count(job: JobRecord, rt: Runtime | null, usage: UsageLine[]): Promise<Cost> {
    let settle = job.settle
    if (!settle) {
      const priced = costOf(usage, this.h.registry.prices())
      // No usage reported: what it could have cost counts, never $0.
      const cost = priced.usd > 0 ? priced : (heldCost(job) ?? priced)
      settle = { cost, final: false, at: Date.now() }
      await this.h.jobs.settling(job.id, cost, false, true, settle.at)
    }
    if (rt?.log.get(job.messageId))
      await this.h.paid.charge(job.sessionId, rt, job.messageId, job.id, settle.cost, settle.at)
    else await this.h.paid.chargeGone(this.h.jobs.get(job.id) ?? job, settle.cost, settle.at)
    // It had ended as "may have been charged" (Check again): its real cost counts instead.
    if (job.maybeCharged) await this.h.paid.foundLater(job.id)
    return settle.cost
  }

  /** Saved and counted, only its end not written: counted (once) and closed. */
  private async closeSaved(jobId: string): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job?.settle) return
    const rt = await this.h.chat(job.sessionId)
    await this.count(job, rt, [])
    await this.h.jobs.end(job.id, 'done')
  }

  /**
   * It ended without a clip. Stopped waiting: checked by its id from here.
   * Quitting: it stays open for the next start. Back and counted (its save
   * failed): it stays open, fetched again at the next start. Anything else
   * is an end: closed, its hold kept for the month ("may have been charged"),
   * with Check again unless Google said it's over.
   */
  private async ended(jobId: string, err: unknown): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job || this.closing) return
    const info = err instanceof ProviderError ? err.info : toErrorInfo(err)
    const key = job.key ?? 'direct-video'
    if (info.kind === 'cancelled' && job.clipStopped && !info.terminal && job.handle && open(job)) {
      this.clips.delete(jobId)
      this.resume(job)
      return
    }
    const rt = await this.h.chat(job.sessionId).catch(() => null)
    if (job.settle) {
      if (rt)
        this.h.patchItem(job.sessionId, rt, job.messageId, key, (i) => ({ ...i, note: NOT_SAVED }))
      return
    }
    const stopped = !!job.clipStopped
    await this.h.paid.endPaid(job, stopped ? 'cancelled' : 'failed', job.hold ?? 0, err)
    const again = !!job.handle && !(err instanceof ProviderError && err.overThere)
    if (rt) {
      this.h.patchItem(job.sessionId, rt, job.messageId, key, (i) => ({
        ...i,
        status: stopped ? 'cancelled' : 'failed',
        progress: undefined,
        note: stopped
          ? 'Stopped. Google didn’t make it (it may still have been charged).'
          : undefined,
        ...(stopped ? {} : { error: info }),
        ...(again ? { checkAgain: true } : { checkAgain: undefined }),
        ...(err instanceof ProviderError && err.charged === 'no' ? { charged: 'no' as const } : {})
      }))
      this.h.setActivity(job.sessionId, 'failed')
    }
  }
}
