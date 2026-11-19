// Chat sessions and generation (Phase 2): the runner behind the chat screen.
//
// - One runner per session; several sessions can work at the same time.
// - Messages sent while a reply streams wait in a queue (in order; edit,
//   remove, "Stop and send now"). The estimate and the spending gate run when
//   a queued message is actually sent. After a restart the queue waits for you
//   (never sent by itself).
// - Everything is saved as it arrives (session-log.ts); paid requests are
//   journaled before they're sent and resumed after a restart (jobs.ts).
// - Chat mode: the chat model talks, and makes images with its provider's own
//   image tool when the image model is the same provider's, or with the app's
//   own tools otherwise (mix and match). Direct mode: your exact prompt goes
//   to the image model.
// Only the common provider interface is used here: no provider's own types.

import { randomUUID } from 'node:crypto'
import type {
  ChatChange,
  ConfirmNeed,
  Draft,
  Estimate,
  ImageAction,
  Message,
  PartialPreview,
  ReplyImage,
  ReplyTool,
  SearchHit,
  SendOptions,
  SessionActivity,
  SessionView
} from '@shared/chat'
import { assetSource, type Session } from '@shared/entities'
import type { Lineage, MessageAttachment } from '@shared/edits'
import { appError, toErrorInfo } from '@shared/errors'
import { gate } from '@shared/gate'
import { appliedExtras, coerceEffort, coerceImageOptions } from '@shared/options'
import { addCosts, byProvider, costOf, familyOf } from '@shared/pricing'
import {
  ZERO_COST,
  type Cost,
  type ModelInfo,
  type ModelRef,
  type UsageLine
} from '@shared/providers/types'
import type { AppSettings } from '@shared/types'
import { log } from '../core/logger'
import { coalesce } from '../core/ndjson'
import type { DownloadGrants } from '../core/net-guard'
import { downloadResult } from '../net/downloader'
import type { ProviderRegistry } from '../providers/registry'
import {
  ProviderError,
  type ChatContext,
  type ChatEvent,
  type ChatOutcome,
  type ChatRequest,
  type ContextImage,
  type ContextItem,
  type ImageDims,
  type ImageOptions,
  type ImageOutcome,
  type JobHandle,
  type Provider,
  type RequestSize,
  type ResultRef,
  type ToolCall,
  type VideoOutcome
} from '../providers/types'
import type { Database } from '../services/db'
import { buildContext, contextSize, imageHandles, resolveImage, type ImageLoader } from './context'
import type { ImageStore } from './image-store'
import type { JobJournal, JobRecord } from './jobs'
import { messagesPath, SessionLog } from './session-log'
import { isCopyOf, planBlocker, planInputs, type Plan } from '../edits/plan'
import { layered, lineageFor, meantWithoutLocation, requestInputs, sendIdIn } from '../edits/inputs'
import type { InputTokenMemory } from '../edits/input-memory'
import type { UploadStore } from '../edits/uploads'
import type { SpendLedger } from './spend'
import { CREATE_VIDEO, EDIT_IMAGE, parseArgs, toolDefs, toolGuidance } from './tools'

const MAX_TOOL_ROUNDS = 6

/** What an image card action may carry from its dialog. */
export interface ActionOptions {
  count?: number
  note?: string
  /** Copies you OK'd for its inputs (PNG, smaller), with a layer scaled to match. */
  copies?: { assetId: string; copyId: string; maskId?: string; markupId?: string }[]
  /** You OK'd the image the app found as the source of a built-in tool edit. */
  confirmInferred?: boolean
}
const MAX_RESULT_BYTES = 512 * 1024 * 1024

export interface ChatServiceDeps {
  dataDir: string
  roots: () => readonly string[]
  db: Database
  registry: ProviderRegistry
  settings: () => AppSettings
  images: ImageStore
  jobs: JobJournal
  spend: SpendLedger
  grants: DownloadGrants
  /** What your edits actually used for their input images (better estimates). */
  inputMemory?: InputTokenMemory
  /** Copies without location (Regenerate and card actions make one when needed). */
  uploads?: UploadStore
  now?: () => number
}

interface Live {
  abort: AbortController
  userId: string
  assistantId: string
  provider?: Provider
  handle?: JobHandle
  /** Why it's being stopped. */
  stopping?: 'stop' | 'now'
  /** The reply's last request was settled and the reply saved as done: nothing after that can fail it. */
  finished?: boolean
  /** The chat round or Direct request under way, and what was held for it. */
  current?: { jobId: string; hold: number }
}

interface Runtime {
  log: SessionLog
  live?: Live
  /** The queue doesn't move by itself (after a restart, or while a message waits for your OK). */
  paused: boolean
  /** Messages you confirmed (sent past the gate, except the daily cap). */
  confirmed: Set<string>
  /** Tool calls waiting for your OK. */
  waiters: Map<string, (ok: boolean) => void>
}

type TurnResult = { text: string; usage: UsageLine[]; cost: Cost }

export class ChatService {
  private readonly rts = new Map<string, Runtime>()
  private readonly opening = new Map<string, Promise<Runtime>>()
  private readonly activity = new Map<string, SessionActivity>()
  private readonly dirty = new Map<string, Set<string>>()
  private readonly removed = new Map<string, Set<string>>()
  private readonly changeListeners = new Set<(c: ChatChange) => void>()
  private readonly partialListeners = new Set<(p: PartialPreview) => void>()
  private readonly sessionListeners = new Set<() => void>()
  private readonly emitChanges = coalesce(() => this.flushChanges(), 50)
  private readonly emitSessions = coalesce(() => {
    for (const l of this.sessionListeners) l()
  }, 100)
  private readonly now: () => number
  private readonly loader: ImageLoader

  constructor(private readonly d: ChatServiceDeps) {
    // A job's hold goes when it's settled or ends (its cost is known, or it's over).
    d.jobs.onClose((id) => d.spend.release(holdKey(id)))
    this.now = d.now ?? Date.now
    this.loader = {
      bytesOf: (id) => d.images.bytesOf(id),
      mimeOf: (id) => d.db.assets.get(id)?.mime
    }
  }

  // ─── Events ─────────────────────────────────────────────────────────

  onChange(fn: (c: ChatChange) => void): () => void {
    this.changeListeners.add(fn)
    return () => this.changeListeners.delete(fn)
  }

  onPartial(fn: (p: PartialPreview) => void): () => void {
    this.partialListeners.add(fn)
    return () => this.partialListeners.delete(fn)
  }

  /** The sessions list or a session's activity changed. */
  onSessions(fn: () => void): () => void {
    this.sessionListeners.add(fn)
    return () => this.sessionListeners.delete(fn)
  }

  private touch(sid: string, ...ids: string[]): void {
    let s = this.dirty.get(sid)
    if (!s) this.dirty.set(sid, (s = new Set()))
    for (const id of ids) s.add(id)
    this.emitChanges()
  }

  private flushChanges(): void {
    const sids = new Set([...this.dirty.keys(), ...this.removed.keys()])
    for (const sid of sids) {
      const rt = this.rts.get(sid)
      const ids = this.dirty.get(sid) ?? new Set()
      const gone = this.removed.get(sid)
      const change: ChatChange = {
        sessionId: sid,
        messages: rt ? [...ids].map((id) => rt.log.get(id)).filter((m): m is Message => !!m) : [],
        ...(gone?.size ? { removed: [...gone] } : {}),
        ...(rt ? { queuePaused: rt.paused, busy: !!rt.live } : {})
      }
      for (const l of this.changeListeners) l(change)
    }
    this.dirty.clear()
    this.removed.clear()
  }

  private setActivity(sid: string, a: SessionActivity | null): void {
    if (a) this.activity.set(sid, a)
    else this.activity.delete(sid)
    this.emitSessions()
  }

  activities(): Record<string, SessionActivity> {
    return Object.fromEntries(this.activity)
  }

  /**
   * The file that really goes for an attachment. A copy meant to go without
   * location (by its marker or its history) is checked again from its bytes:
   * if it's found to hold location after all (made by an older check, say),
   * a fresh copy without it is made from it (same size, so a mask still
   * fits), or nothing is sent. Anything else goes as it is.
   */
  private async verifiedSend(
    a: Pick<MessageAttachment, 'assetId' | 'sendAssetId' | 'changes'>
  ): Promise<string> {
    const sendId = a.sendAssetId ?? a.assetId
    const get = (id: string) => this.d.db.assets.get(id)
    if (!this.d.uploads || !meantWithoutLocation(a, get)) return sendId
    const fresh = await this.d.uploads.refreshFacts(sendId)
    if (!fresh || !fresh.location) return sendId
    const copy = await this.d.uploads.withoutLocation(sendId)
    if (!copy || copy.facts.location)
      throw new Error(
        'A copy that should have had no location data still has some, and a clean copy couldn’t be made, so nothing was sent. Attach the image again.'
      )
    log.info('A copy meant to have no location data still had some: a clean copy was made')
    return copy.asset.id
  }

  /** The message's attachments as they really go (see verifiedSend), saved on it when one changed. */
  private async verifyAttachments(sid: string, rt: Runtime, user: Message): Promise<Message> {
    const atts = user.attachments
    if (!atts?.length) return user
    let changed = false
    const next: MessageAttachment[] = []
    for (const a of atts) {
      const sendId = await this.verifiedSend(a)
      if (sendId === (a.sendAssetId ?? a.assetId)) next.push(a)
      else {
        changed = true
        next.push({
          ...a,
          sendAssetId: sendId,
          changes: [...new Set([...(a.changes ?? []), 'no-location' as const])]
        })
      }
    }
    if (!changed) return user
    this.patch(sid, rt, user.id, (m) => ({ ...m, attachments: next }))
    return rt.log.get(user.id) ?? { ...user, attachments: next }
  }

  /** The newest image in a chat before a message (and the file that goes for it). */
  private newestImage(
    rt: Runtime,
    before: string
  ): { assetId: string; sentId: string } | undefined {
    const all = rt.log.list()
    const at = all.findIndex((m) => m.id === before)
    // Only the chat up to that message: a later attachment of the same image
    // (as another copy) never changes which file the guess points at.
    const list = at >= 0 ? all.slice(0, at + 1) : all
    const handles = imageHandles(list, before)
    const last = [...handles.keys()].at(-1)
    return last
      ? { assetId: last, sentId: sendIdIn(list, last, (id) => this.d.db.assets.get(id)) }
      : undefined
  }

  /** An image's bytes (the mask editor, copies made in the window). */
  async imageBytes(assetId: string): Promise<Uint8Array | null> {
    return (await this.d.images.bytesOf(assetId))?.bytes ?? null
  }

  /** You opened the session: "finished" and "failed" marks go. */
  markSeen(sid: string): void {
    const a = this.activity.get(sid)
    if (a === 'finished' || a === 'failed') this.setActivity(sid, null)
  }

  // ─── Sessions ───────────────────────────────────────────────────────

  private session(sid: string): Session {
    const s = this.d.db.sessions.get(sid)
    if (!s) throw new Error('That chat no longer exists (it may be in the Trash).')
    return s
  }

  private saveSession(s: Session): void {
    this.d.db.sessions.put(s)
    this.emitSessions()
  }

  createSession(projectId: string | null = null): Session {
    if (projectId && !this.d.db.projects.get(projectId))
      throw new Error('That project no longer exists.')
    const t = this.now()
    const s: Session = {
      id: randomUUID(),
      title: 'New chat',
      projectId,
      createdAt: t,
      updatedAt: t,
      messageCount: 0
    }
    this.saveSession(s)
    return s
  }

  renameSession(sid: string, title: string): Session {
    const clean = title.replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!clean) throw new Error('A chat needs a name.')
    const s = { ...this.session(sid), title: clean, titleEdited: true }
    this.saveSession(s)
    return s
  }

  setPinned(sid: string, pinned: boolean): Session {
    const s = { ...this.session(sid), pinned }
    this.saveSession(s)
    return s
  }

  setArchived(sid: string, archived: boolean): Session {
    const s = { ...this.session(sid), archived }
    this.saveSession(s)
    return s
  }

  moveSession(sid: string, projectId: string | null): Session {
    if (projectId && !this.d.db.projects.get(projectId))
      throw new Error('That project no longer exists.')
    const s = { ...this.session(sid), projectId }
    this.saveSession(s)
    return s
  }

  /** The session's own choices (over the global defaults). */
  setOverrides(sid: string, overrides: Partial<SendOptions>): Session {
    const s = { ...this.session(sid), overrides }
    this.saveSession(s)
    return s
  }

  /**
   * A new session with this one's messages up to `messageId` (all of them for
   * a duplicate). Images are shared (the same files); the provider's chain
   * isn't copied, so the copy rebuilds its context from its own messages.
   */
  async branchSession(sid: string, messageId: string | null): Promise<Session> {
    const src = this.session(sid)
    const rt = await this.open(sid)
    const all = rt.log.list().filter((m) => m.status !== 'queued' && m.status !== 'waiting')
    let upto = all
    if (messageId) {
      const i = all.findIndex((m) => m.id === messageId)
      if (i < 0) throw new Error('That message isn’t in this chat.')
      upto = all.slice(0, i + 1)
    }
    const t = this.now()
    const copy: Session = {
      id: randomUUID(),
      title: messageId ? `${src.title} (branch)` : `${src.title} (copy)`,
      titleEdited: true,
      projectId: src.projectId,
      createdAt: t,
      updatedAt: t,
      messageCount: upto.length,
      ...(src.overrides ? { overrides: src.overrides } : {}),
      branchedFrom: { sessionId: sid, messageId }
    }
    const log = await SessionLog.open(messagesPath(this.d.dataDir, copy.id), this.d.roots)
    const idMap = new Map<string, string>()
    for (const m of upto) idMap.set(m.id, randomUUID())
    for (const m of upto) {
      const status = m.status === 'sending' || m.status === 'streaming' ? 'interrupted' : m.status
      log.put({
        ...m,
        id: idMap.get(m.id)!,
        sessionId: copy.id,
        status,
        ...(m.replyTo ? { replyTo: idMap.get(m.replyTo) ?? m.replyTo } : {}),
        jobId: undefined
      })
    }
    await log.close()
    this.saveSession(copy)
    return copy
  }

  /** Stop anything running in a session (before it goes to the Trash). */
  async stopAll(sid: string): Promise<void> {
    const rt = this.rts.get(sid)
    if (!rt) return
    if (rt.live) {
      rt.live.stopping = 'stop'
      rt.live.abort.abort()
    }
    for (const w of rt.waiters.values()) w(false)
    rt.waiters.clear()
    await rt.log.close()
    this.rts.delete(sid)
  }

  /** A chat's messages file, removed after a permanent delete you confirmed. */
  async forgetSession(sid: string): Promise<void> {
    await this.stopAll(sid)
    const { unlink } = await import('node:fs/promises')
    await unlink(messagesPath(this.d.dataDir, sid)).catch(() => undefined)
    this.activity.delete(sid)
  }

  /** Search titles and messages. */
  async search(query: string, limit = 50): Promise<SearchHit[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return []
    const hits: SearchHit[] = []
    const sessions = this.d.db.sessions.list().sort((a, b) => b.updatedAt - a.updatedAt)
    for (const s of sessions) {
      if (hits.length >= limit) break
      const title = s.title.toLowerCase()
      if (words.every((w) => title.includes(w))) {
        hits.push({ sessionId: s.id, title: s.title, snippet: null })
        continue
      }
      const msgs = this.rts.get(s.id)?.log.list() ?? (await this.peek(s.id))
      for (const m of msgs) {
        const text = m.text.toLowerCase()
        if (!words.every((w) => text.includes(w) || title.includes(w))) continue
        const at = Math.max(0, text.indexOf(words[0]) - 40)
        const snippet = `${at > 0 ? '…' : ''}${m.text
          .slice(at, at + 120)
          .replace(/\s+/g, ' ')
          .trim()}${at + 120 < m.text.length ? '…' : ''}`
        hits.push({ sessionId: s.id, title: s.title, snippet, messageId: m.id })
        break
      }
    }
    return hits
  }

  /** A session's messages without keeping it open. */
  private async peek(sid: string): Promise<Message[]> {
    const { readNdjson } = await import('../core/ndjson')
    const { foldRows } = await import('./session-log')
    const { rows } = await readNdjson(messagesPath(this.d.dataDir, sid))
    return [...foldRows(rows).messages.values()]
  }

  // ─── Opening a session ──────────────────────────────────────────────

  /** A reply whose paid background job can be picked up (so it isn't marked interrupted). */
  private resumable(m: Message): boolean {
    if (m.role !== 'assistant') return false
    return this.d.jobs
      .forMessage(m.id)
      .some((j) => j.state === 'running' && !!j.handle && this.canResume(j))
  }

  /** Its provider can pick this request up again by its id. */
  private canResume(j: JobRecord): boolean {
    if (!j.handle) return false
    const p = this.d.registry.get(j.provider)
    return !!(j.op === 'chat'
      ? p?.chat?.resume
      : j.op === 'video'
        ? p?.video?.resume
        : p?.image?.resume)
  }

  private open(
    sid: string,
    resumable: (m: Message) => boolean = (m) => this.resumable(m)
  ): Promise<Runtime> {
    const rt = this.rts.get(sid)
    if (rt) return Promise.resolve(rt)
    const p = this.opening.get(sid)
    if (p) return p
    this.session(sid)
    const run = (async () => {
      const log = await SessionLog.open(messagesPath(this.d.dataDir, sid), this.d.roots, resumable)
      const queued = log.list().some((m) => m.status === 'queued' || m.status === 'waiting')
      const r: Runtime = { log, paused: queued, confirmed: new Set(), waiters: new Map() }
      this.rts.set(sid, r)
      return r
    })()
    this.opening.set(sid, run)
    return run.finally(() => this.opening.delete(sid))
  }

  async view(sid: string): Promise<SessionView> {
    const rt = await this.open(sid)
    return { sessionId: sid, messages: rt.log.list(), queuePaused: rt.paused, busy: !!rt.live }
  }

  // ─── Options and estimates ──────────────────────────────────────────

  /** The send options after the session's choices (Phase 5 puts the project's in between). */
  defaults(sid: string | null): SendOptions {
    const s = this.d.settings()
    const g = s.generation
    const base: SendOptions = {
      mode: g.mode,
      chatModel: s.chat.model,
      imageModel: g.imageModel,
      videoModel: g.videoModel,
      image: {
        size: g.size,
        quality: g.quality,
        count: g.count,
        format: g.format,
        background: g.background,
        partialImages: g.partialImages,
        extras: { ...g.extras }
      },
      reasoningEffort: s.chat.reasoningEffort,
      stream: g.stream
    }
    const o = sid ? this.d.db.sessions.get(sid)?.overrides : undefined
    return o ? { ...base, ...o, image: { ...base.image, ...(o.image ?? {}) } } : base
  }

  private imageOptions(
    send: SendOptions,
    info: ModelInfo | undefined,
    forEdit = false
  ): ImageOptions {
    const caps = info?.image
    if (!caps) return { count: Math.max(1, send.image.count), partialImages: 0, extras: {} }
    const c = coerceImageOptions(send.image, caps, info.label, forEdit).value
    return {
      size: c.size,
      ...(caps.qualities.length ? { quality: c.quality } : {}),
      count: c.count,
      format: c.format,
      background: c.background,
      partialImages: send.stream ? c.partialImages : 0,
      extras: appliedExtras(c, caps)
    }
  }

  private imageEstimate(
    ref: ModelRef,
    options: ImageOptions,
    promptChars: number,
    inputs: number | ImageDims[]
  ): Cost {
    const p = this.d.registry.get(ref.provider)
    const raw = p?.estimate.image?.(ref.model, options, promptChars, inputs)
    const lines = raw && Array.isArray(inputs) ? this.learnedInputs(ref, raw, inputs) : raw
    if (!lines) return { lines: [], usd: 0, unknown: true, estimated: true }
    return costOf(lines, this.d.registry.prices(), true)
  }

  /** An estimate's input-image line from your own edits with this model, when there are some. */
  private learnedInputs(ref: ModelRef, lines: UsageLine[], dims: ImageDims[]): UsageLine[] {
    return this.d.inputMemory ? this.d.inputMemory.adjust(ref, lines, dims) : lines
  }

  /**
   * What goes for a message's attachments, with the model that gets them:
   * the image model in Direct mode, and in Chat mode when the chat can make
   * images (otherwise only the chat model looks at them).
   */
  private plan(send: SendOptions, attachments: MessageAttachment[]): Plan {
    const chatInfo = this.d.registry.model(send.chatModel)
    const imageInfo = this.d.registry.model(send.imageModel)
    // Direct: the image model gets them. Chat: the chat model looks at them
    // (vision limits); a mask or markup goes only with the image model's edit,
    // so its limits apply then. Other edits are checked when the tool runs.
    const toImages =
      send.mode === 'direct' ||
      (!!imageInfo?.image &&
        attachments.some((a) => a.maskId || a.markupId) &&
        (!!chatInfo?.chat?.functionTools || this.nativeTool(send, chatInfo)))
    const opts = toImages && imageInfo ? this.imageOptions(send, imageInfo, true) : undefined
    return planInputs({
      attachments,
      get: (id) => this.d.db.assets.get(id),
      caps: toImages ? imageInfo?.image : undefined,
      label: toImages
        ? (imageInfo?.label ?? send.imageModel.model)
        : (chatInfo?.label ?? send.chatModel.model),
      format: opts?.format,
      edits: this.d.settings().edits
    })
  }

  /** The image sizes that go with a message (inputs, then the mask or markup). */
  private inputDims(attachments: MessageAttachment[] | undefined): ImageDims[] {
    if (!attachments?.length) return []
    return requestInputs(attachments, (id) => this.d.db.assets.get(id), this.loader).dims
  }

  private videoEstimate(ref: ModelRef): Cost {
    const p = this.d.registry.get(ref.provider)
    const lines = p?.estimate.video?.(ref.model, { extras: {} })
    if (!lines) return { lines: [], usd: 0, unknown: true, estimated: true }
    return costOf(lines, this.d.registry.prices(), true)
  }

  /** The estimate for sending `text` with these options now (shown next to Send). */
  async estimate(sid: string | null, draft: Draft): Promise<Estimate> {
    const send = draft
    const chatInfo = this.d.registry.model(send.chatModel)
    const imageInfo = this.d.registry.model(send.imageModel)
    const ctx =
      sid && this.d.db.sessions.get(sid)
        ? contextSize((await this.open(sid)).log.list())
        : { chars: 0, images: 0 }
    const attachments = draft.attachments ?? []
    const plan = attachments.length ? this.plan(send, attachments) : undefined
    const dims = this.inputDims(plan?.ordered)
    const opts = this.imageOptions(send, imageInfo, attachments.length > 0)
    let cost: Cost
    let includesImage = false
    if (send.mode === 'direct')
      cost = this.imageEstimate(send.imageModel, opts, draft.text.length, dims)
    else {
      const p = this.d.registry.get(send.chatModel.provider)
      const chatLines = p?.estimate.chat?.(
        send.chatModel.model,
        ctx.chars + draft.text.length + 2000,
        ctx.images + attachments.length
      )
      cost = chatLines
        ? costOf(chatLines, this.d.registry.prices(), true)
        : { lines: [], usd: 0, unknown: true, estimated: true }
      if (imageInfo?.image && (chatInfo?.chat?.functionTools || chatInfo?.chat?.nativeImageTool)) {
        includesImage = true
        cost = addCosts(
          cost,
          this.imageEstimate(
            send.imageModel,
            {
              ...opts,
              count: send.mode === 'chat' && this.native(send, chatInfo) ? 1 : opts.count
            },
            400,
            dims
          )
        )
      }
    }
    const settings = this.d.settings()
    const today = this.d.spend.today()
    const need = gate({ estimate: cost, spending: settings.spending, today })
    return {
      cost,
      ...(need ? { confirm: need } : {}),
      models:
        send.mode === 'direct'
          ? `Direct: ${imageInfo?.label ?? send.imageModel.model}`
          : `Chat: ${chatInfo?.label ?? send.chatModel.model} · Create: ${imageInfo?.label ?? send.imageModel.model}`,
      ...(includesImage ? { includesImage: true } : {}),
      ...(plan ? { inputs: plan.inputs } : {}),
      ...(plan && planBlocker(plan) ? { inputProblem: planBlocker(plan)! } : {}),
      ...(settings.spending.dailyCap.enabled
        ? { today: { usd: today.spent, capUsd: settings.spending.dailyCap.usd } }
        : {})
    }
  }

  // ─── Image card actions (Variations, Regenerate, Remove background) ─────

  /**
   * The message an image card action sends: always Direct (your words, not a
   * chat model's), with the image, through the usual estimate, gate, daily
   * cap and queue.
   *  - Variations: an edit of the image asking for a variation (OpenAI's
   *    variations endpoint is retired; its docs say to use edits instead).
   *  - Regenerate: the same request again. An edit repeats the same edit, with
   *    the same inputs, mask or markup and prompt; a new image repeats its prompt.
   *  - Remove background: an AI edit asking for a transparent background.
   */
  async actionDraft(base: SendOptions, action: ImageAction, o: ActionOptions = {}): Promise<Draft> {
    const src = this.d.db.assets.get(action.sourceId)
    if (!src) throw new Error('That image isn’t there any more.')
    const settings = this.d.settings()
    const note = (o.note ?? '').trim().slice(0, 2000)
    const get = (x: string) => this.d.db.assets.get(x)
    /**
     * One input, as it will go: a copy you OK'd in the dialog (PNG, smaller,
     * with its mask scaled to match), else the file that went last time;
     * and never a file with location data while "Remove location before
     * sending" is on (a copy without it is made now, or the action stops).
     */
    const input = async (
      id: string,
      role: 'edit' | 'reference',
      sent?: string,
      layer?: { maskId?: string; markupId?: string }
    ): Promise<MessageAttachment> => {
      const ok = o.copies?.find((c) => c.assetId === id)
      const okCopy = ok ? get(ok.copyId) : undefined
      let sendId = okCopy && isCopyOf(okCopy, id, get) ? okCopy.id : (sent ?? id)
      let maskId = layer?.maskId
      let markupId = layer?.markupId
      if (okCopy && sendId === okCopy.id) {
        // A layer scaled with the copy: only one made for that copy.
        const l = ok?.maskId ?? ok?.markupId
        const la = l ? get(l) : undefined
        if (la && la.layerFor === okCopy.id) {
          if (la.source === 'mask') maskId = la.id
          if (la.source === 'markup') markupId = la.id
        }
      }
      // The file is checked again first: a record from an older check (or
      // none) might say "no location" when the file has it. An upload that
      // can't be checked counts as "may have location" (an image a model
      // made never had any).
      const fresh = settings.edits.removeLocation
        ? ((await this.d.uploads?.refreshFacts(sendId)) ?? null)
        : null
      const sendAsset = get(sendId)
      const hasLocation = fresh
        ? fresh.location
        : (sendAsset?.facts?.location ?? (!!sendAsset && assetSource(sendAsset) === 'upload'))
      if (settings.edits.removeLocation && hasLocation) {
        // A copy of the file that goes (its size, so a mask scaled with it still fits).
        const copy = this.d.uploads ? await this.d.uploads.withoutLocation(sendId) : null
        if (!copy || copy.facts.location)
          throw new Error(
            fresh
              ? 'This image has location data and a copy without it couldn’t be made, so nothing was sent. Turn off “Remove location before sending” to send it as it is.'
              : 'This image couldn’t be checked for location data, so nothing was sent. Turn off “Remove location before sending” to send it as it is.'
          )
        sendId = copy.asset.id
      }
      return {
        assetId: id,
        role,
        ...(sendId !== id ? { sendAssetId: sendId } : {}),
        ...(role === 'edit' && maskId ? { maskId } : {}),
        ...(role === 'edit' && markupId ? { markupId } : {})
      }
    }
    const draft: Draft = { ...base, mode: 'direct', image: { ...base.image }, text: '', action }
    if (action.kind === 'variation') {
      draft.text = [
        'Make a variation of this image. Keep its subject, style and composition, and vary the details.',
        note
      ]
        .filter(Boolean)
        .join(' ')
      draft.image.count = Math.max(
        1,
        Math.min(10, Math.round(o.count ?? settings.edits.variationCount))
      )
      draft.attachments = [await input(src.id, 'edit')]
    } else if (action.kind === 'background') {
      const info = this.d.registry.model(base.imageModel)
      if (!info?.image?.backgrounds.includes('transparent'))
        throw new Error(
          `${info?.label ?? base.imageModel.model} can’t make transparent backgrounds. Pick a model that can (GPT-Image 2.5 or 2.6).`
        )
      draft.text = [
        'Remove the background: keep the subject exactly as it is, on a fully transparent background.',
        note
      ]
        .filter(Boolean)
        .join(' ')
      draft.image.background = 'transparent'
      if (!(info.image.alphaFormats ?? ['png', 'webp']).includes(draft.image.format))
        draft.image.format = 'png'
      draft.image.count = 1
      draft.attachments = [await input(src.id, 'edit')]
    } else {
      // Regenerate: the same model and options it was made with, when they're still there.
      if (src.imageRef && this.d.registry.model(src.imageRef)) draft.imageModel = src.imageRef
      const opt = (src.options ?? {}) as Record<string, unknown>
      for (const k of ['size', 'quality', 'format', 'background'] as const)
        if (typeof opt[k] === 'string') draft.image[k] = opt[k] as string
      draft.image.count = 1
      const lin = src.lineage
      if (lin?.inputIds.length) {
        // The chat's built-in tool said "edit" without saying which image: the
        // app's guess is used only after you OK it.
        if (lin.inferred && !o.confirmInferred)
          throw new Error(
            'The chat’s image tool didn’t say which image it edited. Confirm the image the app found (the newest one before it) to regenerate from it.'
          )
        const editKinds = ['edit', 'mask', 'markup', 'variation', 'background', 'regenerate']
        draft.attachments = []
        for (const [i, id] of lin.inputIds.entries()) {
          const first = i === 0 && editKinds.includes(lin.kind)
          draft.attachments.push(
            await input(
              id,
              first ? 'edit' : 'reference',
              lin.sentIds?.[i],
              first ? { maskId: lin.maskId, markupId: lin.markupId } : undefined
            )
          )
        }
        // The prompt the image model got (a chat model may have rewritten yours).
        draft.text = src.revisedPrompt ?? src.prompt ?? ''
      } else draft.text = src.revisedPrompt ?? src.prompt ?? ''
      if (!draft.text.trim()) throw new Error('This image has no prompt to repeat.')
    }
    return draft
  }

  /** The estimate for an image card action (shown before it's sent). */
  async estimateAction(
    sid: string,
    base: SendOptions,
    action: ImageAction,
    o: ActionOptions = {}
  ): Promise<Estimate> {
    return this.estimate(sid, await this.actionDraft(base, action, o))
  }

  /** Send an image card action (into the queue like any message). */
  async runAction(
    sid: string,
    base: SendOptions,
    action: ImageAction,
    o: ActionOptions = {}
  ): Promise<Message> {
    return this.send(sid, await this.actionDraft(base, action, o))
  }

  /** The chat model drives its provider's own image tool with this image model. */
  private native(send: SendOptions, chatInfo: ModelInfo | undefined): boolean {
    // With the daily cap on, images go through the app's own tools: their
    // prompt is known before each image request is sent, so its cost is
    // bounded exactly (the built-in tool's prompt, written by the chat model,
    // has no documented limit).
    return !this.capOn() && this.nativeTool(send, chatInfo)
  }

  /** The chat model can drive its provider's own image tool with this image model (cap or not). */
  private nativeTool(send: SendOptions, chatInfo: ModelInfo | undefined): boolean {
    const tool = chatInfo?.chat?.nativeImageTool
    if (!tool || send.imageModel.provider !== send.chatModel.provider) return false
    return tool.imageModels.some(
      (m) => m === send.imageModel.model || m === familyOf(send.imageModel.model)
    )
  }

  // ─── Sending and the queue ──────────────────────────────────────────

  private checkDraft(draft: Draft): void {
    if (!draft.text.trim()) throw new Error('Write something first.')
    if (draft.text.length > 100_000) throw new Error('That message is too long.')
    const chat = this.d.registry.get(draft.chatModel.provider)
    const image = this.d.registry.get(draft.imageModel.provider)
    if (draft.mode === 'chat' && !chat?.chat) throw new Error('Pick a chat model.')
    if (draft.mode === 'direct' && !image?.image) throw new Error('Pick an image model.')
    if (draft.mode === 'chat' && !chat?.hasKey())
      throw new Error(`Add a ${chat?.info.label ?? ''} key in Settings first.`)
    if (draft.mode === 'direct' && !image?.hasKey())
      throw new Error(`Add a ${image?.info.label ?? ''} key in Settings first.`)
    // Attached images go only as they'll really be sent: nothing is converted
    // or made smaller here (the window makes those copies, with your OK).
    if (draft.attachments?.length) {
      const blocker = planBlocker(this.plan(draft, draft.attachments))
      if (blocker) throw new Error(blocker)
    }
  }

  /** Send a message: now if the chat is free, or into the queue while a reply is under way. */
  async send(sid: string, draft: Draft): Promise<Message> {
    this.checkDraft(draft)
    const rt = await this.open(sid)
    const t = this.now()
    const queued = rt.log.list().filter((m) => m.status === 'queued' || m.status === 'waiting')
    const order = Math.max(0, ...queued.map((m) => m.queueOrder ?? 0)) + 1
    const { text, steer, attachments, action, ...send } = draft
    const plan = attachments?.length ? this.plan(send, attachments) : undefined
    // Each attachment records what its copy changed (from the copy itself), so
    // later turns know which file is the one without location.
    const ordered = (plan?.ordered ?? []).map((a, i) => {
      const ch = plan!.inputs[i]?.changes
      return ch?.length ? { ...a, changes: ch } : a
    })
    const m: Message = {
      id: randomUUID(),
      sessionId: sid,
      role: 'user',
      createdAt: t,
      updatedAt: t,
      status: 'queued',
      text: text.trim(),
      send,
      ...(ordered.length ? { attachments: ordered } : {}),
      ...(action ? { action } : {}),
      queueOrder: order,
      // Only meaningful while a reply is under way (otherwise it's sent now anyway).
      ...(steer && rt.live ? { steer: true } : {})
    }
    rt.log.put(m)
    this.touch(sid, m.id)
    const s = this.session(sid)
    const first = !rt.log.list().some((x) => x.role === 'user' && x.id !== m.id)
    this.saveSession({
      ...s,
      updatedAt: t,
      messageCount: rt.log.list().length,
      ...(first && !s.titleEdited ? { title: autoTitle(m.text) } : {})
    })
    // A message you send now (with nothing ahead of it) goes even if the queue was paused.
    if (!rt.live && !queued.length) rt.paused = false
    await rt.log.flush()
    void this.pump(sid)
    return rt.log.get(m.id) ?? m
  }

  /** Change a queued message's text. */
  async editQueued(sid: string, id: string, text: string): Promise<void> {
    const rt = await this.open(sid)
    const m = rt.log.get(id)
    if (!m || (m.status !== 'queued' && m.status !== 'waiting'))
      throw new Error('Only waiting messages can be changed.')
    if (!text.trim()) throw new Error('Write something first.')
    rt.log.put({ ...m, text: text.trim(), updatedAt: this.now() })
    rt.confirmed.delete(id)
    this.touch(sid, id)
  }

  async removeQueued(sid: string, id: string): Promise<void> {
    const rt = await this.open(sid)
    const m = rt.log.get(id)
    if (!m || (m.status !== 'queued' && m.status !== 'waiting'))
      throw new Error('Only waiting messages can be removed.')
    rt.log.remove(id)
    let gone = this.removed.get(sid)
    if (!gone) this.removed.set(sid, (gone = new Set()))
    gone.add(id)
    this.emitChanges()
    if (!rt.log.list().some((x) => x.status === 'waiting')) {
      if (this.activity.get(sid) === 'waiting') this.setActivity(sid, null)
    }
    void this.pump(sid)
  }

  /** Let the queue move again (after a restart, or after a message waited). */
  async resumeQueue(sid: string): Promise<void> {
    const rt = await this.open(sid)
    rt.paused = false
    // A message that waited for the daily cap is checked again.
    for (const m of rt.log.list())
      if (m.status === 'waiting' && m.confirm?.blocked) {
        rt.log.put({ ...m, status: 'queued', confirm: undefined, updatedAt: this.now() })
        this.touch(sid, m.id)
      }
    this.touch(sid)
    void this.pump(sid)
  }

  /** Stop the reply under way (its text so far is kept). */
  async stop(sid: string): Promise<void> {
    const rt = this.rts.get(sid)
    if (!rt?.live) return
    rt.live.stopping = 'stop'
    // The queue waits after a Stop (you may not want the next one either).
    rt.paused = rt.log.list().some((m) => m.status === 'queued')
    rt.live.abort.abort()
    for (const w of rt.waiters.values()) w(false)
  }

  /** Stop the reply under way and send this queued message next. */
  async stopAndSendNow(sid: string, id: string): Promise<void> {
    const rt = await this.open(sid)
    const m = rt.log.get(id)
    if (!m || (m.status !== 'queued' && m.status !== 'waiting'))
      throw new Error('That message isn’t waiting.')
    const first =
      Math.min(
        ...rt.log
          .list()
          .filter((x) => x.status === 'queued' || x.status === 'waiting')
          .map((x) => x.queueOrder ?? 0)
      ) - 1
    rt.log.put({
      ...m,
      status: 'queued',
      confirm: undefined,
      queueOrder: first,
      updatedAt: this.now()
    })
    this.touch(sid, id)
    rt.paused = false
    if (rt.live) {
      rt.live.stopping = 'now'
      rt.live.abort.abort()
      for (const w of rt.waiters.values()) w(false)
    } else void this.pump(sid)
  }

  /**
   * Your answer to "needs your OK": for a waiting message (`key` null) or a
   * tool call in a reply (`key`: its key).
   */
  async confirm(sid: string, messageId: string, key: string | null, ok: boolean): Promise<void> {
    const rt = await this.open(sid)
    if (key) {
      const w = rt.waiters.get(`${messageId}:${key}`)
      if (w) w(ok)
      return
    }
    const m = rt.log.get(messageId)
    if (!m || m.status !== 'waiting') return
    if (!ok) {
      await this.removeQueued(sid, messageId)
      return
    }
    if (m.confirm?.blocked)
      throw new Error(
        'The daily cap is a hard stop: raise it in Settings → Billing & budget first.'
      )
    rt.confirmed.add(messageId)
    rt.log.put({ ...m, status: 'queued', confirm: undefined, updatedAt: this.now() })
    rt.paused = false
    this.touch(sid, messageId)
    if (this.activity.get(sid) === 'waiting') this.setActivity(sid, null)
    void this.pump(sid)
  }

  /** Start the next queued message, if the chat is free and the queue moves. */
  private async pump(sid: string): Promise<void> {
    const rt = this.rts.get(sid)
    if (!rt || rt.live || rt.paused) return
    const next = rt.log
      .list()
      .filter((m) => m.role === 'user' && (m.status === 'queued' || m.status === 'waiting'))
      // "Send now" messages go first, then the queue in order.
      .sort(
        (a, b) => Number(!!b.steer) - Number(!!a.steer) || (a.queueOrder ?? 0) - (b.queueOrder ?? 0)
      )[0]
    if (!next) return
    if (next.status === 'waiting') {
      rt.paused = true
      this.touch(sid)
      return
    }
    // The gate runs now, when it's actually sent (the daily cap is checked even if you confirmed).
    const est = await this.estimate(sid, {
      ...next.send!,
      text: next.text,
      attachments: next.attachments
    })
    const need =
      this.capBlock(est.cost) ??
      (est.confirm && !est.confirm.blocked && !rt.confirmed.has(next.id) ? est.confirm : undefined)
    if (need) {
      rt.log.put({
        ...next,
        status: 'waiting',
        confirm: need,
        estimate: est.cost,
        updatedAt: this.now()
      })
      rt.paused = true
      this.touch(sid, next.id)
      this.setActivity(sid, 'waiting')
      return
    }
    if (rt.live) return
    rt.confirmed.delete(next.id)
    await this.startTurn(sid, rt, next, est.cost)
  }

  /** Retry a reply that stopped, failed or was interrupted. A paid background reply is resumed first (free). */
  retry(sid: string, assistantId: string): Promise<void> {
    // Serialized per chat: a second Retry arriving at once finds the first under
    // way (or finished) and never starts another paid request.
    return this.locked(`retry:${sid}`, () => this.retryNow(sid, assistantId))
  }

  private async retryNow(sid: string, assistantId: string): Promise<void> {
    const rt = await this.open(sid)
    if (rt.live) throw new Error('Wait for the reply under way, or stop it first.')
    const a = rt.log.get(assistantId)
    if (!a || a.role !== 'assistant') throw new Error('That reply isn’t in this chat.')
    const user = a.replyTo ? rt.log.get(a.replyTo) : undefined
    if (!user?.send) throw new Error('The message it answered isn’t there any more.')
    // Only a reply that stopped, failed or was interrupted can be retried: a
    // late second Retry (after the first finished it) never sends anything.
    if (a.status !== 'failed' && a.status !== 'interrupted' && a.status !== 'stopped')
      throw new Error('That reply has finished: there’s nothing to retry.')
    // A request that completed (its settlement is in the journal) but wasn't
    // finished off: it's finished from there, never sent again.
    const settled = this.d.jobs
      .forMessage(a.id)
      .find(
        (j) =>
          j.settle && (j.state === 'running' || j.state === 'unknown' || j.state === 'submitting')
      )
    if (settled) {
      await this.finishSettled(settled)
      return
    }
    // A background reply that may still be at the provider: pick it up instead of paying again.
    const job = this.d.jobs
      .forMessage(a.id)
      .filter(
        (j) =>
          j.handle &&
          (!a.costJobs?.includes(j.id) || j.unsaved) &&
          (j.state === 'running' || j.state === 'unknown' || j.state === 'failed')
      )
      .sort((x, y) => y.createdAt - x.createdAt)[0]
    if (job && this.canResume(job) && a.charged === 'maybe') {
      await this.resumeJob(job)
      return
    }
    const est = await this.estimate(sid, {
      ...user.send,
      text: user.text,
      attachments: user.attachments
    })
    const need = gate({
      estimate: est.cost,
      spending: this.d.settings().spending,
      today: this.d.spend.today(),
      mayChargeAgain: a.charged === 'maybe'
    })
    if (need && (need.blocked || !rt.confirmed.has(`retry:${a.id}`))) {
      rt.log.put({ ...a, confirm: need, updatedAt: this.now() })
      this.touch(sid, a.id)
      return
    }
    rt.confirmed.delete(`retry:${a.id}`)
    rt.log.put({ ...a, confirm: undefined, updatedAt: this.now() })
    await this.startTurn(sid, rt, user, est.cost)
  }

  /** "Retry anyway" after the retry's warning. */
  async confirmRetry(sid: string, assistantId: string, ok: boolean): Promise<void> {
    const rt = await this.open(sid)
    const a = rt.log.get(assistantId)
    if (!a) return
    if (!ok) {
      rt.log.put({ ...a, confirm: undefined, updatedAt: this.now() })
      this.touch(sid, a.id)
      return
    }
    if (a.confirm?.blocked)
      throw new Error(
        'The daily cap is a hard stop: raise it in Settings → Billing & budget first.'
      )
    rt.confirmed.add(`retry:${a.id}`)
    await this.retry(sid, assistantId)
  }

  // ─── A turn ─────────────────────────────────────────────────────────

  private async startTurn(sid: string, rt: Runtime, user: Message, estimate: Cost): Promise<void> {
    const t = this.now()
    // A message that waited in the queue takes its place in the chat when it's sent.
    const wasQueued = user.status === 'queued' || user.status === 'waiting'
    rt.log.put({
      ...user,
      status: 'done',
      queueOrder: undefined,
      steer: undefined,
      confirm: undefined,
      estimate,
      updatedAt: t,
      ...(wasQueued ? { createdAt: t } : {})
    })
    const asst: Message = {
      id: randomUUID(),
      sessionId: sid,
      role: 'assistant',
      createdAt: t + 1,
      updatedAt: t + 1,
      status: 'sending',
      text: '',
      replyTo: user.id,
      items: []
    }
    rt.log.put(asst)
    const live: Live = {
      abort: new AbortController(),
      userId: user.id,
      assistantId: asst.id
    }
    rt.live = live
    this.d.spend.reserve(asst.id, estimate.usd)
    this.touch(sid, user.id, asst.id)
    this.setActivity(sid, 'busy')
    await rt.log.flush().catch(() => undefined)
    void this.runTurn(sid, rt, user, asst.id, live)
  }

  /**
   * The daily cap against today's spend and what's reserved right now. Called
   * synchronously just before a request reserves its estimate, so an earlier
   * OK (or another chat's spending meanwhile) can never get past the cap.
   */
  private capBlock(cost: Cost): ConfirmNeed | null {
    const spending = { ...this.d.settings().spending, askAboveUsd: Number.POSITIVE_INFINITY }
    if (spending.dailyCap.enabled && this.d.spend.unreadable)
      return {
        reason: 'daily-cap',
        estimateUsd: cost.usd,
        limitUsd: spending.dailyCap.usd,
        blocked: true,
        message:
          'The spending record couldn’t be read, so today’s spend isn’t known and your daily cap can’t be checked. Nothing is sent until it can be read (restart the app; check the data folder’s db\\spend.ndjson).'
      }
    // A price that isn't known is blocked too (the gate's hard stop), never just asked about.
    const n = gate({ estimate: cost, spending, today: this.d.spend.today() })
    return n?.blocked ? n : null
  }

  /** Serialized by key: one settlement of a request at a time (two Retries can't count it twice). */
  private readonly locks = new Map<string, Promise<unknown>>()
  private locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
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
  private keepHold(jobId: string, hold: number): void {
    const j = this.d.jobs.get(jobId)
    if (!j || j.settle || !(hold > 0)) return
    if (j.state === 'running' || j.state === 'unknown' || j.state === 'submitting')
      this.d.spend.reserve(holdKey(jobId), hold)
  }

  /** A "Send now" message is waiting to go in at the next step. */
  private steerWaiting(rt: Runtime): boolean {
    return rt.log.list().some((m) => m.role === 'user' && m.status === 'queued' && m.steer)
  }

  /** The daily cap is on (its checks use upper bounds, not estimates). */
  private capOn(): boolean {
    return this.d.settings().spending.dailyCap.enabled
  }

  /** What a chat request holds, for an upper bound (UTF-8 bytes, items, images with their sizes). */
  private requestBound(req: ChatRequest): RequestSize {
    let bytes = Buffer.byteLength(req.instructions) + Buffer.byteLength(JSON.stringify(req.tools))
    const images: ImageDims[] = []
    for (const c of req.context) {
      for (const i of c.images) images.push(this.dims(i.assetId))
      if (c.role === 'tool') bytes += Buffer.byteLength(c.name) + Buffer.byteLength(c.output)
      else bytes += Buffer.byteLength(c.text)
      if (c.role === 'assistant') bytes += Buffer.byteLength(JSON.stringify(c.toolCalls))
    }
    return { bytes, items: req.context.length + 1, images }
  }

  private dims(assetId: string): ImageDims {
    const a = this.d.db.assets.get(assetId)
    return { width: a?.width, height: a?.height }
  }

  /** An image request's upper bound (the daily cap), or its estimate when the provider gives none. */
  private imageBound(
    ref: ModelRef,
    opts: ImageOptions,
    promptBytes: number,
    inputs: ImageDims[],
    estimate: Cost
  ): Cost {
    const bound = this.d.registry.get(ref.provider)?.estimate.imageBound
    // A provider with no bounds at all: its estimate. One that can't bound this model: unknown (blocked).
    if (!bound) return estimate
    const lines = bound(ref.model, opts, promptBytes, inputs)
    return lines ? costOf(lines, this.d.registry.prices(), true) : { ...estimate, unknown: true }
  }

  /**
   * A chat request's upper bound for the daily cap (its input, and the output
   * price per token), or null when the provider gives none. Never with the
   * built-in image tool: with the cap on it isn't used (see native()).
   */
  private roundBound(send: SendOptions, req: ChatRequest): Cost | null {
    const size = this.requestBound(req)
    const lines = this.d.registry
      .get(send.chatModel.provider)
      ?.estimate.chatBound?.(send.chatModel.model, size)
    if (!lines) return null
    return costOf(lines, this.d.registry.prices(), true)
  }

  /**
   * Hold a request's estimate against the daily cap just before it's sent. What
   * the key held before is let go first (the turn's whole estimate gives way to
   * each request's own), and nothing awaits in between, so another chat can't
   * slip past the cap at the same moment. Returns the block when the cap stops it.
   */
  private claim(key: string, cost: Cost): ConfirmNeed | null {
    this.d.spend.release(key)
    const block = this.capBlock(cost)
    if (!block) this.d.spend.reserve(key, cost.usd)
    return block
  }

  /**
   * A completed request's cost, counted once by its journal id (a request picked
   * up again after a restart is never counted twice): in the ledger and the
   * session, and in the reply's own total.
   */
  private async charge(
    sid: string,
    rt: Runtime,
    asstId: string,
    jobId: string,
    cost: Cost,
    at?: number
  ): Promise<void> {
    return this.locked(`charge:${jobId}`, () => this.chargeOnce(sid, rt, asstId, jobId, cost, at))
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
  private async settle(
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
   * A request the journal says completed (its settlement was written), found
   * open at start or on Retry: its cost is counted (once), its reply gets the
   * status it reached, and it's closed, or fetched again when some of its
   * results weren't saved. Never sent again.
   */
  private finishSettled(job: JobRecord): Promise<void> {
    return this.locked(`finish:${job.id}`, async () => {
      // As it is now: a second Retry finds it already finished.
      const now = this.d.jobs.get(job.id)
      if (!now || !['running', 'unknown', 'submitting'].includes(now.state)) return
      await this.finishSettledNow(now)
    })
  }

  private async finishSettledNow(job: JobRecord): Promise<void> {
    const sid = job.sessionId
    const rt = await this.open(sid, (m) => m.id === job.messageId)
    const a = rt.log.get(job.messageId)
    if (!a || !job.settle) {
      await this.d.jobs.end(job.id, 'done')
      return
    }
    // On the day it completed (not the day it's put right).
    await this.charge(sid, rt, a.id, job.id, job.settle.cost, job.settle.at)
    if (job.settle.final) {
      if (a.status !== 'done') this.patch(sid, rt, a.id, finished)
    } else if (a.status === 'streaming' || a.status === 'sending')
      this.patch(sid, rt, a.id, (m) => ({ ...m, status: 'interrupted', charged: 'maybe' }))
    await rt.log.flush()
    if (job.unsaved && job.handle && this.canResume(job)) return this.resumeJob(job)
    await this.d.jobs.end(job.id, 'done')
    this.touch(sid)
  }

  /**
   * The daily cap as a hard stop for a chat request: its input (and built-in
   * image) estimate, plus as many output and reasoning tokens as what's left
   * allows (the request carries that bound). What's held is the worst case.
   */
  private claimChat(
    key: string,
    estimate: Cost,
    bound: Cost | null,
    modelMax: number | undefined
  ): { block?: ConfirmNeed; maxOutputTokens?: number; held?: number } {
    this.d.spend.release(key)
    const cap = this.d.settings().spending.dailyCap
    // With the cap on, its checks use the upper bound (or the estimate, when the provider gives none).
    const est = cap.enabled && bound ? bound : estimate
    if (cap.enabled && est.unknown) return { block: this.capBlock(est)! }
    const out = est.lines.find(
      (l) => l.unit === 'output_token' && typeof l.usd === 'number' && l.usd > 0 && l.quantity > 0
    )
    if (!cap.enabled || !out) {
      const block = this.capBlock(est)
      if (!block) this.d.spend.reserve(key, est.usd)
      return block ? { block } : { held: est.usd }
    }
    const perToken = out.usd! / out.quantity
    const fixed = est.usd - out.usd!
    const t = this.d.spend.today()
    const room = cap.usd - t.spent - t.reserved - fixed
    const tokens = Math.min(modelMax ?? Number.POSITIVE_INFINITY, Math.floor(room / perToken))
    if (!(tokens >= MIN_OUTPUT_TOKENS)) {
      const block = this.capBlock({ ...est, usd: fixed + MIN_OUTPUT_TOKENS * perToken })
      if (block) return { block }
    }
    const allowed = Math.max(MIN_OUTPUT_TOKENS, tokens)
    this.d.spend.reserve(key, fixed + allowed * perToken)
    return { maxOutputTokens: allowed, held: fixed + allowed * perToken }
  }

  /** Results of a paid request that couldn't be saved: kept for later when the provider can hand them over again. */
  private keepUnsaved(
    sid: string,
    rt: Runtime,
    asstId: string,
    job: JobRecord,
    failed: number
  ): boolean {
    // The record as it is now (the provider's id arrived after the request began).
    if (!failed || !this.canResume(this.d.jobs.get(job.id) ?? job)) return false
    this.patch(sid, rt, asstId, (m) => ({
      ...m,
      notices: [...(m.notices ?? []).filter((n) => n !== UNSAVED), UNSAVED]
    }))
    return true
  }

  /**
   * What the next chat request is likely to cost (with the built-in image, when
   * it's on): sized from the request itself, with every tool call, tool result
   * and image in it (not just what the chat shows).
   */
  private roundEstimate(
    send: SendOptions,
    req: ChatRequest,
    native: boolean,
    opts: ImageOptions,
    inputs: ImageDims[] = []
  ): Cost {
    const size = requestSize(req)
    const lines = this.d.registry
      .get(send.chatModel.provider)
      ?.estimate.chat?.(send.chatModel.model, size.chars + 2000, size.images)
    let cost: Cost = lines
      ? costOf(lines, this.d.registry.prices(), true)
      : { lines: [], usd: 0, unknown: true, estimated: true }
    if (native)
      cost = addCosts(cost, this.imageEstimate(send.imageModel, { ...opts, count: 1 }, 400, inputs))
    return cost
  }

  private capError(block: ConfirmNeed): ProviderError {
    return new ProviderError(appError('spend_limit', 'Daily cap reached', block.message), 'no')
  }

  /** Update the assistant message (and tell the window). */
  private patch(
    sid: string,
    rt: Runtime,
    id: string,
    fn: (m: Message) => Message,
    sync = true
  ): Message | undefined {
    const m = rt.log.get(id)
    if (!m) return undefined
    const next = { ...fn(m), updatedAt: this.now() }
    rt.log.put(next, sync)
    this.touch(sid, id)
    return next
  }

  private patchItem(
    sid: string,
    rt: Runtime,
    id: string,
    key: string,
    fn: (i: ReplyImage | ReplyTool) => ReplyImage | ReplyTool,
    sync = true
  ): void {
    this.patch(
      sid,
      rt,
      id,
      (m) => ({ ...m, items: (m.items ?? []).map((i) => (i.key === key ? fn(i) : i)) }),
      sync
    )
  }

  private addItem(sid: string, rt: Runtime, id: string, item: ReplyImage | ReplyTool): void {
    this.patch(sid, rt, id, (m) => ({
      ...m,
      items: (m.items ?? []).some((i) => i.key === item.key) ? m.items : [...(m.items ?? []), item]
    }))
  }

  private async runTurn(
    sid: string,
    rt: Runtime,
    user: Message,
    asstId: string,
    live: Live,
    resume?: JobRecord
  ): Promise<void> {
    const send = user.send!
    let result: TurnResult | undefined
    try {
      // The files that go, checked first (a copy meant to have no location never goes with some).
      if (!resume) user = await this.verifyAttachments(sid, rt, user)
      result =
        send.mode === 'direct'
          ? await this.runDirect(sid, rt, user, asstId, live)
          : await this.runChat(sid, rt, user, asstId, live, resume)
      this.patch(sid, rt, asstId, (m) => ({
        ...m,
        status: 'done',
        cost: m.cost ?? result!.cost,
        charged: undefined,
        jobId: undefined,
        error: undefined
      }))
      this.setActivity(sid, 'finished')
    } catch (err) {
      if (live.finished) {
        // Its last request was settled and the reply saved: what failed after
        // that (closing the journal entry, tidying up) doesn't change it.
        log.warn(`After the reply was saved: ${(err as Error)?.message ?? String(err)}`)
        this.setActivity(sid, 'finished')
        return
      }
      const stopped = live.abort.signal.aborted && live.stopping
      const pe = err instanceof ProviderError ? err : undefined
      const info = pe?.info ?? toErrorInfo(err, 'The reply failed')
      if (stopped) {
        // Stop it at the provider too, where it can be (a background reply).
        if (live.handle && live.provider?.chat?.cancel)
          await live.provider.chat.cancel(live.handle).catch(() => undefined)
      } else log.warn(`Reply failed (${info.kind}): ${info.title}`)
      // The chat model refused the reasoning effort: this chat's choice moves to
      // the nearest allowed one (the provider remembers the refusal for a week).
      const refused = info.effortRefused
      if (refused) {
        const s = this.d.db.sessions.get(sid)
        const o = s?.overrides
        if (s && o?.reasoningEffort === refused.effort && o.chatModel?.model === refused.model)
          this.setOverrides(sid, { ...o, reasoningEffort: refused.next })
      }
      this.patch(sid, rt, asstId, (m) => ({
        ...m,
        status: stopped ? 'stopped' : 'failed',
        ...(stopped ? {} : { error: info }),
        // "Not charged" only when nothing in this reply was: earlier requests were paid.
        charged: pe?.charged === 'no' && !m.costJobs?.length ? 'no' : 'maybe',
        items: (m.items ?? []).map((i) =>
          i.type === 'image' && i.status === 'pending'
            ? { ...i, status: 'failed' as const }
            : i.type === 'tool' && (i.status === 'running' || i.status === 'waiting')
              ? { ...i, status: 'cancelled' as const }
              : i
        )
      }))
      this.setActivity(sid, stopped ? null : 'failed')
    } finally {
      // A chat round or Direct request whose job is left open (it may still be
      // running at the provider) keeps what was held for it.
      if (live.current) this.keepHold(live.current.jobId, live.current.hold)
      this.d.spend.release(asstId)
      if (rt.live === live) rt.live = undefined
      const s = this.d.db.sessions.get(sid)
      if (s) this.saveSession({ ...s, updatedAt: this.now(), messageCount: rt.log.list().length })
      if (rt.log.large) await rt.log.compact().catch(() => undefined)
      await rt.log.flush().catch(() => undefined)
      this.touch(sid)
      void this.pump(sid)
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

  /** A chat context bound to this reply. */
  private chatContext(
    sid: string,
    rt: Runtime,
    asstId: string,
    live: Live,
    jobId: string,
    req: {
      imageModel?: ModelRef
      chatModel: ModelRef
      prompt: string
      lineage?: Lineage | null
      /** The newest image in the chat before this reply (what a built-in "edit" most likely changed). */
      editParent?: { assetId: string; sentId: string }
    }
  ): ChatContext & { roundText: () => string } {
    let roundText = ''
    let n = (rt.log.get(asstId)?.items ?? []).filter((i) => i.type === 'image').length
    const pending = new Map<string, Promise<void>>()
    const failures = { n: 0 }
    const emit = (e: ChatEvent): void => {
      const m = rt.log.get(asstId)
      if (!m) return
      if (m.status === 'sending')
        this.patch(sid, rt, asstId, (x) => ({ ...x, status: 'streaming' }))
      switch (e.type) {
        case 'text':
          roundText += e.delta
          rt.log.appendText(asstId, e.delta)
          this.touch(sid, asstId)
          return
        case 'text-replace':
          this.patch(sid, rt, asstId, (x) => ({ ...x, text: e.text }))
          return
        case 'image-start':
          this.addItem(sid, rt, asstId, {
            type: 'image',
            key: e.key,
            at: rt.log.get(asstId)!.text.length,
            status: 'pending',
            ...(req.imageModel ? { model: req.imageModel } : {})
          })
          return
        case 'image-partial':
          for (const l of this.partialListeners)
            l({
              sessionId: sid,
              messageId: asstId,
              key: e.key,
              index: e.index,
              dataUrl: `data:${e.image.mime};base64,${Buffer.from(e.image.bytes).toString('base64')}`
            })
          return
        case 'image-done': {
          const existing = rt.log.get(asstId)?.items?.find((i) => i.key === e.key)
          if (existing?.type === 'image' && existing.status === 'done') return
          if (!existing)
            this.addItem(sid, rt, asstId, {
              type: 'image',
              key: e.key,
              at: rt.log.get(asstId)!.text.length,
              status: 'pending',
              model: e.model
            })
          const s = this.session(sid)
          const save = this.d.images
            .save({
              bytes: e.image.bytes,
              mime: e.image.mime,
              sessionId: sid,
              messageId: asstId,
              sessionTitle: s.title,
              projectName: s.projectId ? this.d.db.projects.get(s.projectId)?.name : undefined,
              n: ++n,
              prompt: req.prompt,
              revisedPrompt: e.revisedPrompt,
              imageRef: e.model,
              chatRef: req.chatModel,
              options: { size: e.size, quality: e.quality, background: e.background },
              ...((): { parentId?: string | null; lineage?: Lineage } => {
                if (req.lineage) return { parentId: req.lineage.parentId, lineage: req.lineage }
                // The tool reports "edit" but not which image: the newest one, marked inferred.
                if (e.action === 'edit' && req.editParent)
                  return {
                    parentId: req.editParent.assetId,
                    lineage: {
                      kind: 'edit',
                      parentId: req.editParent.assetId,
                      inputIds: [req.editParent.assetId],
                      sentIds: [req.editParent.sentId],
                      inferred: true
                    }
                  }
                return {}
              })()
            })
            .then((asset) => {
              this.patchItem(sid, rt, asstId, e.key, (i) => ({
                ...(i as ReplyImage),
                status: 'done',
                assetId: asset.id,
                model: e.model,
                prompt: req.prompt,
                ...(e.revisedPrompt ? { revisedPrompt: e.revisedPrompt } : {}),
                ...(asset.pending ? { waitingForLibrary: true } : {})
              }))
            })
            .catch((err: unknown) => {
              failures.n++
              this.patchItem(sid, rt, asstId, e.key, (i) => ({
                ...(i as ReplyImage),
                status: 'failed',
                error: toErrorInfo(err, 'The image couldn’t be saved')
              }))
            })
          pending.set(e.key, save)
          return
        }
        case 'image-failed':
          if (!rt.log.get(asstId)?.items?.some((i) => i.key === e.key))
            this.addItem(sid, rt, asstId, {
              type: 'image',
              key: e.key,
              at: rt.log.get(asstId)!.text.length,
              status: 'pending'
            })
          this.patchItem(sid, rt, asstId, e.key, (i) => ({
            ...(i as ReplyImage),
            status: 'failed',
            error: e.error
          }))
          return
        case 'notice':
          this.patch(sid, rt, asstId, (x) => ({
            ...x,
            notices: [...(x.notices ?? []).filter((t) => t !== e.text), e.text]
          }))
          return
      }
    }
    return {
      signal: live.abort.signal,
      emit,
      onJob: async (handle) => {
        live.handle = handle
        await this.d.jobs.attach(jobId, handle)
      },
      onCursor: (c) => this.d.jobs.cursor(jobId, c),
      roundText: () => {
        const t = roundText
        roundText = ''
        return t
      },
      // Saves of images under way finish before the turn ends.
      ...{ saves: pending, failures }
    } as ChatContext & { roundText: () => string }
  }

  /** Images from the provider's own image tool that couldn't be saved in this request. */
  private saveFailures(ctx: unknown): number {
    return (ctx as { failures?: { n: number } }).failures?.n ?? 0
  }

  private async waitSaves(ctx: unknown): Promise<void> {
    const saves = (ctx as { saves?: Map<string, Promise<void>> }).saves
    if (saves) await Promise.all(saves.values())
  }

  private async runChat(
    sid: string,
    rt: Runtime,
    user: Message,
    asstId: string,
    live: Live,
    resume?: JobRecord
  ): Promise<TurnResult> {
    const send = user.send!
    const settings = this.d.settings()
    const provider = this.d.registry.of(send.chatModel)
    if (!provider.chat)
      throw new ProviderError(
        appError('bad_request', 'Not a chat model', `${send.chatModel.model} can’t chat.`)
      )
    live.provider = provider
    const chatInfo = this.d.registry.model(send.chatModel)
    const imageInfo = this.d.registry.model(send.imageModel)
    const videoInfo = send.videoModel ? this.d.registry.model(send.videoModel) : undefined
    // A masked (or marked-up) edit goes through the app's own edit tool: the
    // mask goes with the image it was painted on, first, exactly as the docs
    // say (the built-in tool applies a mask to "the first image", which in a
    // chat isn't reliably the one you painted on).
    const forced = layered(user)
    if (forced && !resume && !(chatInfo?.chat?.functionTools && imageInfo?.image?.edit))
      throw new ProviderError(
        appError(
          'bad_request',
          'This chat can’t send a masked edit',
          `${chatInfo?.label ?? send.chatModel.model} can’t call the app’s edit tool, so the ${forced.maskId ? 'mask' : 'markup'} can’t be sent in Chat mode. Use Direct mode, or another chat model.`
        ),
        'no'
      )
    if (user.attachments?.length && !resume) {
      const blocker = planBlocker(this.plan(send, user.attachments))
      if (blocker)
        throw new ProviderError(appError('bad_request', 'The images can’t be sent', blocker), 'no')
    }
    // A resumed request is handled the way it was sent (its returned tool calls
    // run, through today's cap checks); a new one by today's settings.
    const mode: 'native' | 'tools' | 'none' =
      resume?.chatMode ??
      (forced
        ? 'tools'
        : this.native(send, chatInfo)
          ? 'native'
          : chatInfo?.chat?.functionTools && imageInfo?.image
            ? 'tools'
            : 'none')
    const native = mode === 'native'
    // What a built-in "edit" most likely changed, fixed once when the reply
    // starts (a resumed one keeps the source it started with).
    const editParent = native ? (resume?.editParent ?? this.newestImage(rt, user.id)) : undefined
    // The built-in tool would have made the images, but the daily cap is on.
    const capTool = mode === 'tools' && !forced && this.nativeTool(send, chatInfo)
    const opts = this.imageOptions(send, imageInfo)
    const effort =
      send.reasoningEffort !== 'default'
        ? coerceEffort(send.reasoningEffort, chatInfo?.chat).value
        : 'default'
    const tools =
      mode === 'tools'
        ? toolDefs(
            imageInfo,
            videoInfo?.video && this.d.registry.get(send.videoModel!.provider)?.video
              ? videoInfo
              : undefined
          )
        : []
    const handles = imageHandles(rt.log.list(), user.id)
    const forcedHandle = forced ? (handles.get(forced.assetId) ?? 'img') : undefined
    const instructions = [
      settings.chat.systemInstructions.trim(),
      toolGuidance(mode, imageInfo, !!imageInfo?.image?.edit),
      forced
        ? `The user painted a ${forced.maskId ? 'mask (the area to change)' : 'markup layer (drawings showing what to change)'} on ${forcedHandle}. Change it with ${EDIT_IMAGE}, with ${forcedHandle} first in image_ids; the app sends the ${forced.maskId ? 'mask' : 'markup'} with it.`
        : ''
    ]
      .filter(Boolean)
      .join('\n\n')
    let req: ChatRequest = {
      model: send.chatModel.model,
      instructions,
      context: buildContext(rt.log.list(), user.id, this.loader, (id) => this.d.db.assets.get(id)),
      ...(effort !== 'default' ? { reasoningEffort: effort } : {}),
      tools,
      ...(forced && !resume ? { toolChoice: EDIT_IMAGE } : {}),
      ...(native ? { nativeImage: { model: send.imageModel.model, options: opts } } : {}),
      ...(rt.log.chatState ? { state: rt.log.chatState } : {}),
      resumable: settings.advanced.resumableChats
    }
    if (mode === 'none' && imageInfo?.image)
      this.patch(sid, rt, asstId, (m) => ({
        ...m,
        notices: [
          `${chatInfo?.label ?? send.chatModel.model} can’t use image tools, so this chat can’t make images. Pick another chat model to make them.`
        ]
      }))
    const usage: UsageLine[] = []
    let toolCost = ZERO_COST
    let usedTools = false
    let lastOutcome: ChatOutcome | undefined
    let roundHold = 0
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      // "Send now" while this reply works: it ends here, between steps (what it
      // already did is kept), and the new message goes next with the whole chat,
      // so the model reads it before it goes on.
      if (round > 0 && this.steerWaiting(rt)) {
        this.patch(sid, rt, asstId, (m) => ({
          ...m,
          notices: [...(m.notices ?? []), STEERED]
        }))
        break
      }
      // Every request (follow-ups after tools too) is held against the cap just before it's sent.
      if (!(round === 0 && resume)) {
        const { block, maxOutputTokens, held } = this.claimChat(
          asstId,
          this.roundEstimate(send, req, native, opts, this.inputDims(user.attachments)),
          this.capOn() ? this.roundBound(send, req) : null,
          chatInfo?.chat?.maxOutputTokens
        )
        req = { ...req, maxOutputTokens }
        roundHold = held ?? 0
        if (block) {
          if (round === 0) throw this.capError(block)
          this.patch(sid, rt, asstId, (m) => ({
            ...m,
            notices: [
              ...(m.notices ?? []),
              `The chat model wasn’t asked to go on: ${block.message}`
            ]
          }))
          break
        }
      }
      const job =
        round === 0 && resume
          ? resume
          : await this.d.jobs.begin({
              sessionId: sid,
              messageId: asstId,
              op: 'chat',
              provider: provider.info.id,
              model: send.chatModel.model,
              chatMode: mode,
              // The built-in tool's likely edit source, fixed now (recovery uses this one).
              ...(editParent ? { editParent } : {}),
              ...(roundHold > 0 ? { hold: roundHold } : {})
            })
      live.current = { jobId: job.id, hold: job.hold ?? roundHold }
      this.patch(sid, rt, asstId, (m) => ({ ...m, jobId: job.id }))
      const ctx = this.chatContext(sid, rt, asstId, live, job.id, {
        imageModel: native ? send.imageModel : undefined,
        chatModel: send.chatModel,
        prompt: user.text,
        // The built-in tool's images edit what you attached to edit (if anything).
        lineage: native ? lineageFor(user.attachments ?? []) : null,
        editParent
      })
      let outcome: ChatOutcome
      try {
        outcome =
          round === 0 && resume?.handle && provider.chat.resume
            ? await provider.chat.resume(resume.handle, req, ctx)
            : await provider.chat.run(req, ctx)
        await this.waitSaves(ctx)
      } catch (err) {
        await this.waitSaves(ctx).catch(() => undefined)
        // Once its provider id is on disk it may still finish there: a passing
        // failure (the first check of a background reply, a dropped connection)
        // leaves it open to be picked up again.
        const passing =
          !!this.d.jobs.get(job.id)?.handle && !live.abort.signal.aborted && transient(err)
        if (!passing)
          await this.d.jobs.end(job.id, live.abort.signal.aborted ? 'cancelled' : 'failed')
        throw err
      }
      if (outcome.status === 'incomplete')
        this.patch(sid, rt, asstId, (m) => ({
          ...m,
          notices: [
            ...(m.notices ?? []),
            outcome.reason === 'max_output_tokens' &&
            req.maxOutputTokens &&
            req.maxOutputTokens < (chatInfo?.chat?.maxOutputTokens ?? Number.POSITIVE_INFINITY)
              ? CAP_CUT
              : incompleteNote(outcome.reason)
          ]
        }))
      const last = mode !== 'tools' || !outcome.toolCalls.length
      // Counted and saved before anything else is sent: after a restart only the
      // request under way is picked up (an earlier round's tools never run again).
      // An image the provider's tool made that couldn't be saved keeps it open.
      await this.settle(sid, rt, asstId, job.id, costOf(outcome.usage, this.d.registry.prices()), {
        final: last,
        live,
        keepOpen: this.keepUnsaved(sid, rt, asstId, job, this.saveFailures(ctx))
      })
      this.d.spend.release(asstId)
      lastOutcome = outcome
      usage.push(...outcome.usage)
      if (last) break
      usedTools = true
      const text = ctx.roundText()
      const results: ContextItem[] = []
      for (const call of outcome.toolCalls) {
        const r = await this.runTool(
          sid,
          rt,
          asstId,
          live,
          call,
          send,
          imageInfo,
          videoInfo,
          !!chatInfo?.chat?.imageInput,
          capTool,
          user
        )
        toolCost = addCosts(toolCost, r.cost)
        results.push(r.item)
      }
      req = {
        ...req,
        // Made to call the edit tool once (the masked edit); free after that.
        toolChoice: undefined,
        context: [
          ...req.context,
          {
            key: `${asstId}#${round}`,
            role: 'assistant',
            text,
            images: [],
            toolCalls: outcome.toolCalls
          },
          ...results
        ],
        ...(outcome.state ? { state: outcome.state } : {})
      }
      if (round === MAX_TOOL_ROUNDS - 1)
        this.patch(sid, rt, asstId, (m) => ({
          ...m,
          notices: [
            ...(m.notices ?? []),
            'The chat model kept calling tools, so the app stopped it after 6 rounds.'
          ]
        }))
    }
    // The provider's note for next turn: it now covers this reply too. A turn
    // with the app's tools starts fresh next time (the copy is rebuilt).
    if (!usedTools && lastOutcome?.state)
      rt.log.setState({ ...lastOutcome.state, lastKey: asstId, count: lastOutcome.state.count + 1 })
    else rt.log.setState(null)
    const cost = addCosts(costOf(usage, this.d.registry.prices()), toolCost)
    this.assignImageCosts(rt, asstId, cost)
    return { text: rt.log.get(asstId)?.text ?? '', usage, cost }
  }

  /** Share a reply's image lines between the images it made (for each image's cost). */
  private assignImageCosts(rt: Runtime, asstId: string, cost: Cost): void {
    const m = rt.log.get(asstId)
    const imgs = (m?.items ?? []).filter(
      (i): i is ReplyImage => i.type === 'image' && i.status === 'done' && !!i.assetId && !i.callId
    )
    const lines = cost.lines.filter((l) => l.category === 'image')
    if (!imgs.length || !lines.length) return
    for (const it of imgs) {
      const a = this.d.db.assets.get(it.assetId!)
      if (!a || a.cost) continue
      const share: Cost = {
        lines: lines.map((l) => ({
          ...l,
          quantity: l.quantity / imgs.length,
          usd: l.usd === null ? null : l.usd / imgs.length
        })),
        usd: lines.reduce((s, l) => s + (l.usd ?? 0), 0) / imgs.length,
        unknown: lines.some((l) => l.usd === null),
        ...(lines.some((l) => l.estimated) ? { estimated: true } : {})
      }
      this.d.db.assets.put({ ...a, cost: share, costUsd: share.usd })
    }
  }

  /** Wait for your OK on a tool call (false when stopped). */
  private waitFor(rt: Runtime, key: string, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(false)
      const done = (ok: boolean): void => {
        rt.waiters.delete(key)
        resolve(ok)
      }
      rt.waiters.set(key, done)
      signal.addEventListener('abort', () => done(false), { once: true })
    })
  }

  private async runTool(
    sid: string,
    rt: Runtime,
    asstId: string,
    live: Live,
    call: ToolCall,
    send: SendOptions,
    imageInfo: ModelInfo | undefined,
    videoInfo: ModelInfo | undefined,
    chatSeesImages: boolean,
    capTool = false,
    user?: Message
  ): Promise<{ item: ContextItem; cost: Cost }> {
    const video = call.name === CREATE_VIDEO
    const ref = video ? send.videoModel : send.imageModel
    const info = video ? videoInfo : imageInfo
    const provider = ref ? this.d.registry.get(ref.provider) : undefined
    const at = rt.log.get(asstId)?.text.length ?? 0
    const answer = (output: string, images: ContextImage[] = []): ContextItem => ({
      key: `${asstId}:${call.id}`,
      role: 'tool',
      callId: call.id,
      name: call.name,
      output,
      images
    })
    // A call that already ran (in a reply picked up after a restart) never runs again.
    if (this.d.jobs.forMessage(asstId).some((j) => j.key === call.id))
      return {
        item: answer('Already done earlier in this reply (not run again).'),
        cost: ZERO_COST
      }
    const tool: ReplyTool = {
      type: 'tool',
      key: call.id,
      at,
      name: call.name,
      status: 'running',
      ...(ref ? { model: ref } : {})
    }
    const parsed = parseArgs(call.name, call.args, info?.image)
    if ('error' in parsed) {
      this.addItem(sid, rt, asstId, { ...tool, status: 'failed', note: parsed.error })
      return { item: answer(`Error: ${parsed.error}`), cost: ZERO_COST }
    }
    tool.prompt = parsed.prompt
    if (!ref || !provider || (!video && !provider.image) || (video && !provider.video) || !info) {
      const note = video
        ? 'No video model is chosen (or it can’t make videos).'
        : 'The chosen image model isn’t available.'
      this.addItem(sid, rt, asstId, { ...tool, status: 'refused', note })
      return { item: answer(`Not done: ${note} Tell the user.`), cost: ZERO_COST }
    }
    // The images to edit or animate, by handle: from this turn and the
    // messages sent before it only (a message queued meanwhile, with another
    // copy of the same photo, never changes what this call sends).
    const all = rt.log.list()
    const upTo = all.findIndex((m) => m.id === asstId)
    const turnUser = user?.id ?? rt.log.get(asstId)?.replyTo
    const messages = (upTo >= 0 ? all.slice(0, upTo + 1) : all).filter(
      (m) => m.id === turnUser || (m.status !== 'queued' && m.status !== 'waiting')
    )
    const inputs: ContextImage[] = []
    for (const id of parsed.imageIds) {
      const r = resolveImage(messages, id, turnUser)
      if (!r) {
        const note = `There’s no image called ${id}.`
        this.addItem(sid, rt, asstId, { ...tool, status: 'failed', note })
        return { item: answer(`Error: ${note} Use the img_N names.`), cost: ZERO_COST }
      }
      // An image you attached goes as the file you attached it as (a copy
      // without location…), checked again when it's meant to have none.
      let sendId: string
      try {
        sendId = await this.verifiedSend({
          assetId: r.assetId,
          sendAssetId: sendIdIn(messages, r.assetId, (x) => this.d.db.assets.get(x))
        })
      } catch (e) {
        const note = (e as Error).message
        this.addItem(sid, rt, asstId, { ...tool, status: 'refused', note })
        return { item: answer(`Not done: ${note} Tell the user.`), cost: ZERO_COST }
      }
      inputs.push({
        assetId: r.assetId,
        handle: r.handle,
        sendId,
        mime: this.d.db.assets.get(sendId)?.mime ?? 'image/png',
        load: async () => {
          const b = await this.d.images.bytesOf(sendId)
          if (!b) throw new Error(`Image ${r.handle} isn’t available any more.`)
          return b.bytes
        }
      })
    }
    // Your mask or markup goes with the image you painted it on, put first.
    const forced = call.name === EDIT_IMAGE ? layered(user) : undefined
    let layer: ContextImage | undefined
    let layerKind: 'mask' | 'markup' | undefined
    if (forced && info?.image && (forced.maskId ? info.image.mask : info.image.markup)) {
      const at = inputs.findIndex((i) => i.assetId === forced.assetId)
      const target = at >= 0 ? inputs.splice(at, 1)[0] : undefined
      const ri = requestInputs(
        [forced],
        (id) => this.d.db.assets.get(id),
        this.loader,
        imageHandles(messages)
      )
      inputs.unshift(target ? { ...ri.inputs[0], handle: target.handle } : ri.inputs[0])
      layer = ri.mask ?? ri.markup
      layerKind = ri.mask ? 'mask' : 'markup'
    }
    tool.inputs = inputs.map((i) => i.assetId)
    // What the image model takes as inputs (checked here: Chat mode plans
    // attachments for the chat model, which may take more).
    const limits = info?.image?.inputs
    if (limits && !video) {
      for (const i of inputs) {
        // The file that goes, as resolved once above (validated, priced and sent the same).
        const a = this.d.db.assets.get(i.sendId ?? i.assetId)
        const mime = a?.facts?.mime ?? a?.mime ?? ''
        const bytes = a?.facts?.bytes ?? a?.bytes ?? 0
        const why = !limits.types.includes(mime)
          ? `${info!.label} can’t take ${i.handle} as it is (its type)`
          : bytes > limits.maxBytes
            ? `${i.handle} is too large for ${info!.label}`
            : null
        if (why) {
          const note = `${why}. Attach it in Direct mode to send a PNG or smaller copy (you OK it there).`
          this.addItem(sid, rt, asstId, { ...tool, status: 'refused', note })
          return { item: answer(`Not done: ${note} Tell the user.`), cost: ZERO_COST }
        }
      }
    }
    if (call.name === EDIT_IMAGE) {
      const caps = info.image
      if (!caps?.edit || caps.maxInputImages < 1) {
        const note = `${info.label} can’t edit images. Pick an image model that can edit to change an earlier image.`
        this.addItem(sid, rt, asstId, { ...tool, status: 'refused', note })
        return {
          item: answer(
            `Not done: ${note} Tell the user; you may offer to make a new image from a full prompt instead.`
          ),
          cost: ZERO_COST
        }
      }
      // More images than the model takes: refused (never cut silently and charged).
      if (inputs.length > caps.maxInputImages) {
        const note = `${info.label} takes at most ${caps.maxInputImages} image${caps.maxInputImages === 1 ? '' : 's'} per edit (${inputs.length} were given). Nothing was sent.`
        this.addItem(sid, rt, asstId, { ...tool, status: 'refused', note })
        return {
          item: answer(`Not done: ${note} Ask the user which images to keep, then call it again.`),
          cost: ZERO_COST
        }
      }
    }
    const opts = video ? undefined : this.imageOptions(send, info, call.name === EDIT_IMAGE)
    if (opts && parsed.count) opts.count = Math.min(parsed.count, info.image?.maxCount ?? 1)
    const inDims = [
      ...inputs.map((i) => this.dims(i.sendId ?? i.assetId)),
      ...(layer ? [this.dims(layer.assetId)] : [])
    ]
    const estimate = video
      ? this.videoEstimate(ref)
      : this.imageEstimate(ref, opts!, parsed.prompt.length, inDims)
    tool.estimate = estimate
    const need = gate({
      estimate,
      spending: this.d.settings().spending,
      today: this.d.spend.today(),
      video
    })
    if (need) {
      if (need.blocked) {
        this.addItem(sid, rt, asstId, {
          ...tool,
          status: 'refused',
          confirm: need,
          note: need.message
        })
        return {
          item: answer(
            'Not done: the user’s daily spending cap stops this. Nothing was made. Tell the user.'
          ),
          cost: ZERO_COST
        }
      }
      this.addItem(sid, rt, asstId, { ...tool, status: 'waiting', confirm: need })
      this.setActivity(sid, 'waiting')
      const ok = await this.waitFor(rt, `${asstId}:${call.id}`, live.abort.signal)
      this.setActivity(sid, 'busy')
      if (!ok) {
        this.patchItem(sid, rt, asstId, call.id, (i) => ({
          ...(i as ReplyTool),
          status: live.abort.signal.aborted ? 'cancelled' : 'refused',
          confirm: undefined,
          note: 'Not sent (you declined).'
        }))
        if (live.abort.signal.aborted)
          throw new ProviderError(appError('cancelled', 'Stopped', 'The reply was stopped.'), 'no')
        return {
          item: answer('Not done: the user declined because of the cost. Nothing was made.'),
          cost: ZERO_COST
        }
      }
      this.patchItem(sid, rt, asstId, call.id, (i) => ({
        ...(i as ReplyTool),
        status: 'running',
        confirm: undefined
      }))
    } else this.addItem(sid, rt, asstId, tool)
    const reserveKey = `${asstId}:${call.id}`
    // The daily cap, right before it's sent (an OK given earlier never gets past it),
    // against its upper bound when the cap is on.
    const toolCost =
      this.capOn() && !video
        ? this.imageBound(ref, opts!, Buffer.byteLength(parsed.prompt), inDims, estimate)
        : estimate
    const capNow = this.claim(reserveKey, toolCost)
    if (capNow) {
      this.patchItem(sid, rt, asstId, call.id, (i) => ({
        ...(i as ReplyTool),
        status: 'refused',
        confirm: capNow,
        note: capNow.message
      }))
      return {
        item: answer(
          'Not done: the user’s daily spending cap stops this. Nothing was made. Tell the user.'
        ),
        cost: ZERO_COST
      }
    }
    let toolJob: string | undefined
    try {
      const toolLineage: Lineage | undefined =
        call.name === EDIT_IMAGE && inputs.length
          ? {
              kind: layerKind ?? 'edit',
              parentId: inputs[0].assetId,
              inputIds: inputs.map((i) => i.assetId),
              // The files that really went, in order (copies without location…).
              sentIds: inputs.map((i) => i.sendId ?? i.assetId),
              ...(layer && layerKind === 'mask' ? { maskId: layer.assetId } : {}),
              ...(layer && layerKind === 'markup' ? { markupId: layer.assetId } : {})
            }
          : undefined
      const job = await this.d.jobs.begin({
        sessionId: sid,
        messageId: asstId,
        key: call.id,
        op: video ? 'video' : 'image',
        provider: provider.info.id,
        model: ref.model,
        prompt: parsed.prompt,
        ...(toolLineage ? { lineage: toolLineage } : {}),
        ...(toolCost.usd > 0 ? { hold: toolCost.usd } : {})
      })
      toolJob = job.id
      const ctx = {
        signal: live.abort.signal,
        onJob: (h: JobHandle) => this.d.jobs.attach(job.id, h),
        onProgress: (f: number | null) =>
          this.patchItem(
            sid,
            rt,
            asstId,
            call.id,
            (i) => ({ ...(i as ReplyTool), progress: f }),
            false
          ),
        onPartial: (index: number, img: { mime: string; bytes: Uint8Array }) => {
          for (const l of this.partialListeners)
            l({
              sessionId: sid,
              messageId: asstId,
              key: call.id,
              index,
              dataUrl: `data:${img.mime};base64,${Buffer.from(img.bytes).toString('base64')}`
            })
        }
      }
      let outcome: ImageOutcome | VideoOutcome
      try {
        outcome = video
          ? await provider.video!.run(
              { model: ref.model, prompt: parsed.prompt, options: { extras: {} }, inputs },
              ctx
            )
          : await provider.image!.run(
              {
                model: ref.model,
                prompt: parsed.prompt,
                options: opts!,
                inputs,
                ...(layer && layerKind === 'mask' ? { mask: layer } : {}),
                ...(layer && layerKind === 'markup' ? { markup: layer } : {})
              },
              ctx
            )
      } catch (err) {
        await this.d.jobs.end(job.id, live.abort.signal.aborted ? 'cancelled' : 'failed')
        const info2 = err instanceof ProviderError ? err.info : toErrorInfo(err)
        this.patchItem(sid, rt, asstId, call.id, (i) => ({
          ...(i as ReplyTool),
          status: live.abort.signal.aborted ? 'cancelled' : 'failed',
          error: info2,
          // Refused before any work: not charged (and nothing stays held).
          ...(err instanceof ProviderError && err.charged === 'no'
            ? { charged: 'no' as const }
            : {})
        }))
        if (live.abort.signal.aborted) throw err
        // The model refused an option: the reply ends here with the reason and
        // Retry (which sends it without that option). The chat model isn't told,
        // so it doesn't call the tool again with the same options.
        if (info2.optionRefused) throw err
        return { item: answer(`Failed: ${info2.title}. ${info2.message}`), cost: ZERO_COST }
      }
      // Paid: from here a failure leaves its journal entry open (picked up after a restart).
      const { ids: saved, failed } = await this.saveResults(
        sid,
        rt,
        asstId,
        call.id,
        outcome.results,
        {
          ref,
          chatRef: send.chatModel,
          prompt: parsed.prompt,
          parentId: inputs[0]?.assetId ?? null,
          options: opts,
          capTool,
          ...(toolLineage ? { lineage: toolLineage } : {})
        }
      )
      if (!video && inputs.length) this.d.inputMemory?.record(ref, outcome.usage, inDims)
      const cost = costOf(outcome.usage, this.d.registry.prices())
      this.patchItem(sid, rt, asstId, call.id, (i) => ({
        ...(i as ReplyTool),
        status: 'done',
        progress: undefined
      }))
      await this.settle(sid, rt, asstId, job.id, cost, {
        keepOpen: this.keepUnsaved(sid, rt, asstId, job, failed)
      })
      const handles = imageHandles(rt.log.list())
      const names = saved.map((a) => handles.get(a) ?? 'img').join(', ')
      const images: ContextImage[] = chatSeesImages
        ? saved.map((id) => ({
            assetId: id,
            handle: handles.get(id) ?? 'img',
            mime: this.d.db.assets.get(id)?.mime ?? 'image/png',
            load: async () => (await this.d.images.bytesOf(id))?.bytes ?? new Uint8Array()
          }))
        : []
      return { item: answer(`Done: made ${names} with ${info.label}.`, images), cost }
    } finally {
      // Left open (it may still be running, or its results are still to fetch): its hold stays.
      if (toolJob) this.keepHold(toolJob, toolCost.usd)
      this.d.spend.release(reserveKey)
    }
  }

  /** Save a request's results (bytes, or downloads from the URLs the provider returned, without any key). */
  private async saveResults(
    sid: string,
    rt: Runtime,
    asstId: string,
    callId: string | undefined,
    results: ResultRef[],
    meta: {
      ref: ModelRef
      chatRef?: ModelRef
      prompt: string
      parentId?: string | null
      options?: ImageOptions
      /** Made with the app's own tool because the daily cap is on (said on the image card). */
      capTool?: boolean
      lineage?: Lineage
    }
  ): Promise<{ ids: string[]; failed: number }> {
    const s = this.session(sid)
    const ids: string[] = []
    let failed = 0
    let n = (rt.log.get(asstId)?.items ?? []).filter((i) => i.type === 'image').length
    for (const [i, r] of results.entries()) {
      const key = `${callId ?? 'direct'}#${i}`
      // Already saved (the request's results are being fetched again for the rest).
      const had = rt.log.get(asstId)?.items?.find((it) => it.key === key)
      if (had?.type === 'image' && had.status === 'done' && had.assetId) {
        ids.push(had.assetId)
        continue
      }
      this.addItem(sid, rt, asstId, {
        type: 'image',
        key,
        at: rt.log.get(asstId)?.text.length ?? 0,
        status: 'pending',
        model: meta.ref,
        prompt: meta.prompt,
        ...(callId ? { callId } : {}),
        ...(meta.capTool ? { capTool: true } : {})
      })
      try {
        let bytes: Uint8Array
        let mime: string
        if (r.kind === 'bytes') {
          bytes = r.image.bytes
          mime = r.image.mime
        } else {
          this.d.grants.grant(r.url)
          const got = await downloadResult(r.url, this.d.grants, { maxBytes: MAX_RESULT_BYTES })
          this.d.grants.revoke(r.url)
          bytes = got.bytes
          mime = r.mime ?? got.contentType?.split(';')[0] ?? 'image/png'
        }
        const asset = await this.d.images.save({
          bytes,
          mime,
          sessionId: sid,
          messageId: asstId,
          sessionTitle: s.title,
          projectName: s.projectId ? this.d.db.projects.get(s.projectId)?.name : undefined,
          n: ++n,
          prompt: meta.prompt,
          revisedPrompt: r.revisedPrompt,
          imageRef: meta.ref,
          chatRef: meta.chatRef,
          options: meta.options ? { ...meta.options } : undefined,
          parentId: meta.parentId ?? null,
          ...(meta.lineage ? { lineage: meta.lineage } : {})
        })
        ids.push(asset.id)
        this.patchItem(sid, rt, asstId, key, (it) => ({
          ...(it as ReplyImage),
          status: 'done',
          assetId: asset.id,
          ...(r.revisedPrompt ? { revisedPrompt: r.revisedPrompt } : {}),
          ...(asset.pending ? { waitingForLibrary: true } : {})
        }))
      } catch (err) {
        failed++
        this.patchItem(sid, rt, asstId, key, (it) => ({
          ...(it as ReplyImage),
          status: 'failed',
          error: toErrorInfo(err, 'The image couldn’t be saved')
        }))
      }
    }
    return { ids, failed }
  }

  /** Direct mode: your exact prompt to the image model. */
  private async runDirect(
    sid: string,
    rt: Runtime,
    user: Message,
    asstId: string,
    live: Live
  ): Promise<TurnResult> {
    const send = user.send!
    const provider = this.d.registry.of(send.imageModel)
    if (!provider.image)
      throw new ProviderError(
        appError('bad_request', 'Not an image model', `${send.imageModel.model} can’t make images.`)
      )
    live.provider = provider
    const info = this.d.registry.model(send.imageModel)
    const attachments = user.attachments ?? []
    // Checked again when it's sent (an image may have gone since it was queued).
    if (attachments.length) {
      const blocker = planBlocker(this.plan(send, attachments))
      if (blocker)
        throw new ProviderError(appError('bad_request', 'The images can’t be sent', blocker), 'no')
    }
    const get = (id: string) => this.d.db.assets.get(id)
    const ri = requestInputs(attachments, get, this.loader, imageHandles(rt.log.list()))
    const lineage = lineageFor(attachments, user.action)
    const opts = this.imageOptions(send, info, ri.inputs.length > 0)
    const est = this.imageEstimate(send.imageModel, opts, user.text.length, ri.dims)
    const directCost = this.capOn()
      ? this.imageBound(send.imageModel, opts, Buffer.byteLength(user.text), ri.dims, est)
      : est
    const block = this.claim(asstId, directCost)
    if (block) throw this.capError(block)
    this.patch(sid, rt, asstId, (m) => ({ ...m, status: 'streaming' }))
    const job = await this.d.jobs.begin({
      sessionId: sid,
      messageId: asstId,
      op: 'image',
      provider: provider.info.id,
      model: send.imageModel.model,
      prompt: user.text,
      ...(lineage ? { lineage } : {}),
      ...(directCost.usd > 0 ? { hold: directCost.usd } : {})
    })
    live.current = { jobId: job.id, hold: directCost.usd }
    this.patch(sid, rt, asstId, (m) => ({ ...m, jobId: job.id }))
    for (let i = 0; i < opts.count; i++)
      this.addItem(sid, rt, asstId, {
        type: 'image',
        key: `direct#${i}`,
        at: 0,
        status: 'pending',
        model: send.imageModel,
        prompt: user.text
      })
    let outcome: ImageOutcome
    try {
      outcome = await provider.image.run(
        {
          model: send.imageModel.model,
          prompt: user.text,
          options: opts,
          inputs: ri.inputs,
          ...(ri.mask ? { mask: ri.mask } : {}),
          ...(ri.markup ? { markup: ri.markup } : {})
        },
        {
          signal: live.abort.signal,
          onJob: async (h) => {
            live.handle = h
            await this.d.jobs.attach(job.id, h)
          },
          onPartial: (index, img) => {
            for (const l of this.partialListeners)
              l({
                sessionId: sid,
                messageId: asstId,
                key: 'direct#0',
                index,
                dataUrl: `data:${img.mime};base64,${Buffer.from(img.bytes).toString('base64')}`
              })
          }
        }
      )
    } catch (err) {
      await this.d.jobs.end(job.id, live.abort.signal.aborted ? 'cancelled' : 'failed')
      throw err
    }
    // The placeholders become the results (fewer may come back than asked for).
    this.patch(sid, rt, asstId, (m) => ({
      ...m,
      items: (m.items ?? []).filter((it) => !it.key.startsWith('direct#'))
    }))
    const { failed } = await this.saveResults(sid, rt, asstId, undefined, outcome.results, {
      ref: send.imageModel,
      prompt: user.text,
      options: opts,
      ...(lineage ? { parentId: lineage.parentId, lineage } : {})
    })
    if (ri.inputs.length) this.d.inputMemory?.record(send.imageModel, outcome.usage, ri.dims)
    if (outcome.notices?.length)
      this.patch(sid, rt, asstId, (m) => ({
        ...m,
        notices: [...(m.notices ?? []), ...outcome.notices!]
      }))
    // Paid: from here a failure leaves its journal entry open (picked up after a restart).
    const cost = costOf(outcome.usage, this.d.registry.prices())
    this.assignDirectCosts(rt, asstId, cost)
    await this.settle(sid, rt, asstId, job.id, cost, {
      final: true,
      live,
      keepOpen: this.keepUnsaved(sid, rt, asstId, job, failed)
    })
    this.d.spend.release(asstId)
    return { text: '', usage: outcome.usage, cost }
  }

  private assignDirectCosts(rt: Runtime, asstId: string, cost: Cost): void {
    const imgs = (rt.log.get(asstId)?.items ?? []).filter(
      (i): i is ReplyImage => i.type === 'image' && i.status === 'done' && !!i.assetId
    )
    if (!imgs.length) return
    for (const it of imgs) {
      const a = this.d.db.assets.get(it.assetId!)
      if (!a) continue
      const share: Cost = {
        ...cost,
        lines: cost.lines.map((l) => ({
          ...l,
          quantity: l.quantity / imgs.length,
          usd: l.usd === null ? null : l.usd / imgs.length
        })),
        usd: cost.usd / imgs.length
      }
      this.d.db.assets.put({ ...a, cost: share, costUsd: share.usd })
    }
  }

  // ─── After a restart ────────────────────────────────────────────────

  /**
   * Pick up the journal's open jobs: replies and images that were paid for
   * carry on (never sent again); jobs that never got an id are left for you
   * (their reply shows "may have been charged", with Retry).
   */
  async recover(): Promise<void> {
    const open = this.d.jobs.open().sort((a, b) => a.createdAt - b.createdAt)
    // What was held for requests that may still be running is held again, until
    // each is settled or over (the cap counts them as when they were sent).
    for (const j of open) if (j.hold && !j.settle) this.d.spend.reserve(holdKey(j.id), j.hold)
    // A reply's requests run one after another: an earlier one still open when a
    // later one exists had finished (it was counted before the next was sent;
    // only closing it didn't make it to disk), so it's closed, never run again.
    const latest = new Map<string, JobRecord>()
    for (const j of open) latest.set(j.messageId, j)
    const bySession = new Map<string, JobRecord[]>()
    for (const job of open) {
      if (!this.d.db.sessions.get(job.sessionId)) continue
      if (job.settle) {
        bySession.set(job.sessionId, [...(bySession.get(job.sessionId) ?? []), job])
        continue
      }
      if (latest.get(job.messageId) !== job && !job.unsaved) {
        await this.d.jobs.end(job.id, 'done')
        continue
      }
      if (job.state === 'unknown' || !job.handle) {
        await this.d.jobs.end(job.id, 'failed')
        continue
      }
      bySession.set(job.sessionId, [...(bySession.get(job.sessionId) ?? []), job])
    }
    // One reply at a time in each chat (as when it ran).
    for (const jobs of bySession.values())
      void (async () => {
        for (const job of jobs)
          await (job.settle ? this.finishSettled(job) : this.resumeJob(job)).catch((err: unknown) =>
            log.warn(`Couldn’t resume job ${job.id}: ${(err as Error).message}`)
          )
      })()
  }

  private async resumeJob(job: JobRecord): Promise<void> {
    const sid = job.sessionId
    const rt = await this.open(sid, (m) => m.id === job.messageId)
    const provider = this.d.registry.get(job.provider)
    const a = rt.log.get(job.messageId)
    const user = a?.replyTo ? rt.log.get(a.replyTo) : undefined
    if (!a || !user?.send || !provider || rt.live) return
    // It finished and was counted (only closing its journal entry was cut short).
    // The reply's last request saves "done" with it, so a reply still under way
    // here stopped between requests: it's interrupted (Retry asks first).
    if (a.costJobs?.includes(job.id) && !job.unsaved) {
      if (a.status === 'streaming' || a.status === 'sending')
        this.patch(sid, rt, a.id, (m) => ({ ...m, status: 'interrupted', charged: 'maybe' }))
      await rt.log.flush()
      await this.d.jobs.end(job.id, 'done')
      return
    }
    if (job.op === 'chat' && job.unsaved) return this.refetchChatImages(job, rt, a, user, provider)
    if (job.op === 'chat') {
      if (!provider.chat?.resume) return
      this.patch(sid, rt, a.id, (m) => ({
        ...m,
        status: 'streaming',
        error: undefined,
        notices: [...(m.notices ?? []).filter((n) => n !== RESUMED), RESUMED]
      }))
      const live: Live = {
        abort: new AbortController(),
        userId: user.id,
        assistantId: a.id,
        provider,
        handle: job.handle
      }
      rt.live = live
      this.setActivity(sid, 'busy')
      await this.runTurn(sid, rt, user, a.id, live, job)
      return
    }
    // An image or video job (Direct mode or an app tool): check it and download its result.
    const ops = job.op === 'video' ? provider.video : provider.image
    if (!ops?.resume || !job.handle) return
    const live: Live = {
      abort: new AbortController(),
      userId: user.id,
      assistantId: a.id,
      provider,
      handle: job.handle
    }
    rt.live = live
    this.setActivity(sid, 'busy')
    // A finished reply whose images are fetched again stays finished.
    const wasDone = a.status === 'done'
    if (!wasDone)
      this.patch(sid, rt, a.id, (m) => ({
        ...m,
        status: 'streaming',
        notices: [...(m.notices ?? []).filter((n) => n !== RESUMED), RESUMED]
      }))
    try {
      const outcome = await ops.resume(job.handle, {
        signal: live.abort.signal,
        onJob: async () => undefined
      })
      const ref = { provider: job.provider, model: job.model }
      const { failed } = await this.saveResults(sid, rt, a.id, job.key, outcome.results, {
        ref,
        chatRef: user.send.chatModel,
        prompt: job.prompt ?? user.text,
        ...(job.lineage ? { parentId: job.lineage.parentId, lineage: job.lineage } : {})
      })
      const cost = costOf(outcome.usage, this.d.registry.prices())
      this.patch(sid, rt, a.id, (m) => ({
        ...m,
        ...(wasDone ? {} : { status: 'interrupted' as const, charged: 'maybe' as const }),
        notices: failed ? m.notices : (m.notices ?? []).filter((n) => n !== UNSAVED)
      }))
      if (job.key)
        this.patchItem(sid, rt, a.id, job.key, (i) => ({ ...(i as ReplyTool), status: 'done' }))
      // Counted once, and the journal entry closes only once the results and the reply are on disk.
      await this.settle(sid, rt, a.id, job.id, cost, {
        keepOpen: this.keepUnsaved(sid, rt, a.id, job, failed)
      })
      this.setActivity(sid, 'finished')
    } catch (err) {
      // Not paid for (or gone at the provider): closed. Paid but not saved, or a
      // passing failure (the network): stays open, to be picked up again.
      // A local failure (saving) or a passing one stays open; one that's over at
      // the provider (gone, failed there) is closed, and the reply says so.
      const keep = transient(err)
      if (!keep) await this.d.jobs.end(job.id, 'failed')
      if (wasDone)
        this.patch(sid, rt, a.id, (m) => ({
          ...m,
          notices: fetchAgainNotices(m.notices, err, keep)
        }))
      else
        this.patch(sid, rt, a.id, (m) => ({ ...m, status: 'interrupted', error: toErrorInfo(err) }))
      this.setActivity(sid, 'failed')
    } finally {
      if (rt.live === live) rt.live = undefined
      this.touch(sid)
    }
  }

  /**
   * The images the provider's own chat image tool made in a paid reply that
   * couldn't be saved: the stored response is read again (nothing is sent or
   * paid again) and only its images are taken.
   */
  private async refetchChatImages(
    job: JobRecord,
    rt: Runtime,
    a: Message,
    user: Message,
    provider: Provider
  ): Promise<void> {
    const sid = job.sessionId
    if (!provider.chat?.resume || !job.handle || !user.send) return
    const live: Live = {
      abort: new AbortController(),
      userId: user.id,
      assistantId: a.id,
      provider,
      handle: job.handle
    }
    rt.live = live
    this.setActivity(sid, 'busy')
    const base = this.chatContext(sid, rt, a.id, live, job.id, {
      imageModel: user.send.imageModel,
      chatModel: user.send.chatModel,
      prompt: user.text,
      // The same provenance the reply had when it ran.
      lineage: job.lineage ?? lineageFor(user.attachments ?? []),
      // The source saved when it started (older jobs: the chat up to that message).
      editParent: job.editParent ?? this.newestImage(rt, user.id)
    })
    const ctx = {
      ...base,
      // Only the images: the reply's text is already saved.
      emit: (e: ChatEvent) => {
        if (e.type === 'image-done') base.emit(e)
      },
      onJob: async () => undefined,
      onCursor: () => undefined
    }
    try {
      await provider.chat.resume(
        { ...job.handle, cursor: undefined },
        {
          model: job.model,
          instructions: '',
          context: [],
          tools: [],
          resumable: true,
          nativeImage: {
            model: user.send.imageModel.model,
            options: this.imageOptions(user.send, this.d.registry.model(user.send.imageModel))
          }
        },
        ctx
      )
      await this.waitSaves(ctx)
      if (this.saveFailures(ctx)) return
      this.patch(sid, rt, a.id, (m) => ({
        ...m,
        notices: (m.notices ?? []).filter((n) => n !== UNSAVED)
      }))
      await rt.log.flush()
      await this.d.jobs.end(job.id, 'done')
      this.setActivity(sid, 'finished')
    } catch (err) {
      // It was paid for: kept open (tried again at the next start), unless it's gone at the provider.
      const keep = transient(err)
      if (!keep) await this.d.jobs.end(job.id, 'failed')
      this.patch(sid, rt, a.id, (m) => ({
        ...m,
        notices: fetchAgainNotices(m.notices, err, keep)
      }))
      this.setActivity(sid, 'failed')
    } finally {
      if (rt.live === live) rt.live = undefined
      this.touch(sid)
    }
  }

  async flush(): Promise<void> {
    this.emitChanges.flush()
    await Promise.all([...this.rts.values()].map((r) => r.log.flush().catch(() => undefined)))
    await this.d.jobs.flush()
  }

  /** On quit: replies under way stay as they are on disk (resumed or marked interrupted at the next start). */
  async close(): Promise<void> {
    await this.flush()
  }

  /** For tests: whether a session's reply is under way. */
  isBusy(sid: string): boolean {
    return !!this.rts.get(sid)?.live
  }

  /** For tests and the UI: a session's confirm need on a waiting message. */
  async waiting(sid: string): Promise<{ id: string; confirm: ConfirmNeed }[]> {
    const rt = await this.open(sid)
    return rt.log
      .list()
      .filter((m) => m.status === 'waiting' && m.confirm)
      .map((m) => ({ id: m.id, confirm: m.confirm! }))
  }
}

const RESUMED =
  'The app closed while this reply was under way; it was picked up again (not sent twice).'

/** Below this many output tokens a reply isn't worth sending (the cap stops it instead). */
const MIN_OUTPUT_TOKENS = 1_000

const CAP_CUT =
  'The reply was cut short to stay under your daily cap (raise it in Settings → Billing & budget for longer replies).'

/**
 * A paid request stays open unless the provider confirmed its result is gone:
 * it failed or was cancelled there, it doesn't know the id (404), or it refused
 * the request itself. Anything else (the network, the key, quota, a busy
 * provider, a local failure) may pass, and it's tried again at the next start.
 */
function transient(err: unknown): boolean {
  if (!(err instanceof ProviderError)) return true
  if (err.info.terminal) return false
  return !GONE_KINDS.has(err.info.kind)
}

const GONE_KINDS = new Set(['not_found', 'cancelled', 'bad_request', 'moderation', 'model_retired'])

/** The reply's notices after fetching paid images again failed: tried again later, or gone for good. */
function fetchAgainNotices(notices: string[] | undefined, err: unknown, keep: boolean): string[] {
  const why = toErrorInfo(err).title
  const rest = (notices ?? []).filter(
    (n) => n !== UNSAVED && !n.startsWith('The images couldn’t be fetched again')
  )
  return [
    ...(keep ? [...rest, UNSAVED] : rest),
    keep
      ? `The images couldn’t be fetched again (${why}); the app tries again the next time it starts${err instanceof ProviderError && (err.info.kind === 'invalid_key' || err.info.kind === 'permission') ? ' (check the key in Settings first)' : ''}.`
      : `The images couldn’t be fetched again (${why}): they’re no longer available from the provider.`
  ]
}

/** The spend ledger's key for what's held for a job. */
function holdKey(jobId: string): string {
  return `job:${jobId}`
}

const STEERED =
  'Paused here, between steps, to read your new message (what it already did is kept).'

const UNSAVED =
  'Some images couldn’t be saved. They were paid for, so the app fetches them again (without making them again) the next time it starts.'

/** A reply's end: saved with its last request. */
function finished(m: Message): Message {
  return { ...m, status: 'done', charged: undefined, jobId: undefined, error: undefined }
}

/** How big a chat request is: everything in it, with every image (for its estimate). */
export function requestSize(req: ChatRequest): { chars: number; images: number } {
  let chars = req.instructions.length + JSON.stringify(req.tools).length
  let images = 0
  for (const c of req.context) {
    images += c.images.length
    if (c.role === 'tool') chars += c.name.length + c.output.length
    else chars += c.text.length
    if (c.role === 'assistant') chars += JSON.stringify(c.toolCalls).length
  }
  return { chars, images }
}

function incompleteNote(reason: string | undefined): string {
  if (reason === 'max_output_tokens')
    return 'The reply was cut short (it hit the model’s output limit).'
  if (reason === 'content_filter') return 'The reply was cut short by the provider’s safety system.'
  return `The reply ended early${reason ? ` (${reason})` : ''}.`
}

/** A title from the first message: its first few words. */
export function autoTitle(text: string): string {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').slice(0, 7).join(' ')
  const t = words.length > 60 ? `${words.slice(0, 57).trimEnd()}…` : words
  return t ? t[0].toUpperCase() + t.slice(1) : 'New chat'
}
