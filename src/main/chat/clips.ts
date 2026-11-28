// Videos that finish in the background (Phase 9b, approved 2026-11-28). A
// video call returns to the chat model once its provider has an id for it
// (journaled first), and the clip runner finishes it in its card:
//
//   - the clip is checked (a real MP4) and saved to the library and its card
//     (the library alone when its chat is gone or in the Trash), its cost
//     counted once by its journal id, and only then its journal entry closed;
//   - only then is what its provider keeps deleted (Gemini: the stored
//     interaction). Anything that goes wrong here (a save that failed, a file
//     that isn't an MP4, the disk) keeps the provider's copy, and the clip is
//     checked again by its id at the next start (never sent again);
//   - a clip ends only when its provider says it's over (failed, cancelled
//     there or gone): its hold is kept as "may have been charged";
//   - Stop on its card stops waiting (Gemini can't cancel an Omni clip), and
//     the clip is still checked by its id: one Google finishes anyway is
//     paid for, so it's saved, marked "finished after you stopped it";
//   - after a restart, a clip that was under way is checked by its id
//     (never sent again), even when its reply has moved on.
//
// The chat isn't blocked: none of this holds the chat's reply slot.

import type { ReplyTool, SessionActivity } from '@shared/chat'
import { appError, toErrorInfo } from '@shared/errors'
import { costOf } from '@shared/pricing'
import type { Cost, UsageLine } from '@shared/providers/types'
import { log } from '../core/logger'
import type { ProviderRegistry } from '../providers/registry'
import { ProviderError, type ResultRef } from '../providers/types'
import type { JobJournal, JobRecord } from './jobs'
import type { PaidWork } from './paid-work'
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
   * Save a clip that passes its check: into its card and the library, or the
   * library alone when its chat is gone (`rt` null). Nothing is saved (all
   * failed) when a result isn't a real MP4.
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
const NOT_YET =
  'Not finished here yet. Google keeps it, and it’s checked again the next time the app starts (it’s never sent again).'
/** The card's note for a clip that's back but couldn't be saved here. */
export const NOT_SAVED =
  'Google made it, but it couldn’t be saved here yet. Google keeps it, and it’s fetched again the next time the app starts (it’s never made or paid for again).'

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
   * provider had its id: `running` resolves when the clip is back.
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
   * Check a clip by its id until it's done (after a restart, or after you
   * stopped waiting), and save it. Nothing is sent again.
   */
  resume(job: JobRecord): void {
    if (this.clips.has(job.id) || this.closing) return
    const abort = new AbortController()
    this.track(job.id, abort, async () => {
      const p = this.h.registry.get(job.provider)
      if (!p?.video?.resume || !job.handle) {
        await this.ended(
          job.id,
          new ProviderError(
            {
              ...appError(
                'unknown',
                'Can’t be checked',
                'This clip’s provider can’t be asked about it any more. It may have been charged.'
              ),
              terminal: true
            },
            'maybe'
          )
        )
        return
      }
      let back: ClipBack
      try {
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
   * It's back: checked and saved, its cost counted once, the entry closed, and
   * only then the provider's copy deleted. Anything that goes wrong here keeps
   * the provider's copy and the entry open (its hold too): it's fetched again
   * at the next start, never made or paid for again.
   */
  private async complete(jobId: string, back: ClipBack): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job) return
    const cost = costOf(back.usage, this.h.registry.prices())
    const key = job.key ?? 'direct-video'
    const sid = job.sessionId
    try {
      const rt = await this.h.chat(sid)
      const { ids, failed } = await this.h.saveClip(job, rt, back.results ?? [], cost)
      const unsaved = failed > 0 || ids.length === 0
      if (rt) {
        this.h.patchItem(sid, rt, job.messageId, key, (i) => ({
          ...i,
          status: 'done',
          progress: undefined,
          note: unsaved ? NOT_SAVED : job.clipStopped ? FINISHED_AFTER_STOP : undefined
        }))
        if (unsaved) this.h.keepUnsaved(sid, rt, job.messageId, job, 1)
        await this.h.paid.settle(sid, rt, job.messageId, job.id, cost, { keepOpen: unsaved })
        this.h.setActivity(sid, 'finished')
      } else {
        // Its chat is gone: counted once, by its id, from the journal.
        const at = Date.now()
        await this.h.jobs.settling(job.id, cost, false, unsaved, at)
        await this.h.paid.chargeGone(this.h.jobs.get(job.id) ?? job, cost, at)
        if (!unsaved) await this.h.jobs.end(job.id, 'done')
      }
      if (!unsaved) await this.forget(jobId)
    } catch (err) {
      log.warn(`Clip ${jobId} is back but couldn’t be saved yet: ${(err as Error).message}`)
    }
  }

  /**
   * It ended without a clip (or its wait stopped). Only its provider can end
   * a clip (failed, cancelled there, gone): then it's closed, its hold kept as
   * "may have been charged". Anything else (the network, still not done, a
   * local error) keeps it open, checked again by its id at the next start.
   */
  private async ended(jobId: string, err: unknown): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job || this.closing) return
    const info = err instanceof ProviderError ? err.info : toErrorInfo(err)
    const key = job.key ?? 'direct-video'
    // You stopped waiting (its stream closed): checked by its id from here.
    if (info.kind === 'cancelled' && job.clipStopped && !info.terminal && job.handle) {
      this.clips.delete(jobId)
      this.resume(job)
      return
    }
    const rt = await this.h.chat(job.sessionId).catch(() => null)
    if (!(err instanceof ProviderError && info.terminal === true) || job.settle) {
      if (rt)
        this.h.patchItem(job.sessionId, rt, job.messageId, key, (i) => ({
          ...i,
          note: job.settle ? i.note : NOT_YET
        }))
      return
    }
    const stopped = !!job.clipStopped
    await this.h.paid.endPaid(job, stopped ? 'cancelled' : 'failed', job.hold ?? 0, err)
    if (rt) {
      this.h.patchItem(job.sessionId, rt, job.messageId, key, (i) => ({
        ...i,
        status: stopped ? 'cancelled' : 'failed',
        progress: undefined,
        ...(stopped
          ? { note: 'Stopped. Google didn’t make it (it may still have been charged).' }
          : { error: info }),
        ...(err.charged === 'no' ? { charged: 'no' as const } : {})
      }))
      this.h.setActivity(job.sessionId, 'failed')
    }
    // Google made nothing: its stored request is deleted. Anything else (a clip
    // sent as a link, say) stays at Google: the app never deletes a clip unsaved.
    if (err.nothingMade) await this.forget(jobId, true)
    else await this.h.jobs.setClip(jobId, { forgetPending: false })
  }

  /**
   * Delete what the provider keeps for this job: only once its clip is saved
   * (its entry closed as done), or when the provider said nothing was made.
   * A saved clip's delete that fails is tried again at the next start.
   */
  async forget(jobId: string, nothingMade = false): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job?.forgetPending || !job.handle) return
    if (job.state !== 'done' && !nothingMade) return
    const forget = this.h.registry.get(job.provider)?.video?.forget
    if (!forget) return
    try {
      await forget(job.handle)
      await this.h.jobs.setClip(job.id, { forgetPending: false })
    } catch (err) {
      log.warn(`Couldn’t delete clip ${job.id} at its provider yet: ${(err as Error).message}`)
      if (nothingMade) await this.h.jobs.setClip(job.id, { forgetPending: false })
    }
  }

  /** At start: what the providers still keep for saved clips is deleted. */
  async forgetAll(): Promise<void> {
    for (const j of this.h.jobs.all()) if (j.forgetPending) await this.forget(j.id)
  }
}
