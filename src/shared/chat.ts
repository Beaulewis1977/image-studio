// A chat's records, shared by the main process and the renderer. The app's
// local copy of every session is always complete enough to rebuild the
// conversation without any provider (switching provider or model mid-session,
// branching, or when a provider's stored state has expired).

import type { PrintSize } from './print'
import type { AttachmentRole, CopyChange, MessageAttachment, MetadataFact } from './edits'
import type { ImageOptionValues } from './options'
import type { Cost, ErrorInfo, ModelRef } from './providers/types'
import type { GenerationMode, VideoOptionValues } from './types'
import type { MessageFile } from './documents'
import type { SpendWarning } from './gate'
import type { ReplySent } from './sent'
import type { KeptRecord } from './entities'
import type { FileCardInfo } from './file-tools'

/**
 * queued:      waiting its turn behind the reply that's streaming (kept after a
 *              restart, and never sent by itself then)
 * waiting:     needs your OK first (over the per-request limit, unknown price,
 *              video, or a Retry that may charge again)
 * sending:     on its way; streaming: the reply is arriving
 * done, stopped (you pressed Stop), interrupted (the app closed or crashed
 * mid-reply: the partial reply is kept, with Retry), failed (an error, with
 * the reason)
 */
export type MessageStatus =
  'queued' | 'waiting' | 'sending' | 'streaming' | 'done' | 'stopped' | 'interrupted' | 'failed'

/** What a message is sent with (the composer's choices, fixed when it's sent). */
export interface SendOptions {
  mode: GenerationMode
  chatModel: ModelRef
  imageModel: ModelRef
  videoModel: ModelRef | null
  image: ImageOptionValues
  /** The video model's options (Phase 9b; messages from before it have none). */
  video?: VideoOptionValues
  /**
   * Direct mode sends the prompt to the video model instead of the image
   * model (Phase 9b: the composer's Image / Video switch).
   */
  directVideo?: boolean
  reasoningEffort: string
  /** Stream partial previews. */
  stream: boolean
  /** Skills pinned for this chat or project (Phase 14a; Chat and General modes, never Direct). */
  skills?: string[]
  /**
   * Make images with the app's create_image / edit_image tools instead of the
   * provider's built-in image tool (a project's default, Phase 14a): needed
   * for file names from the chat model and "read the skill first"; no partial
   * previews.
   */
  appImageTools?: boolean
  /**
   * Create is "Code drawing (SVG)" (1.14.0; Chat mode only): the chat model
   * draws with SVG code (draw_svg, edit_svg) instead of an image or video
   * model. The image model picked stays as it is, and isn't used.
   */
  codeDrawing?: boolean
  /**
   * The print size picked (Phase 14c): a copy, kept on the images it makes.
   * It only set `image.size`; nothing of it reaches the prompt. `null`: None
   * picked (saved with the chat, so a project's default never comes back).
   */
  print?: PrintSize | null
}

/** An image card action that becomes a message (run as a Direct edit with the image). */
/** Some send options (image options in part): a chat's own choices, a project's defaults. */
export type SendOptionsPatch = Partial<Omit<SendOptions, 'image'>> & {
  image?: Partial<ImageOptionValues>
}

export interface ImageAction {
  kind: 'variation' | 'regenerate' | 'background'
  /** The image it's for. */
  sourceId: string
}

export interface Draft extends SendOptions {
  text: string
  /** Images attached to the message (the first with role "edit" is the one changed). */
  attachments?: MessageAttachment[]
  /** Files to discuss (Phase 11): text files and PDFs you attached, by their upload ids. */
  files?: string[]
  /** Set by an image card action (Variations, Regenerate, Remove background). */
  action?: ImageAction
  /** The style preset picked (its text is already in `text`; recorded on the message). */
  preset?: { id: string; name: string }
  /**
   * "Send now" while a reply is under way: added at its next step (after a
   * tool call, before the model is asked again). Mid-stream it waits until the
   * reply ends. Never stops the reply.
   */
  steer?: boolean
  /** "Animate SVG" (Phase 7b): the chat writes an animated SVG (from this SVG, or from the prompt). */
  animate?: AnimateRequest
  /**
   * A code drawing (1.14.0): the drawing in this chat you picked to change
   * ("Change this drawing…"). Absent: the newest one in the chat.
   */
  drawFrom?: string
  /** The composer's Name box (Phase 14a): the file name for this message's images (wins over the chat model's). */
  fileName?: string
  /**
   * "Write the prompt" (Phase 14b): a General-mode message whose reply is an
   * image prompt (the helper's instructions; no tools). It never carries a
   * mask or markup (General mode doesn't): only `helperLayer` says there is one.
   */
  helper?: boolean
  /** The helper's words only: Image 1 has a mask or markup in Direct (never sent with it). */
  helperLayer?: 'mask' | 'markup'
  /** A Direct message whose text came from this helper reply ("Use in Direct"; Phase 14b). */
  promptBy?: string
  /** "Try again" on this helper reply (Phase 14b): one at a time per reply. */
  again?: string
}

/** Where a Direct message's prompt came from (Phase 14b): a prompt helper reply. */
export interface PromptBy {
  /** The helper's reply. */
  messageId: string
  chatModel: ModelRef
  /** You changed the prompt before sending it. */
  edited: boolean
}

/** "Animate SVG": the SVG to animate (null: from the prompt alone). */
export interface AnimateRequest {
  sourceId: string | null
}

/**
 * An animated SVG is at most 256 KB; the reply that writes it may use this
 * many output tokens, counted at their worst case before it's sent (and sent
 * as its max_output_tokens, so it can't go over).
 */
export const ANIMATE_MAX_SVG_BYTES = 256 * 1024
export const ANIMATE_OUTPUT_TOKENS = 100_000

/**
 * A code drawing (1.14.0): the most output tokens (thinking included) one
 * request may use, counted before it's sent and sent as its limit; and the
 * most SVG a drawing may be, so any drawing can be sent back to be changed.
 */
export const DRAW_OUTPUT_TOKENS = 32_000
export const DRAW_MAX_SVG_BYTES = 100 * 1024

/** The tools whose arguments hold SVG code the chat model wrote. */
export const SVG_TOOLS: readonly string[] = ['animate_svg', 'draw_svg', 'edit_svg']

/**
 * A picture the chat model drew as code: no image model made it, so there's
 * nothing to vary, regenerate or paint a mask for.
 */
export function isCodeDrawing(
  a: { format: string; tool?: { name: string } } | null | undefined
): boolean {
  return a?.format === 'svg' && SVG_TOOLS.includes(a.tool?.name ?? '')
}

/** Why "Animate SVG" isn't there while Create is Code drawing: a message is one or the other. */
export const ANIMATE_WHILE_DRAWING =
  'Animate isn’t available while Create is Code drawing (SVG). Ask the drawing to move instead (“make the sun spin”), or pick an image model in Create.'

/** This message is a code drawing (Chat mode only: Direct and General ignore the choice). */
export function drawsCode(send: Pick<SendOptions, 'mode' | 'codeDrawing'>): boolean {
  return send.mode === 'chat' && !!send.codeDrawing
}

/** Why a message waits for your OK. */
export interface ConfirmNeed {
  /**
   * approval: a tool's approval setting asks for your OK (not about cost; the
   * card says "Allow" / "Skip"). The rest are the spending gate's reasons.
   */
  reason:
    | 'over-limit'
    | 'unknown-price'
    | 'video'
    | 'may-charge-again'
    | 'daily-cap'
    /** The spending record can't be read (1.8.1): nothing paid is sent; no override. */
    | 'spend-unreadable'
    | 'approval'
    /**
     * Phase 12b: a file tool shows what it read, to send or not (Send /
     * Cancel; never about cost). Only the PC can OK it, whatever Settings say.
     */
    | 'file'
    | 'budget'
    | 'billed-to-card'
    /** 1.9.0: its chat or image model is hidden or not available (a stop: pick another). */
    | 'model-unavailable'
  /**
   * What an OK for this card covers (see gate.ts): each reason, each budget
   * (`budget:<scope>`), card charges up to an amount. Only these.
   */
  items?: string[]
  /** This one need's item, when it isn't just its reason. */
  item?: string
  /** The estimate (USD of the known prices). */
  estimateUsd: number
  /** Over this per-request limit. */
  limitUsd?: number
  message: string
  /** A hard stop that can't be confirmed anywhere: the daily cap (raise it in Settings). */
  blocked?: boolean
  /** Asked from the phone: only the PC can OK it (the phone may still Skip). */
  pcOnly?: boolean
  /**
   * 1.10.2: this card's own id, new each time it's shown. An OK names it and
   * counts only for this card (cards saved before 1.10.2 have none: their
   * first OK gets a fresh card).
   */
  card?: string
  /**
   * 1.10.2: a waiting message's or a Retry's card: the fingerprint of the
   * request it was worked out for (a hash). Its OK counts only while the
   * request still has it.
   */
  binds?: string
}

/** An image in a reply (from the provider's image tool, the app's tools, or Direct mode). */
export interface ReplyImage {
  type: 'image'
  key: string
  /** Where in the reply's text it appears (characters). */
  at: number
  status: 'pending' | 'done' | 'failed'
  assetId?: string
  /** The image model that made it. */
  model?: ModelRef
  prompt?: string
  revisedPrompt?: string
  /** The app tool call that made it, if any. */
  callId?: string
  error?: ErrorInfo
  /** Saved in the app's data folder, waiting for the library folder (a drive that's not connected). */
  waitingForLibrary?: boolean
  /** Made with the app's own image tool because the daily cap is on (the provider's built-in tool otherwise). */
  capTool?: boolean
  /**
   * Made with the app's own image tool because it's a GIF (the built-in tool
   * doesn't document GIF) or an SVG (its author and svg_usage go only through
   * the Image API path). The name is kept for chats saved before SVG.
   */
  gifTool?: boolean
}

/**
 * Keep outside the mask (Phase 14c; only the card's button): the kept
 * version (`already`: it was there, none made again), or why not.
 */
export type KeepOutcome =
  | { keptId: string; checked: number; comparedWith: KeptComparedWith; already?: true }
  | { why: string }

/** A card's image: a masked edit's result (the button is offered), and its kept version if any. */
export interface KeepInfo {
  masked: boolean
  keptId?: string
  checked?: number
  /** What the kept version was compared with (the file that went). */
  comparedWith?: KeptComparedWith
}

type KeptComparedWith = KeptRecord['comparedWith']

/**
 * The check's words for the file a kept version was compared with: the
 * file itself needs none; a copy that went says which one.
 */
/** A reply that isn't working any more loses the notes that held only while it worked (1.7.2). */
export function dropWorkingNotes(m: Message): Message {
  if (!m.workingNotices?.length || m.status === 'sending' || m.status === 'streaming') return m
  const working = new Set(m.workingNotices)
  const notices = (m.notices ?? []).filter((n) => !working.has(n))
  return { ...m, notices: notices.length ? notices : undefined, workingNotices: undefined }
}

export function keptComparedLabel(c: KeptComparedWith | undefined): string | undefined {
  if (c === 'png-copy') return 'compared with the PNG copy that was sent'
  if (c === 'smaller-copy') return 'compared with the smaller copy that was sent'
  return undefined
}

/** The Keep check line (the card and the gallery's details say the same). */
export function keptCheckLine(checked: number, c: KeptComparedWith | undefined): string {
  const copy = keptComparedLabel(c)
  const n = checked.toLocaleString('en-US')
  return `Checked: 0 pixels changed outside the mask (${copy ? `${n} ${copy}` : `${n} compared`}).`
}

/** A tool card's icon (the window maps these; anything else gets the generic one). */
export type ToolIcon =
  | 'image-plus'
  | 'pencil'
  | 'clapperboard'
  | 'wrench'
  | 'sparkles'
  | 'book-open'
  | 'folder-open'
  | 'search'
  | 'file-text'

/**
 * A tool the chat model called (the app's own tools, and later add-ons'). Its
 * card label and icon come from the tool registry and are saved with it, so the
 * card still reads right after the tool is gone. Older records have neither:
 * the window falls back to its names for the three image tools.
 */
export interface ReplyTool {
  type: 'tool'
  key: string
  at: number
  name: 'create_image' | 'edit_image' | 'create_video' | 'next_step' | string
  /** The card's title ("Create image"). */
  label?: string
  icon?: ToolIcon
  /** A short line saying what it was asked to do, for tools without a prompt. */
  summary?: string
  status: 'waiting' | 'running' | 'done' | 'failed' | 'refused' | 'cancelled'
  /** The model it ran with (the one you chose, never the chat model's pick). */
  model?: ModelRef
  prompt?: string
  /**
   * no: it failed before any work at the provider (nothing was charged for it).
   * maybe: it failed after it may have reached the provider (1.9.2).
   */
  charged?: 'no' | 'maybe'
  /** Images it edited (asset ids). */
  inputs?: string[]
  estimate?: Cost
  confirm?: ConfirmNeed
  error?: ErrorInfo
  /** What the chat model was told (e.g. "This model can't edit images."). */
  note?: string
  /** Progress of a long job (0–1). */
  progress?: number | null
  /**
   * A video that finishes in the background (Phase 9b): the chat model was
   * told it started, and the clip arrives in this card. Stop on the card stops
   * waiting (Google can't cancel it; a clip it still finishes is saved).
   */
  detached?: boolean
  /** When it was sent (the card shows how long it's been). */
  startedAt?: number
  /**
   * A file tool's card (Phase 12b): what it read and where it goes (never the
   * content: that's on the PC only, in memory, until you choose).
   */
  file?: FileCardInfo
}

export type ReplyItem = ReplyImage | ReplyTool

export interface Message {
  id: string
  sessionId: string
  role: 'user' | 'assistant'
  createdAt: number
  updatedAt: number
  status: MessageStatus
  text: string
  /** User messages: what it's sent with. */
  send?: SendOptions
  /** User messages: the images attached to it (copies in the app's data folder, or chat images). */
  attachments?: MessageAttachment[]
  /** User messages: files you attached to discuss (Phase 11); they go with every later message too. */
  files?: MessageFile[]
  /** User messages made by an image card action. */
  action?: ImageAction
  /** The style preset it was sent with (its text is already in `text`). */
  preset?: { id: string; name: string }
  /** User messages sent from the phone companion (absent: from the PC). */
  origin?: 'phone'
  /** Queued messages: their place in the queue. */
  queueOrder?: number
  /** Queued with "Send now": added at the reply's next step (it goes before the rest of the queue). */
  steer?: boolean
  /** Sent as "Animate SVG" (Phase 7b). */
  animate?: AnimateRequest
  /** A code drawing: the drawing you picked to change (1.14.0). */
  drawFrom?: string
  /**
   * A code drawing: the drawing it changes (null: none), decided once, as its
   * turn in the queue comes (1.14.0). Its estimate, gate, OK, run and every
   * Retry use this one, whatever is drawn after it.
   */
  drawing?: string | null
  /** User messages: the Name box (Phase 14a). */
  fileName?: string
  /** Sent with "Write the prompt" (Phase 14b); on its reply too (shown as a Prompt card). */
  helper?: true
  /** A helper message: Image 1 has a mask or markup (words for the helper only, Phase 14b). */
  helperLayer?: 'mask' | 'markup'
  /** User messages (Direct): the prompt came from a helper reply (Phase 14b). */
  promptBy?: PromptBy
  /** User messages: "Try again" on this helper reply (Phase 14b). */
  again?: string
  /** Assistant messages (Chat and General mode): what the reply sent (Phase 14a). */
  sent?: ReplySent
  /** Assistant messages: the step the reply is in (0 = its first request; kept for a restart). */
  step?: number
  /** The estimate when it was (or will be) sent. */
  estimate?: Cost
  confirm?: ConfirmNeed
  /** Assistant messages: the user message it answers. */
  replyTo?: string
  items?: ReplyItem[]
  cost?: Cost
  /** The requests (journal ids) already counted in `cost`: each counts once, even when picked up again. */
  costJobs?: string[]
  error?: ErrorInfo
  /** A reply that stopped early may still have been charged. */
  charged?: 'no' | 'maybe'
  /** You pressed Stop and it's still stopping (shown as "Stopping…" until it ends). */
  stopping?: boolean
  /** Things you should know ("2.6 isn't available in chat yet; used 2.5"). */
  notices?: string[]
  /**
   * Which of `notices` hold only while the reply works (1.7.2: "Still queued
   * at OpenAI"): they go when it ends, however it ends (dropWorkingNotes).
   */
  workingNotices?: string[]
  /** The background job (journal) for this reply, while it runs. */
  jobId?: string
}

/** What the sidebar shows for a session that's working or just finished. */
export type SessionActivity = 'busy' | 'waiting' | 'finished' | 'failed'

/** A chat's contents for the chat screen. */
export interface SessionView {
  sessionId: string
  messages: Message[]
  /** The queue is paused (after a restart, or when a queued message needs your OK). */
  queuePaused: boolean
  busy: boolean
}

/** A change to an open chat (sent to the window as it happens). */
export interface ChatChange {
  sessionId: string
  messages: Message[]
  removed?: string[]
  queuePaused?: boolean
  busy?: boolean
}

/** A partial preview while an image is generated (never saved). */
export interface PartialPreview {
  sessionId: string
  messageId: string
  key: string
  index: number
  dataUrl: string
}

/** A search hit. */
export interface SearchHit {
  sessionId: string
  title: string
  /** Where the words matched ("…a red fox at night…"), or null for a title match. */
  snippet: string | null
  messageId?: string
}

/** What the app will send for one attached image (the tray shows it). */
export interface InputPlan {
  assetId: string
  role: AttachmentRole
  /** The file that goes: the image, or its copy (without location, PNG, smaller). */
  send: { assetId: string; mime: string; width: number; height: number; bytes: number }
  /** The copy it's sent as, and what changed in it. */
  changes?: CopyChange[]
  /** What was taken out of the copy ("GPS location (EXIF)"). */
  removed?: string[]
  /** Copies it still needs before it can go (you OK them when you send). */
  needs: { change: 'png' | 'smaller'; why: string; width?: number; height?: number }[]
  /** Why it can't go with this model (remove it or pick another model). */
  problem?: string
  /** The image has location data: removed in the copy, or sent (you chose to keep it). */
  location?: 'removed' | 'kept'
  /** What the file that goes carries besides pixels. */
  metadata: MetadataFact[]
  /** Its mask or markup (checked against the file that goes). */
  layer?: { kind: 'mask' | 'markup'; assetId: string; problem?: string }
}

/** What the estimate next to Send says. */
export interface Estimate {
  cost: Cost
  /** It would need your OK (and why). */
  confirm?: ConfirmNeed
  /** "Chat: GPT-6.2 Sol · Create: GPT-Image 2.6 Sunburst" */
  models: string
  /** Chat mode with images: the estimate includes one image (the model may make none, or more). */
  includesImage?: boolean
  /**
   * A PDF goes (Phase 11): the cost shown is the most
   * the request's input can cost (the model's input limit), "at most $X".
   */
  atMost?: boolean
  /** A Direct video (Phase 9b): it always asks, and this is the most it can cost. */
  video?: { boundUsd: number }
  /** Today's spend so far and the cap, when the daily cap is on. */
  today?: { usd: number; capUsd: number }
  /** Budgets past 75% / 90%, and credit notes (they don't ask). */
  warnings?: SpendWarning[]
  /** The attached images, as they'll be sent. */
  inputs?: InputPlan[]
  /** Why the attachments can't be sent as they are (too many, the model can't edit…). */
  inputProblem?: string
  /** "Animate SVG": its worst case with this chat model, and a cheaper one when there's one. */
  animate?: {
    worstUsd: number | null
    cheaper?: { ref: ModelRef; label: string; worstUsd: number }
    /** The SVG to animate can't be sent (gone, unreadable, too large): Send waits. */
    problem?: string
  }
}

/**
 * Send options in layers: the global defaults, then a project's defaults
 * (image options in part), then a chat's own choices. A later layer wins; a
 * project's add-on tool settings aren't send options and are left out.
 */
export function layerOptions(
  base: SendOptions,
  project?: SendOptionsPatch | null,
  session?: SendOptionsPatch | null
): SendOptions {
  let out = base
  for (const layer of [project, session]) {
    if (!layer) continue
    const { image, ...rest } = layer as SendOptionsPatch & {
      tools?: unknown
      namePattern?: unknown
    }
    delete (rest as { tools?: unknown }).tools
    delete (rest as { namePattern?: unknown }).namePattern
    out = {
      ...out,
      ...rest,
      ...(out.video || rest.video ? { video: { ...out.video!, ...(rest.video ?? {}) } } : {}),
      image: {
        ...out.image,
        ...(image ?? {}),
        extras: { ...out.image.extras, ...(image?.extras ?? {}) }
      }
    }
  }
  return out
}

/** The global defaults as send options (Settings → Generation defaults and Chat model). */
export function sendOptionsFrom(s: {
  generation: {
    mode: GenerationMode
    imageModel: ModelRef
    videoModel: ModelRef | null
    video?: VideoOptionValues
    size: string
    quality: string
    count: number
    format: string
    background: string
    partialImages: number
    extras: Record<string, string | number | boolean>
    stream: boolean
  }
  chat: { model: ModelRef; reasoningEffort: string }
}): SendOptions {
  const g = s.generation
  return {
    mode: g.mode,
    chatModel: s.chat.model,
    imageModel: g.imageModel,
    videoModel: g.videoModel,
    ...(g.video ? { video: { ...g.video } } : {}),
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
}

/** A message's text with a preset's snippet (before or after it, on its own line). */
export function withPreset(
  text: string,
  preset: { text: string; position: 'before' | 'after' } | null | undefined
): string {
  const snippet = preset?.text.trim()
  const t = text.trim()
  if (!snippet) return t
  if (!t) return snippet
  return preset!.position === 'before' ? `${snippet}\n\n${t}` : `${t}\n\n${snippet}`
}

/** A chat's own choices with a change merged in (image options key by key). */
export function mergeOverrides(
  cur: SendOptionsPatch | undefined,
  patch: SendOptionsPatch
): SendOptionsPatch {
  const out: SendOptionsPatch = { ...(cur ?? {}), ...patch }
  if (cur?.image || patch.image) {
    out.image = { ...(cur?.image ?? {}), ...(patch.image ?? {}) }
    if (cur?.image?.extras || patch.image?.extras)
      out.image.extras = { ...(cur?.image?.extras ?? {}), ...(patch.image?.extras ?? {}) }
  }
  return out
}

/** The send options that differ from the defaults (what a new chat keeps as its own). */
export function optionsPatch(base: SendOptions, d: SendOptions): SendOptionsPatch {
  const out: SendOptionsPatch = {}
  for (const k of [
    'mode',
    'chatModel',
    'imageModel',
    'videoModel',
    'video',
    'directVideo',
    'reasoningEffort',
    'stream',
    'skills',
    'appImageTools',
    'codeDrawing',
    // A print size picked on Home goes with image.size (Phase 14c).
    'print'
  ] as const)
    if (d[k] !== undefined && JSON.stringify(d[k]) !== JSON.stringify(base[k]))
      (out as Record<string, unknown>)[k] = d[k]
  const image: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(d.image))
    if (
      k !== 'extras' &&
      JSON.stringify(v) !== JSON.stringify((base.image as unknown as Record<string, unknown>)[k])
    )
      image[k] = v
  const extras = Object.fromEntries(
    Object.entries(d.image.extras ?? {}).filter(
      ([k, v]) => JSON.stringify(v) !== JSON.stringify(base.image.extras?.[k])
    )
  )
  if (Object.keys(extras).length) image.extras = extras
  if (Object.keys(image).length) out.image = image as SendOptionsPatch['image']
  return out
}
