// The tool runner: every tool call the chat model makes goes through here, in
// this order, whatever the tool is (the app's image tools now, add-ons later):
//
//   1. never twice: a call that already has a journal entry in this reply (it
//      ran before a restart) never runs again;
//   2. the tool is looked up (only one this request offered) and its
//      arguments checked (a card says why not);
//   3. its estimate goes through the spending gate, and its approval setting
//      is looked at: one "waiting for your OK" card when either asks (the
//      daily cap is a hard stop, never asked about);
//   4. the daily cap is checked again right before it runs (an OK given
//      earlier never gets past it), against its upper bound when the cap is on;
//   5. its journal entry is written (synced) before it runs; if the cap's
//      settings changed meanwhile, it's closed unrun and step 4 runs again;
//   6. it runs; its cost is counted once by its journal id, the reply saved,
//      and only then its journal entry closed (paid-work.ts). What was held
//      for it stays held while it may still be running, and goes after.
//
// A long job (a video, Phase 9b) returns to the chat model as soon as its
// provider has an id for it ("started"): the clip runner (clips.ts) finishes
// it in its card, with its own Stop, and the reply goes on (approved
// 2026-11-28). A video holds its bound (the most it can cost) and is never
// counted against the daily cap (its own budget is its stop).
//
// Moved out of ChatService.runTool in Step 0, with the same behavior.

import type {
  ConfirmNeed,
  Message,
  PartialPreview,
  ReplyImage,
  ReplyTool,
  SessionActivity
} from '@shared/chat'
import { appError, toErrorInfo } from '@shared/errors'
import {
  approvalCovers,
  gate,
  limitSnapshot,
  needItems,
  uncovered,
  type GateInput,
  type RequestOrigin
} from '@shared/gate'
import { costOf } from '@shared/pricing'
import { ZERO_COST, type Cost } from '@shared/providers/types'
import type { AppSettings } from '@shared/types'
import type { ProviderRegistry } from '../providers/registry'
import {
  ProviderError,
  type ContextImage,
  type ContextItem,
  type JobHandle,
  type ResultRef,
  type ToolCall
} from '../providers/types'
import { needsOk } from '../tools/approval'
import { CREATE_IMAGE, EDIT_IMAGE } from '../tools/image-tools'
import type { ToolRegistry } from '../tools/registry'
import type { RunCtx, SaveMeta, ToolCallCtx, TurnInfo } from '../tools/types'
import type { ClipRunner } from './clips'
import type { JobJournal, JobRecord } from './jobs'
import { heldCost, LIMITS_CHANGED, LIMITS_CHANGED_MORE, type PaidWork } from './paid-work'
import type { Live, Runtime } from './runtime'
import type { SpendLedger } from './spend'

/** What the runner needs from the chat service. */
export interface ToolRunnerHost {
  tools: ToolRegistry
  registry: ProviderRegistry
  jobs: JobJournal
  spend: SpendLedger
  paid: PaidWork
  settings(): AppSettings
  /** The gate's input for where the message came from (nothing for the PC). */
  from(origin: RequestOrigin | undefined): Pick<GateInput, 'origin' | 'phone'>
  capOn(): boolean
  /** The app is quitting (nothing new is run). */
  closing(): boolean
  addItem(sid: string, rt: Runtime, id: string, item: ReplyImage | ReplyTool): void
  patchItem(
    sid: string,
    rt: Runtime,
    id: string,
    key: string,
    fn: (i: ReplyImage | ReplyTool) => ReplyImage | ReplyTool,
    sync?: boolean
  ): void
  setActivity(sid: string, a: SessionActivity | null): void
  /** Wait for your OK on a card (false when stopped or skipped). */
  waitFor(rt: Runtime, key: string, signal: AbortSignal): Promise<boolean>
  keepUnsaved(sid: string, rt: Runtime, asstId: string, job: JobRecord, failed: number): boolean
  partial(p: PartialPreview): void
  /** Finishes videos in the background (Phase 9b). */
  clips: ClipRunner
  /** The step a reply is in (Phase 14a: kept with each call's journal entry). */
  stepOf?(asstId: string): number | undefined
  saveResults(
    sid: string,
    rt: Runtime,
    asstId: string,
    callId: string,
    results: ResultRef[],
    meta: SaveMeta
  ): Promise<{ ids: string[]; failed: number }>
  /** An answer is back (1.9.2): quitting waits until the function it returns is called. */
  whileSaving(): () => void
}

const DECLINED_COST = 'Not done: the user declined because of the cost. Nothing was made.'
const DECLINED_OK = 'Not done: the user didn’t allow this call. Nothing was run.'
/** Said with a decline: the tool is gone for the rest of the reply. */
const notAgain = (name: string): string =>
  ` The user declined ${name}: it isn’t offered again in this reply, so don’t call it again; answer without it.`
const CAPPED =
  'Not done: the user’s daily spending cap stops this. Nothing was made. Tell the user.'

/** One clip at a time (Phase 9b). */
const VIDEO_BUSY_NOTE =
  'A video is already being made. One clip is made at a time. Nothing was sent.'
/** Why the reply ends after this step (Live.endsAfterStep): a call after that isn't run. */
const STOP_NOTE: Record<NonNullable<Live['endsAfterStep']>, string> = {
  limits:
    'Not run: your spending limits stopped a request in this reply, so it stopped. Send a new message to ask again.',
  charged:
    'Not run: a request in this reply failed and may have been charged, so it stopped. Send a new message to try again.'
}
const STOP_TELL: Record<NonNullable<Live['endsAfterStep']>, string> = {
  limits:
    'Not done (nothing was sent): the user’s spending limits stopped a request in this reply, so it ends here. Don’t call any tool again in this reply; the user can ask again in a new message.',
  charged:
    'Not done (nothing was sent): a request in this reply failed and may have been charged, so it ends here. Don’t call any tool again in this reply; the user can ask again in a new message.'
}
const VIDEO_BUSY_TELL =
  'Not done: a video is already being made, and only one is made at a time. Nothing was sent. Tell the user to ask again once it’s done; don’t call create_video again for it now.'

export class ToolRunner {
  constructor(private readonly h: ToolRunnerHost) {}

  async run(
    sid: string,
    rt: Runtime,
    asstId: string,
    live: Live,
    call: ToolCall,
    turn: TurnInfo,
    /** The tools this request offered (a call to any other is refused, never run). */
    offered: ReadonlySet<string>,
    user?: Message,
    /** load_skill was called in the same step (Phase 14a): an image call waits for the next step. */
    skillStep = false
  ): Promise<{ item: ContextItem; cost: Cost }> {
    const h = this.h
    const at = rt.log.get(asstId)?.text.length ?? 0
    const answer = (output: string, images: ContextImage[] = []): ContextItem => ({
      key: `${asstId}:${call.id}`,
      role: 'tool',
      callId: call.id,
      name: call.name,
      output,
      images
    })
    // 1. A call that already ran (in a reply picked up after a restart) never runs again.
    if (h.jobs.forMessage(asstId).some((j) => j.key === call.id))
      return {
        item: answer('Already done earlier in this reply (not run again).'),
        cost: ZERO_COST
      }
    // A tool you declined earlier in this reply: no new card, no new ask.
    if (live.declined?.has(call.name))
      return {
        item: answer(
          `Not done: the user already declined ${call.name} in this reply.${notAgain(call.name)}`
        ),
        cost: ZERO_COST
      }
    // Only a tool this request offered: one that exists but wasn't offered
    // (an image tool while the built-in image tool makes the images, a tool
    // the turn's models can't use) is treated as unknown.
    const plugin = offered.has(call.name) ? h.tools.get(call.name) : undefined
    const model = plugin?.runsWith?.(turn)
    const tool: ReplyTool = {
      type: 'tool',
      key: call.id,
      at,
      name: call.name,
      ...(plugin ? { label: plugin.card.label } : {}),
      ...(plugin?.card.icon ? { icon: plugin.card.icon } : {}),
      status: 'running',
      ...(model ? { model } : {})
    }
    // The final limits check refused a send in this reply (1.8.3), or a paid
    // call in it failed and may have been charged (1.9.2): nothing else in it
    // runs, and the reply ends after this step.
    const ends = live.endsAfterStep
    if (ends) {
      h.addItem(sid, rt, asstId, { ...tool, status: 'refused', note: STOP_NOTE[ends] })
      return { item: answer(STOP_TELL[ends]), cost: ZERO_COST }
    }
    // Read the skill first (Phase 14a): an image call in the same step as
    // load_skill is refused (free; nothing is sent), and made in the next step.
    if (skillStep && plugin && (call.name === CREATE_IMAGE || call.name === EDIT_IMAGE)) {
      const note = 'Waits for the skill: made in the next step.'
      h.addItem(sid, rt, asstId, { ...tool, status: 'refused', note })
      return {
        item: answer(
          `Not done (nothing was sent): read the skill first. Call ${call.name} again in your next step, using the skill.`
        ),
        cost: ZERO_COST
      }
    }
    // One image per send with a custom endpoint's image model (Phase 10a): a
    // second image call in the same reply is refused before anything runs.
    if (
      model &&
      (call.name === CREATE_IMAGE || call.name === EDIT_IMAGE) &&
      h.registry.get(model.provider)?.info.kind === 'custom'
    ) {
      if (live.imageCalled) {
        const note = 'One image per send with this model: send another message for another image.'
        h.addItem(sid, rt, asstId, { ...tool, status: 'refused', note })
        return {
          item: answer(
            `Not done: ${note} Don’t call ${call.name} again in this reply; tell the user.`
          ),
          cost: ZERO_COST
        }
      }
      live.imageCalled = true
    }
    // 2. The tool, and its arguments.
    if (!plugin) {
      const note = `There’s no tool called ${call.name}.`
      h.addItem(sid, rt, asstId, { ...tool, status: 'failed', note })
      return { item: answer(`Error: ${note}`), cost: ZERO_COST }
    }
    // The chat up to this reply: from this turn and the messages sent before
    // it only (a message queued meanwhile never changes what this call uses).
    const all = rt.log.list()
    const upTo = all.findIndex((m) => m.id === asstId)
    const turnUser = user?.id ?? rt.log.get(asstId)?.replyTo
    const messages = (upTo >= 0 ? all.slice(0, upTo + 1) : all).filter(
      (m) => m.id === turnUser || (m.status !== 'queued' && m.status !== 'waiting')
    )
    const ctx: ToolCallCtx = {
      sessionId: sid,
      messageId: asstId,
      call,
      turn,
      ...(user ? { user } : {}),
      messages,
      signal: live.abort.signal
    }
    const checked = await plugin.check(call.args, ctx)
    if (!checked.ok) {
      h.addItem(sid, rt, asstId, {
        ...tool,
        ...(checked.card ?? {}),
        status: checked.status,
        note: checked.note
      })
      return { item: answer(checked.tell), cost: ZERO_COST }
    }
    Object.assign(tool, checked.card ?? {})
    const args = checked.args
    // 3. The spending gate and the tool's approval setting.
    const priced = plugin.estimate(args, ctx)
    const estimate = priced.estimate
    tool.estimate = estimate
    const gateNow = (): ConfirmNeed | null =>
      gate({
        estimate,
        spending: h.settings().spending,
        // A video is checked at its bound (the most it can cost) everywhere.
        ...h.spend.snapshot(priced.video && priced.bound ? priced.bound : estimate),
        video: priced.video,
        ...(priced.video && priced.bound ? { bound: priced.bound } : {}),
        ...h.from(ctx.user?.origin)
      })
    // One clip at a time: refused before it asks (taken for real right before it's held).
    if (priced.video && h.clips.busy()) {
      h.addItem(sid, rt, asstId, { ...tool, status: 'refused', note: VIDEO_BUSY_NOTE })
      return { item: answer(VIDEO_BUSY_TELL), cost: ZERO_COST }
    }
    let need = gateNow()
    if (need?.blocked) {
      h.addItem(sid, rt, asstId, { ...tool, status: 'refused', confirm: need, note: need.message })
      return { item: answer(CAPPED), cost: ZERO_COST }
    }
    const ask = needsOk(h.tools.approvalOf(plugin), plugin.risk)
    // What your OK covered (a clip's gate runs again with it before it's sent).
    const approved = new Set<string>()
    if (need || ask) {
      // Your OK covers the reasons it was shown. After it, the gate runs again:
      // a reason that wasn't shown (another chat filled a budget while this
      // waited) asks again; a hard stop refuses.
      let first = true
      while (first || uncovered(need, approved).length) {
        const confirm: ConfirmNeed =
          first && ask
            ? {
                reason: 'approval',
                estimateUsd: estimate.usd,
                // An add-on's approval is always the PC's.
                ...(ctx.user?.origin === 'phone' ? { pcOnly: true } : {}),
                message: `${plugin.card.label} waits for your OK${tool.summary ? `: ${tool.summary}` : ''}.${need ? ` ${need.message}` : ''}`
              }
            : need!
        if (first) h.addItem(sid, rt, asstId, { ...tool, status: 'waiting', confirm })
        else
          h.patchItem(sid, rt, asstId, call.id, (i) => ({
            ...(i as ReplyTool),
            status: 'waiting',
            confirm
          }))
        first = false
        h.setActivity(sid, 'waiting')
        const ok = await h.waitFor(rt, `${asstId}:${call.id}`, live.abort.signal)
        h.setActivity(sid, 'busy')
        if (!ok) {
          h.patchItem(sid, rt, asstId, call.id, (i) => ({
            ...(i as ReplyTool),
            status: live.abort.signal.aborted ? 'cancelled' : 'refused',
            confirm: undefined,
            note: ask ? 'Not run (you chose Skip).' : 'Not sent (you declined).'
          }))
          if (live.abort.signal.aborted)
            throw new ProviderError(
              appError('cancelled', 'Stopped', 'The reply was stopped.'),
              'no'
            )
          ;(live.declined ??= new Set()).add(call.name)
          return {
            item: answer(`${ask ? DECLINED_OK : DECLINED_COST}${notAgain(call.name)}`),
            cost: ZERO_COST
          }
        }
        // Allow (an add-on's approval) never covers a budget's hard stop or a
        // card charge: those ask again with their own card (Send anyway).
        for (const r of confirm.reason === 'approval'
          ? approvalCovers(need)
          : need
            ? needItems(need)
            : [])
          approved.add(r)
        need = gateNow()
        if (need?.blocked) {
          h.patchItem(sid, rt, asstId, call.id, (i) => ({
            ...(i as ReplyTool),
            status: 'refused',
            confirm: need!,
            note: need!.message
          }))
          return { item: answer(CAPPED), cost: ZERO_COST }
        }
      }
      h.patchItem(sid, rt, asstId, call.id, (i) => ({
        ...(i as ReplyTool),
        status: 'running',
        confirm: undefined
      }))
    } else h.addItem(sid, rt, asstId, tool)
    // The limit settings this call was OK'd under (1.8.3): an image compares
    // them right before it's sent.
    const limitsAtOk = limitSnapshot(h.settings().spending)
    // An image's daily-cap stop says what it needs and what's left (1.8.3).
    const capLabel =
      !priced.video && model ? (h.registry.model(model)?.label ?? model.model) : undefined
    const reserveKey = `${asstId}:${call.id}`
    let toolCost = estimate
    let toolJob: string | undefined
    // A clip handed to the clip runner: it lets go of the one-clip lock when its stream ends.
    let handedOver = false
    try {
      const spec = plugin.journal(args, ctx)
      let job: JobRecord
      for (;;) {
        // 4. The daily cap, right before it runs (an OK given earlier never
        // gets past it), against its upper bound when the cap is on.
        const stamp = h.paid.capStamp()
        // A video always holds its bound (the video budget counts the most it
        // can cost); anything else its bound only while the daily cap is on.
        toolCost = (priced.video || h.capOn()) && priced.bound ? priced.bound : estimate
        // One clip at a time, in every chat: the lock (memory only) is taken
        // with the claim, nothing awaited between.
        if (priced.video && !h.clips.lock(reserveKey)) {
          h.patchItem(sid, rt, asstId, call.id, (i) => ({
            ...(i as ReplyTool),
            status: 'refused',
            note: VIDEO_BUSY_NOTE
          }))
          return { item: answer(VIDEO_BUSY_TELL), cost: ZERO_COST }
        }
        const capNow = h.paid.claim(reserveKey, toolCost, !!priced.video, capLabel)
        if (capNow) {
          h.patchItem(sid, rt, asstId, call.id, (i) => ({
            ...(i as ReplyTool),
            status: 'refused',
            confirm: capNow,
            note: capNow.message
          }))
          return { item: answer(CAPPED), cost: ZERO_COST }
        }
        // 5. Written down (synced) before it runs (if that fails, nothing is sent).
        job = await h.jobs
          .begin({
            sessionId: sid,
            messageId: asstId,
            key: call.id,
            op: spec.op,
            provider: spec.provider,
            model: spec.model,
            ...(spec.prompt !== undefined ? { prompt: spec.prompt } : {}),
            ...(spec.lineage ? { lineage: spec.lineage } : {}),
            ...(spec.videoOptions ? { videoOptions: spec.videoOptions } : {}),
            ...(h.stepOf?.(asstId) !== undefined ? { step: h.stepOf(asstId) } : {}),
            ...(toolCost.usd > 0 ? { hold: toolCost.usd } : {})
          })
          .catch((err: unknown) => {
            throw new ProviderError(
              appError(
                'unknown',
                'Couldn’t write it down',
                `It couldn’t be written down before running (${(err as Error).message}), so nothing was sent.`
              ),
              'no'
            )
          })
        toolJob = job.id
        // The cap's settings changed while it was written down (nothing ran
        // yet): closed, and checked again with the new ones.
        if (h.paid.capStamp() === stamp) break
        await h.jobs.end(job.id, 'cancelled')
        toolJob = undefined
        h.spend.release(reserveKey)
      }
      // The app started quitting while it was written down: nothing is run,
      // and the reply ends as a quit.
      if (h.closing()) {
        await h.jobs.end(job.id, 'cancelled').catch(() => undefined)
        toolJob = undefined
        live.quitting = true
        throw new Error('The app is quitting: nothing was run.')
      }
      // What's held for it, as written in its job before it's sent (1.8.3):
      // what a result with no usage reported counts.
      const held = heldCost(job)
      // A long job's own stop (its card's): the reply's Stop reaches it only
      // until it's handed over to the clip runner.
      const own = plugin.detach ? new AbortController() : undefined
      const onTurnStop = (): void => {
        if (!handedOver) own?.abort()
      }
      if (own) live.abort.signal.addEventListener('abort', onTurnStop, { once: true })
      let gotHandle: () => void = () => undefined
      const handled = new Promise<'handle'>((r) => (gotHandle = () => r('handle')))
      const runCtx: RunCtx = {
        ...ctx,
        ...(own ? { signal: own.signal } : {}),
        // The whole gate again (a clip at its bound), as the last step before
        // the POST (after every journal write; a provider that sends in one
        // step calls it: Gemini's images and clips). One that now needs an OK
        // you didn't give isn't held or sent.
        beforeSend: () => {
          h.spend.release(reserveKey)
          // Stopped while it was written down, or any limit setting changed
          // since its OK (1.9.1: video too): nothing is held or sent (not charged).
          try {
            h.paid.finalCheck(
              live.abort.signal,
              limitsAtOk,
              `${priced.video ? 'The video' : 'It'} was stopped. Nothing was sent.`
            )
          } catch (err) {
            // The reply ends after this step (1.8.3): the chat model can't ask again in it.
            if (!live.abort.signal.aborted) live.endsAfterStep ??= 'limits'
            throw err
          }
          const again = gateNow()
          if (again && (again.blocked || uncovered(again, approved).length)) {
            live.endsAfterStep ??= 'limits'
            throw new ProviderError(
              appError('spend_limit', LIMITS_CHANGED, LIMITS_CHANGED_MORE),
              'no'
            )
          }
          if (priced.video) {
            h.spend.reserve(reserveKey, toolCost.usd, { [spec.provider]: toolCost.usd }, true)
            return
          }
          // Held against the daily cap again (its bound while the cap is on).
          const cap = h.paid.claim(reserveKey, toolCost, false, capLabel)
          if (cap) {
            live.endsAfterStep ??= 'limits'
            throw new ProviderError(appError('spend_limit', 'Daily cap reached', cap.message), 'no')
          }
        },
        onJob: async (handle: JobHandle) => {
          try {
            await h.jobs.attach(job.id, handle)
          } finally {
            gotHandle()
          }
        },
        onProgress: (f) =>
          h.patchItem(
            sid,
            rt,
            asstId,
            call.id,
            (i) => ({ ...(i as ReplyTool), progress: f }),
            false
          ),
        onPartial: (index, img) =>
          h.partial({
            sessionId: sid,
            messageId: asstId,
            key: call.id,
            index,
            dataUrl: `data:${img.mime};base64,${Buffer.from(img.bytes).toString('base64')}`
          }),
        // No usage reported: exactly what was held for this call, as written
        // in its job before it was sent (1.8.3).
        ...(held ? { held } : {}),
        // Through this reply's own runtime (not looked up again by session).
        // Each image records the tool that made it (Phase 4: the gallery's origin).
        saveResults: (results, meta) =>
          h.saveResults(sid, rt, asstId, call.id, results, {
            ...meta,
            tool: { name: call.name, source: plugin.source, callId: call.id }
          }),
        messagesNow: () => rt.log.list()
      }
      // 6. It runs.
      let ran
      try {
        const running = plugin.run(args, runCtx)
        if (own) {
          await Promise.race([running, handled])
          {
            // Its provider has it (or it's back already): the clip runner
            // finishes it in its card (only it ends a video job; the reply goes on).
            handedOver = true
            live.abort.signal.removeEventListener('abort', onTurnStop)
            const startedAt = Date.now()
            h.patchItem(sid, rt, asstId, call.id, (i) => ({
              ...(i as ReplyTool),
              status: 'running',
              detached: true,
              startedAt
            }))
            h.clips.adopt({
              job: h.jobs.get(job.id) ?? job,
              running,
              abort: own,
              lock: reserveKey
            })
            return {
              item: answer(
                `Started: ${plugin.card.label} is being made${tool.model ? ` with ${tool.model.model}` : ''} in the background, and appears in its card when it’s done. Tell the user it’s on its way; don’t call ${call.name} again for it.`
              ),
              cost: ZERO_COST
            }
          }
        } else ran = await running
      } catch (err) {
        // If it may have been charged, what was held for it keeps counting for
        // the day it was sent (moved before the job closes).
        const info = err instanceof ProviderError ? err.info : toErrorInfo(err)
        // Stopped: the reply's Stop, or the tool's own (a conversion's Stop on
        // its card ends the tool with a 'cancelled' error, not a failure).
        const stopped = live.abort.signal.aborted || info.kind === 'cancelled'
        const notCharged = err instanceof ProviderError && err.charged === 'no'
        // It failed after it may have reached its provider (a dropped
        // connection, a timeout, "no image", an answer too large to keep):
        // it may have been charged (1.9.2), whether its price is known or
        // not (round 1 of the review). A free tool never ends the reply.
        const maybe = !stopped && !notCharged && (toolCost.usd > 0 || !!toolCost.unknown)
        // An answer too large to keep is counted at what was held for it;
        // anything else that may have been charged keeps its hold for the day.
        const tooLarge =
          !stopped && (await h.paid.settleTooLarge(sid, rt, asstId, h.jobs.get(job.id) ?? job, err))
        if (!tooLarge)
          await h.paid.endPaid(job, stopped ? 'cancelled' : 'failed', toolCost.usd, err)
        // The reply ends after this step: the chat model can't ask for it again
        // in it (another call would be another paid request).
        if (maybe || tooLarge) live.endsAfterStep ??= 'charged'
        h.patchItem(sid, rt, asstId, call.id, (i) => ({
          ...(i as ReplyTool),
          status: stopped ? 'cancelled' : 'failed',
          progress: undefined,
          // A stop isn't an error: the card says "Stopped" and nothing else.
          ...(stopped ? {} : { error: info }),
          // Refused before any work: not charged (and nothing stays held).
          ...(notCharged
            ? { charged: 'no' as const }
            : maybe || tooLarge
              ? { charged: 'maybe' as const }
              : {})
        }))
        if (own) live.abort.signal.removeEventListener('abort', onTurnStop)
        if (live.abort.signal.aborted) throw err
        if (stopped)
          return {
            item: answer(
              `Stopped by the user: ${info.message} Don’t run it again unless the user asks.`
            ),
            cost: ZERO_COST
          }
        // The model refused an option: the reply ends here with the reason and
        // Retry (which sends it without that option). The chat model isn't told,
        // so it doesn't call the tool again with the same options.
        if (info.optionRefused) throw err
        return { item: answer(`Failed: ${info.title}. ${info.message}`), cost: ZERO_COST }
      }
      // Paid: from here a failure leaves its journal entry open (picked up after a restart).
      // The answer is back: quitting waits until it's saved and counted (1.9.2).
      const saved = h.whileSaving()
      try {
        const result = await ran.finish()
        // No usage reported: exactly what was held for it, once (1.8.3).
        const cost = (ran.usageMissing && held) || costOf(ran.usage, h.registry.prices())
        h.patchItem(sid, rt, asstId, call.id, (i) => ({
          ...(i as ReplyTool),
          status: 'done',
          progress: undefined,
          ...(result.note ? { note: result.note } : {})
        }))
        await h.paid.settle(sid, rt, asstId, job.id, cost, {
          keepOpen: h.keepUnsaved(sid, rt, asstId, job, result.unsaved ?? 0)
        })
        return { item: answer(result.output, result.images ?? []), cost }
      } finally {
        saved()
      }
    } finally {
      // Left open (it may still be running, or its results are still to fetch): its hold stays.
      if (toolJob) h.paid.keepHold(toolJob, toolCost.usd)
      h.spend.release(reserveKey)
      if (priced.video && !handedOver) h.clips.unlock(reserveKey)
    }
  }
}
