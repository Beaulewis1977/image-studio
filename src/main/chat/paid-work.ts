// Where money is held, charged and released (moved unchanged from service.ts
// in Step 0, so chat rounds, Direct mode, restart recovery and every tool call
// go through one place):
//   - capBlock / claim / claimChat / claimFitted: the daily cap's hard stop, checked
//     synchronously just before a request reserves what it may cost;
//   - keepHold: what's held for a request that may still be running stays held;
//   - charge / settle: a completed request's cost is counted once by its
//     journal id, the reply saved, and only then its journal entry closed;
//   - locked: one settlement of a request at a time;
//   - finalCheck: the last step before every paid request is sent (1.9.1).

import type { Session } from '@shared/entities'
import { appError } from '@shared/errors'
import { capRoomMessage, gate, limitSnapshot } from '@shared/gate'
import { addCosts, byProvider, shareByProvider } from '@shared/pricing'
import { ZERO_COST, type Cost } from '@shared/providers/types'
import type { ConfirmNeed, Message } from '@shared/chat'
import { log } from '../core/logger'
import { ProviderError } from '../providers/types'
import type { HoldParts, JobRecord, RoundProgress } from './jobs'
import { finished, type Live, type Runtime } from './runtime'
import type { ChatServiceDeps } from './service'

/** The spending record can't be read (1.8.1): every paid send is blocked, with no override. */
export const SPEND_UNREADABLE =
  'Your spending record (db\\spend.ndjson in the app’s data folder) can’t be read, so today’s and this month’s spend aren’t known and your budgets can’t be checked. Nothing that costs money is sent until it can be read: close any program that has it open, then restart the app.'

/**
 * A cost scaled to `usd`, each line in the same share (its providers split
 * as before): a chat request as it will be sent once shrunk to fit the
 * daily cap (1.9.1).
 */
export function scaledTo(c: Cost, usd: number): Cost {
  const k = c.usd > 0 ? usd / c.usd : 0
  return {
    ...c,
    usd,
    lines: c.lines.map((l) => ({ ...l, usd: l.usd === null ? null : l.usd * k }))
  }
}

/**
 * A chat request fitted to the daily cap (fitChat's sums): `of`, the cost it's
 * worked out from (its bound, or its estimate); `held`, what's held for it
 * (USD); the output tokens it's sent with, and how its hold splits.
 */
export interface ChatFit {
  of: Cost
  held: number
  maxOutputTokens?: number
  parts: HoldParts
}

/** The final limits check refused a request (1.8.3; every paid request from 1.9.1). */
export const LIMITS_CHANGED = 'Your limits changed'
export const LIMITS_CHANGED_MORE =
  'Your spending limits changed since you OK’d this, so it wasn’t sent (nothing was charged). Ask again.'

/** What it needs from the chat service (the same methods it called there). */
export interface PaidWorkHost {
  patch(
    sid: string,
    rt: Runtime,
    id: string,
    fn: (m: Message) => Message,
    sync?: boolean
  ): Message | undefined
  saveSession(s: Session): void
  now(): number
}

export class PaidWork {
  constructor(
    private readonly d: Pick<ChatServiceDeps, 'settings' | 'spend' | 'jobs' | 'db'>,
    private readonly host: PaidWorkHost
  ) {}

  private patch(
    sid: string,
    rt: Runtime,
    id: string,
    fn: (m: Message) => Message,
    sync = true
  ): Message | undefined {
    return this.host.patch(sid, rt, id, fn, sync)
  }

  private saveSession(s: Session): void {
    this.host.saveSession(s)
  }

  private now(): number {
    return this.host.now()
  }

  /**
   * The final limits check (1.9.1; Gemini images 1.8.3, video Phase 9b), the
   * same on every path: called synchronously as the very last step before a
   * paid request is sent (its client calls it right after the key read, and
   * nothing is awaited from there to the POST). It throws, and nothing is sent
   * (not charged), when the request was stopped meanwhile, or when any limit
   * setting changed since the request's last gate decision (your OK, or the
   * gate passing without one): `limitsAtOk` is limitSnapshot() taken then.
   */
  finalCheck(signal: AbortSignal, limitsAtOk: string, stopped = 'Nothing was sent.'): void {
    if (signal.aborted) throw new ProviderError(appError('cancelled', 'Stopped', stopped), 'no')
    if (limitSnapshot(this.d.settings().spending) !== limitsAtOk)
      throw new ProviderError(appError('spend_limit', LIMITS_CHANGED, LIMITS_CHANGED_MORE), 'no')
  }

  /**
   * A paid request ended: closed. When it may have been charged (it reached the
   * provider, or it can't be told: anything but an error the provider marked
   * "not charged"), what was held for it first moves to a hold for the day it
   * was sent (nothing is let go in between), and its journal entry is marked
   * so every start holds it again. Its hold under the job goes when it closes.
   */
  async endPaid(
    job: JobRecord,
    state: 'failed' | 'cancelled',
    hold: number,
    err?: unknown,
    /** A chat round that was stopped: how far it got (else what the journal has, from a quit). */
    progress?: RoundProgress,
    /** An image may have started in it (written down even when the time it stopped can't be told). */
    imageStarted?: boolean,
    /**
     * You stopped it and no cancel was confirmed: it may still be running (and
     * be charged) whatever was held, so it's "may have been charged" and every
     * start cancels it again and reads it back.
     */
    cancelPending?: boolean,
    /** You stopped it and it has finished images still to save (written in the same row). */
    imagesOwed?: boolean
  ): Promise<void> {
    const maybe =
      (hold > 0 || !!cancelPending) && !(err instanceof ProviderError && err.charged === 'no')
    if (!maybe) return this.d.jobs.end(job.id, state, imagesOwed ? { imagesOwed: true } : {})
    // A round that ended early holds only what it can have cost; anything else, its whole hold.
    const p = progress ?? job.progress
    const held = stoppedHold(hold, job.createdAt, job.holdParts, p)
    this.holdMaybe({ ...job, hold: held })
    await this.d.jobs.end(job.id, state, {
      maybeCharged: true,
      hold: held,
      ...(p ? { progress: p } : {}),
      ...(imageStarted || p?.image ? { imageStarted: true } : {}),
      ...(cancelPending ? { cancelPending: true } : {}),
      ...(imagesOwed ? { imagesOwed: true } : {})
    })
  }

  /**
   * Hold what work that may have been charged could have cost, for the day it
   * was sent (when it closes, and again at every start): its whole hold, the
   * cap's upper bound for it. The cap is a hard stop, and the charge isn't
   * known, so the bound stays until the day is over.
   */
  holdMaybe(job: Pick<JobRecord, 'id' | 'createdAt' | 'hold' | 'provider' | 'op'>): void {
    const usd = job.hold ?? 0
    // A video's counts against the monthly budgets until its month is over
    // (the video budget is monthly; the daily cap never counts it).
    if (usd > 0 && job.op === 'video')
      this.d.spend.holdForMonth(maybeKey(job.id), job.createdAt, usd, { [job.provider]: usd })
    else if (usd > 0)
      this.d.spend.holdForDay(maybeKey(job.id), this.d.spend.dayOf(job.createdAt), usd, {
        [job.provider]: usd
      })
  }

  /**
   * The daily cap's settings as they are now. A request whose journal entry
   * was written while they changed is checked again before it's sent (the
   * check came before the write, which waits for the disk).
   */
  capStamp(): string {
    const c = this.d.settings().spending.dailyCap
    return `${c.enabled}:${c.usd}`
  }

  /**
   * The daily cap against today's spend and what's reserved right now. Called
   * synchronously just before a request reserves its estimate, so an earlier
   * OK (or another chat's spending meanwhile) can never get past the cap.
   */
  capBlock(cost: Cost, video = false): ConfirmNeed | null {
    const spending = { ...this.d.settings().spending, askAboveUsd: Number.POSITIVE_INFINITY }
    // The spending record couldn't be read (1.8.1): no spend is known (today's
    // or this month's), so no cap or budget can be checked. Nothing paid is
    // sent, whatever the daily cap, video too: a hard stop with no override,
    // on the PC and the phone alike.
    if (this.d.spend.unreadable)
      return {
        reason: 'spend-unreadable',
        estimateUsd: cost.usd,
        blocked: true,
        message: SPEND_UNREADABLE
      }
    // A price that isn't known is blocked too (the gate's hard stop), never just asked about.
    const n = gate({ estimate: cost, spending, ...this.d.spend.snapshot(cost), video })
    return n?.blocked ? n : null
  }

  /** Serialized by key: one settlement of a request at a time (two Retries can't count it twice). */
  private readonly locks = new Map<string, Promise<unknown>>()
  locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => undefined)
    this.locks.set(key, tail)
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key)
    })
    return run
  }

  /**
   * A request ended here but its job may still be running at the provider (a
   * background reply whose checks failed, say): what was held for it stays
   * held, under the job, until the job is settled or over.
   */
  keepHold(jobId: string, hold: number): void {
    const j = this.d.jobs.get(jobId)
    if (!j || j.settle || !(hold > 0)) return
    if (j.state === 'running' || j.state === 'unknown' || j.state === 'submitting')
      this.d.spend.reserve(holdKey(jobId), hold, { [j.provider]: hold }, j.op === 'video')
  }

  /**
   * Hold a request's estimate against the daily cap just before it's sent. What
   * the key held before is let go first (the turn's whole estimate gives way to
   * each request's own), and nothing awaits in between, so another chat can't
   * slip past the cap at the same moment. Returns the block when the cap stops it.
   */
  claim(key: string, cost: Cost, video = false, label?: string): ConfirmNeed | null {
    this.d.spend.release(key)
    const block = this.capBlock(cost, video)
    if (!block) {
      this.d.spend.reserve(key, cost.usd, shareByProvider(cost, cost.usd), video)
      return null
    }
    // An image's stop says what it needs and what's left (1.8.3).
    if (label && block.reason === 'daily-cap' && !cost.unknown) {
      const t = this.d.spend.today()
      const left = this.d.settings().spending.dailyCap.usd - t.spent - t.reserved
      return { ...block, message: capRoomMessage(label, cost.usd, left) }
    }
    return block
  }

  /**
   * A completed request's cost, counted once by its journal id (a request picked
   * up again after a restart is never counted twice): in the ledger and the
   * session, and in the reply's own total.
   */
  async charge(
    sid: string,
    rt: Runtime,
    asstId: string,
    jobId: string,
    cost: Cost,
    at?: number
  ): Promise<void> {
    return this.locked(`charge:${jobId}`, () => this.chargeOnce(sid, rt, asstId, jobId, cost, at))
  }

  /** A completed request whose chat or message is gone: its cost is counted (once, by its id). */
  async chargeGone(job: JobRecord, known?: Cost, when?: number): Promise<void> {
    const cost = known ?? job.settle?.cost
    const at = known ? when : job.settle?.at
    if (!cost) return
    await this.locked(`charge:${job.id}`, () =>
      this.recordCost(job.sessionId, job.messageId, cost, job.id, at)
    )
  }

  /**
   * An open image or video job whose chat or message is gone: its listed
   * price (what was held for it) is counted as an estimate, once, on the day
   * it was sent. Nothing is counted when its price isn't known (no hold).
   */
  async chargeHeld(job: JobRecord): Promise<void> {
    const cost = heldCost(job)
    if (!cost) return
    await this.locked(`charge:${job.id}`, () =>
      this.recordCost(job.sessionId, job.messageId, cost, job.id, job.createdAt)
    )
  }

  private async chargeOnce(
    sid: string,
    rt: Runtime,
    asstId: string,
    jobId: string,
    cost: Cost,
    at?: number
  ): Promise<void> {
    const m = rt.log.get(asstId)
    if (!m || m.costJobs?.includes(jobId)) return
    if (cost.lines.length) await this.recordCost(sid, asstId, cost, jobId, at)
    this.patch(sid, rt, asstId, (x) => ({
      ...x,
      cost: addCosts(x.cost ?? ZERO_COST, cost),
      costJobs: [...(x.costJobs ?? []), jobId]
    }))
  }

  /**
   * A request is complete: its cost counted (once, durably), the reply saved,
   * and only then its journal entry closed. The reply's last request saves
   * "done" with it, so a reply is never left looking unfinished (and offering
   * a paid Retry) once it's complete. If the cost or the reply can't be saved
   * this throws and the entry stays open, so it's picked up again (never paid
   * twice). `keepOpen`: some results weren't saved; they're fetched again later.
   */
  async settle(
    sid: string,
    rt: Runtime,
    asstId: string,
    jobId: string,
    cost: Cost,
    o: { final?: boolean; keepOpen?: boolean; live?: Live } = {}
  ): Promise<void> {
    // What it cost goes into the journal first: if counting it or saving the
    // reply fails, the next start finishes both from there (a request with no
    // provider id to ask, like an Images API call, included).
    const at = this.now()
    await this.d.jobs.settling(jobId, cost, !!o.final, !!o.keepOpen, at)
    await this.charge(sid, rt, asstId, jobId, cost, at)
    if (o.final) this.patch(sid, rt, asstId, finished)
    await rt.log.flush()
    if (o.final && o.live) o.live.finished = true
    // Everything is on disk now: closing the entry can't undo that. If it fails,
    // the next start finds it settled and only closes it.
    if (!o.keepOpen)
      await this.d.jobs
        .end(jobId, 'done')
        .catch((err: unknown) => log.warn(`Couldn’t close job ${jobId}: ${(err as Error).message}`))
  }

  /**
   * The daily cap as a hard stop for a chat request: its input (and built-in
   * image) estimate, plus as many output and reasoning tokens as what's left
   * allows (the request carries that bound). What's held is the worst case.
   */
  claimChat(
    key: string,
    estimate: Cost,
    bound: Cost | null,
    modelMax: number | undefined
  ): { block?: ConfirmNeed; maxOutputTokens?: number; held?: number; parts?: HoldParts } {
    this.d.spend.release(key)
    const fit = this.fitChat(estimate, bound, modelMax)
    if (fit.block) return { block: fit.block }
    this.d.spend.reserve(key, fit.held, shareByProvider(fit.of, fit.held))
    return {
      ...(fit.maxOutputTokens !== undefined ? { maxOutputTokens: fit.maxOutputTokens } : {}),
      held: fit.held,
      parts: fit.parts
    }
  }

  /**
   * A later chat step already fitted to the daily cap before its Next step
   * card (1.9.1, round 2 of the review): held at exactly that amount and sent
   * with exactly its output tokens, never fitted again (not even when room has
   * freed up since). When the room has shrunk below it, it's blocked: nothing
   * is held or sent.
   */
  claimFitted(
    key: string,
    fit: ChatFit
  ): { block?: ConfirmNeed; maxOutputTokens?: number; held?: number; parts?: HoldParts } {
    this.d.spend.release(key)
    const cap = this.d.settings().spending.dailyCap
    const t = this.d.spend.today()
    // The same sums as when it was fitted, so only a real shortfall stops it
    // (a millionth of a cent allows for rounding).
    if (
      this.d.spend.unreadable ||
      (cap.enabled && t.spent + t.reserved + fit.held > cap.usd + 1e-8)
    ) {
      const block = this.capBlock(scaledTo(fit.of, fit.held))
      if (block) return { block }
    }
    this.d.spend.reserve(key, fit.held, shareByProvider(fit.of, fit.held))
    return {
      ...(fit.maxOutputTokens !== undefined ? { maxOutputTokens: fit.maxOutputTokens } : {}),
      held: fit.held,
      parts: fit.parts
    }
  }

  /**
   * What a chat request is held and sent as, nothing held yet (claimChat's
   * sums): with the daily cap on, its bound with its output tokens cut to
   * what's left today. `of`: the cost it's worked out from (its bound, or its
   * estimate), `held` of it. A later step over the cap is fitted with this
   * once, before its Next step card (1.9.1, rounds 1 and 2 of the review).
   */
  fitChat(
    estimate: Cost,
    bound: Cost | null,
    modelMax: number | undefined
  ): { block: ConfirmNeed } | ({ block?: undefined } & ChatFit) {
    const cap = this.d.settings().spending.dailyCap
    // With the cap on, its checks use the upper bound (or the estimate, when the provider gives none).
    const est = cap.enabled && bound ? bound : estimate
    if (cap.enabled && est.unknown) return { block: this.capBlock(est)! }
    // No spend is known (the record couldn't be read): nothing is sent, whatever the cap.
    if (this.d.spend.unreadable) return { block: this.capBlock(est)! }
    const out = est.lines.find(
      (l) => l.unit === 'output_token' && typeof l.usd === 'number' && l.usd > 0 && l.quantity > 0
    )
    // What the provider's own image tool adds (one image), apart from the chat's own tokens.
    const image = est.lines.reduce((s, l) => s + (l.category === 'image' ? (l.usd ?? 0) : 0), 0)
    if (!cap.enabled || !out) {
      const block = this.capBlock(est)
      if (block) return { block }
      const outUsd = out?.usd ?? 0
      return {
        of: est,
        held: est.usd,
        parts: {
          fixed: Math.max(0, est.usd - outUsd - image),
          perToken: out ? outUsd / out.quantity : 0,
          tokens: out?.quantity ?? 0,
          image
        }
      }
    }
    const perToken = out.usd! / out.quantity
    const fixed = est.usd - out.usd!
    const t = this.d.spend.today()
    const room = cap.usd - t.spent - t.reserved - fixed
    const tokens = Math.min(modelMax ?? Number.POSITIVE_INFINITY, Math.floor(room / perToken))
    // The least a reply gets: never more than the model's own longest reply
    // (a model with short replies isn't held, or sent, for more than it can make).
    const least = Math.min(MIN_OUTPUT_TOKENS, modelMax ?? Number.POSITIVE_INFINITY)
    if (!(tokens >= least)) {
      const block = this.capBlock({ ...est, usd: fixed + least * perToken })
      if (block) return { block }
    }
    const allowed = Math.max(least, tokens)
    return {
      of: est,
      maxOutputTokens: allowed,
      held: fixed + allowed * perToken,
      parts: { fixed: Math.max(0, fixed - image), perToken, tokens: allowed, image }
    }
  }

  private async recordCost(
    sid: string,
    messageId: string,
    cost: Cost,
    jobId?: string,
    at?: number
  ): Promise<void> {
    const by = byProvider(cost)
    // Already counted (the same request, picked up again): nothing more.
    if (!(await this.d.spend.add(cost, by, sid, messageId, jobId, at))) return
    const s = this.d.db.sessions.get(sid)
    if (!s) return
    const merged: Record<string, number> = { ...(s.costByProvider ?? {}) }
    for (const [p, v] of Object.entries(by)) merged[p] = (merged[p] ?? 0) + v
    this.saveSession({
      ...s,
      costUsd: (s.costUsd ?? 0) + cost.usd,
      costByProvider: merged,
      ...(cost.unknown || s.costUnknown ? { costUnknown: true } : {})
    })
  }
}

/**
 * The most output tokens (reasoning ones too) a chat model is taken to make in
 * a second. OpenAI publishes no such limit: this is the app's own safety
 * margin, set far above any speed it lists, so a round stopped after a few
 * seconds holds a few seconds' worth, never less than it can have cost.
 */
export const MAX_TOKENS_PER_SECOND = 2_000

/**
 * What a chat round that ended early can have cost: its input, the output
 * tokens it can have made by the time it stopped (no more than the text that
 * came, or the seconds it ran at MAX_TOKENS_PER_SECOND, whichever is more;
 * never more than it was allowed), and its image only if one started. Without
 * its parts or its progress (an older entry, a crash): its whole hold.
 */
export function stoppedHold(
  hold: number,
  startedAt: number,
  parts: HoldParts | undefined,
  p: RoundProgress | undefined
): number {
  if (!parts || !p) return hold
  const seconds = Math.max(0, p.endedAt - startedAt) / 1000
  const made = Math.max(Math.ceil(p.outBytes), Math.ceil(seconds * MAX_TOKENS_PER_SECOND))
  const usd =
    parts.fixed + parts.perToken * Math.min(parts.tokens, made) + (p.image ? parts.image : 0)
  return Math.min(hold, usd)
}

/** Below this many output tokens a reply isn't worth sending (the cap stops it instead). */
const MIN_OUTPUT_TOKENS = 1_000

/**
 * What was held for an image or video job (its listed price, or a clip's
 * bound), as a cost estimate: counted for one whose provider reports no usage,
 * so it's never $0. Null when nothing was held (its price isn't known).
 */
export function heldCost(job: Pick<JobRecord, 'hold' | 'op' | 'provider' | 'model'>): Cost | null {
  const usd = job.hold ?? 0
  if (!(usd > 0) || (job.op !== 'image' && job.op !== 'video')) return null
  return heldAs(usd, job.op, job.provider, job.model)
}

/** `usd` (what was held) as a cost of its own, marked as an estimate. */
export function heldAs(
  usd: number,
  category: Cost['lines'][number]['category'],
  provider: string,
  model: string
): Cost {
  return {
    lines: [
      {
        category,
        model: { provider, model },
        unit: 'output_token',
        quantity: 0,
        estimated: true,
        usd
      }
    ],
    usd,
    unknown: false,
    estimated: true
  }
}

/** The spend ledger's key for what's held for a job. */
export function holdKey(jobId: string): string {
  return `job:${jobId}`
}

/** The spend ledger's key for what's held for a job that may have been charged (after a restart). */
export function maybeKey(jobId: string): string {
  return `maybe:${jobId}`
}
