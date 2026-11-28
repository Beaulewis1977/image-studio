// Videos that finish in the background (Phase 9b, approved 2026-11-28). A
// video call returns to the chat model once its provider has an id for it
// (journaled first), and the clip runner finishes it in its card:
//
//   - the clip is saved to the library and its card, its cost counted once by
//     its journal id, and only then its journal entry closed (paid-work.ts);
//   - Stop on its card stops waiting (Gemini can't cancel an Omni clip), and
//     the clip is still checked by its id: one Google finishes anyway is
//     paid for, so it's saved, marked "finished after you stopped it";
//   - after a restart, a clip that was under way is checked by its id
//     (never sent again), even when its reply has moved on;
//   - what the provider keeps for it (Gemini: the stored interaction) is
//     deleted once it's saved or over, and tried again at every start.
//
// The chat isn't blocked: none of this holds the chat's reply slot.

import type { ReplyTool, SessionActivity } from '@shared/chat'
import { appError, toErrorInfo } from '@shared/errors'
import { costOf } from '@shared/pricing'
import type { UsageLine } from '@shared/providers/types'
import { log } from '../core/logger'
import type { ProviderRegistry } from '../providers/registry'
import { ProviderError, type ResultRef } from '../providers/types'
import type { SaveMeta, ToolRun } from '../tools/types'
import type { JobJournal, JobRecord } from './jobs'
import type { PaidWork } from './paid-work'
import type { Runtime } from './runtime'

/** What the clip runner needs from the chat service. */
export interface ClipHost {
  jobs: JobJournal
  paid: PaidWork
  registry: ProviderRegistry
  open(sid: string): Promise<Runtime>
  patchItem(
    sid: string,
    rt: Runtime,
    id: string,
    key: string,
    fn: (i: ReplyTool) => ReplyTool,
    sync?: boolean
  ): void
  saveResults(
    sid: string,
    rt: Runtime,
    asstId: string,
    callId: string,
    results: ResultRef[],
    meta: SaveMeta
  ): Promise<{ ids: string[]; failed: number }>
  keepUnsaved(sid: string, rt: Runtime, asstId: string, job: JobRecord, failed: number): boolean
  setActivity(sid: string, a: SessionActivity | null): void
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
  'Not finished yet at Google. It’s checked again the next time the app starts (it’s never sent again).'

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
  adopt(o: {
    job: JobRecord
    rt: Runtime
    running: Promise<ToolRun>
    abort: AbortController
    hold: number
  }): void {
    const { job, rt } = o
    const done = (async () => {
      try {
        const ran = await o.running
        // Saves the clip into its card and the library (through the reply's runtime).
        const result = await ran.finish()
        await this.settle(job.id, rt, ran.usage, result.unsaved ?? 0)
      } catch (err) {
        await this.ended(job.id, rt, err)
      }
    })().finally(() => {
      if (this.clips.get(job.id)?.done === done) this.clips.delete(job.id)
    })
    this.clips.set(job.id, { jobId: job.id, abort: o.abort, done })
  }

  /**
   * Check a clip by its id until it's done (after a restart, or after you
   * stopped waiting), and save it. Nothing is sent again.
   */
  resume(job: JobRecord): void {
    if (this.clips.has(job.id) || this.closing) return
    const abort = new AbortController()
    const done = (async () => {
      const rt = await this.h.open(job.sessionId)
      const p = this.h.registry.get(job.provider)
      if (!p?.video?.resume || !job.handle) {
        await this.ended(
          job.id,
          rt,
          appError(
            'unknown',
            'Can’t be checked',
            'This clip’s provider can’t be asked about it any more. It may have been charged.'
          )
        )
        return
      }
      try {
        const outcome = await p.video.resume(job.handle, {
          signal: abort.signal,
          onJob: async () => undefined,
          onProgress: () => undefined
        })
        const now = this.h.jobs.get(job.id) ?? job
        const a = rt.log.get(job.messageId)
        const user = a?.replyTo ? rt.log.get(a.replyTo) : undefined
        const key = job.key ?? 'direct-video'
        const { failed } = await this.h.saveResults(
          job.sessionId,
          rt,
          job.messageId,
          key,
          outcome.results,
          {
            ref: { provider: job.provider, model: job.model },
            ...(user?.send?.chatModel && key !== 'direct-video'
              ? { chatRef: user.send.chatModel }
              : {}),
            prompt: job.prompt ?? user?.text ?? '',
            ...(now.lineage ? { parentId: now.lineage.parentId, lineage: now.lineage } : {}),
            ...(key !== 'direct-video'
              ? { tool: { name: 'create_video', source: { kind: 'app' as const }, callId: key } }
              : {})
          }
        )
        await this.settle(job.id, rt, outcome.usage, failed)
      } catch (err) {
        await this.ended(job.id, rt, err)
      }
    })()
      .catch((err: unknown) => log.warn(`Couldn’t check clip ${job.id}: ${(err as Error).message}`))
      .finally(() => {
        if (this.clips.get(job.id)?.done === done) this.clips.delete(job.id)
      })
    this.clips.set(job.id, { jobId: job.id, abort, done })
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
    const rt = await this.h.open(sid)
    this.h.patchItem(sid, rt, messageId, key, (i) => ({
      ...i,
      stoppedAt: i.stoppedAt ?? at,
      note: STOPPED_CHECKING
    }))
    const live = this.clips.get(job.id)
    // Its stream closes; checking it by its id goes on (adopt's end starts it).
    live?.abort.abort()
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

  /** It's back: its cost counted once, the card done, the entry closed, Google's copy deleted. */
  private async settle(
    jobId: string,
    rt: Runtime,
    usage: UsageLine[],
    failed: number
  ): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job) return
    const cost = costOf(usage, this.h.registry.prices())
    const key = job.key ?? 'direct-video'
    this.h.patchItem(job.sessionId, rt, job.messageId, key, (i) => ({
      ...i,
      status: 'done',
      progress: undefined,
      note: job.clipStopped ? FINISHED_AFTER_STOP : undefined
    }))
    await this.h.paid.settle(job.sessionId, rt, job.messageId, job.id, cost, {
      keepOpen: this.h.keepUnsaved(job.sessionId, rt, job.messageId, job, failed)
    })
    this.h.setActivity(job.sessionId, 'finished')
    if (!failed) await this.forget(jobId)
  }

  /** It ended without a clip (or its wait stopped): closed, kept open, or checked by its id. */
  private async ended(jobId: string, rt: Runtime, err: unknown): Promise<void> {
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
    // Paid, but saving it failed, or a passing failure (the network, still not
    // done): it stays open (its hold too), and it's checked again at the next start.
    const passing = !info.terminal && info.retryable === true && !!job.handle
    if (passing || job.settle) {
      this.h.patchItem(job.sessionId, rt, job.messageId, key, (i) => ({
        ...i,
        note: passing ? NOT_YET : i.note
      }))
      return
    }
    const stopped = !!job.clipStopped
    await this.h.paid.endPaid(job, stopped ? 'cancelled' : 'failed', job.hold ?? 0, err)
    this.h.patchItem(job.sessionId, rt, job.messageId, key, (i) => ({
      ...i,
      status: stopped ? 'cancelled' : 'failed',
      progress: undefined,
      ...(stopped
        ? { note: 'Stopped. Google didn’t make it (it may still have been charged).' }
        : { error: info }),
      ...(err instanceof ProviderError && err.charged === 'no' ? { charged: 'no' as const } : {})
    }))
    this.h.setActivity(job.sessionId, 'failed')
    await this.forget(jobId)
  }

  /** Delete what the provider keeps for this job; tried again at the next start when it fails. */
  async forget(jobId: string): Promise<void> {
    const job = this.h.jobs.get(jobId)
    if (!job?.forgetPending || !job.handle) return
    if (job.state === 'running' || job.state === 'unknown' || job.state === 'submitting') return
    const forget = this.h.registry.get(job.provider)?.video?.forget
    if (!forget) return
    try {
      await forget(job.handle)
      await this.h.jobs.setClip(job.id, { forgetPending: false })
    } catch (err) {
      log.warn(`Couldn’t delete clip ${job.id} at its provider yet: ${(err as Error).message}`)
    }
  }

  /** At start: everything the providers still keep for finished clips is deleted. */
  async forgetAll(): Promise<void> {
    for (const j of this.h.jobs.all()) if (j.forgetPending) await this.forget(j.id)
  }
}
