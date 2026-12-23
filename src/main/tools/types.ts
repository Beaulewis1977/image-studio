// The tool plug-in system (docs/future-addons.md, Step 0): every tool the chat
// model can call is one plug-in object in the tool registry. The app's own
// image tools are its first entries; MCP servers, skills and hosted tools
// (the add-on phases, after 1.0) plug in the same way.
//
// A plug-in only says what it is, checks its arguments, estimates its cost
// and runs. Everything that keeps you safe is done once, for every tool, by
// the tool runner (src/main/chat/tool-runner.ts): the "never run twice" check,
// the card, your approval, the spending gate and the daily cap, the journal
// entry written before it runs, and counting its cost once.

import type { Message, SendOptions, ToolIcon } from '@shared/chat'
import type { FileCardContent, FileCardInfo } from '@shared/file-tools'
import type { ToolSource } from '@shared/tool-source'
import type { AssetTool } from '@shared/entities'
import type { Lineage } from '@shared/edits'
import type { Cost, ModelInfo, ModelRef, UsageLine } from '@shared/providers/types'
import type {
  ContextImage,
  ImageData,
  ImageFacts,
  ImageOptions,
  JobHandle,
  ResultRef,
  ToolCall
} from '../providers/types'

// Moved to src/shared/tool-source.ts (Phase 4: gallery records name the tool that made a file).
export type { ToolSource }

/**
 * What a tool can do, for its approval setting:
 *   read:   only looks;
 *   change: changes something;
 *   send:   sends your data somewhere;
 *   paid:   costs money.
 */
export type ToolRisk = 'read' | 'change' | 'send' | 'paid'

/**
 * When a tool waits for your OK (the add-on's setting, with per-tool overrides):
 *   always:  every call;
 *   changes: every call except `read` tools (the default for new add-ons);
 *   never:   no approval asked. The spending gate and the daily cap still apply.
 */
export type Approval = 'always' | 'changes' | 'never'

/** Approval settings over the tools' own defaults (in code for now; Settings in Add-ons A). */
export interface ApprovalOverrides {
  /** By add-on id. */
  addons?: Record<string, Approval>
  /** By tool name (wins over its add-on's setting). */
  tools?: Record<string, Approval>
}

/** A reply's turn, as the tools see it (fixed when the reply starts). */
export interface TurnInfo {
  send: SendOptions
  chatInfo?: ModelInfo
  imageInfo?: ModelInfo
  /** The video model, only when its provider can make videos. */
  videoInfo?: ModelInfo
  /**
   * How images are made in this turn: the provider's built-in image tool, the
   * app's image tools, or none (the chat model can't call tools, or there's no
   * image model).
   */
  imagePath: 'native' | 'tools' | 'none'
  /** The app's image tools are used only because the daily cap is on (said on the image card). */
  capTool: boolean
  /** … or only because the images are GIFs (the built-in tool doesn't document GIF). */
  gifTool?: boolean
  /** A message sent as "Animate SVG" (animate_svg is offered). */
  animate?: boolean
  /** A code drawing (1.14.0): only the drawing tools are offered. */
  draw?: boolean
  /**
   * The code drawing a message changes, with the code the chat model was sent
   * (edit_svg changes exactly this text). Absent: there's none in the chat.
   */
  drawFrom?: { assetId: string; handle: string; name: string; svg: string }
  /** Sent from the phone (convert_media isn't offered: the phone can't convert; nor the file tools). */
  phone?: boolean
  /** A "Write the prompt" message (Phase 14b): no file tools (Phase 12b). */
  helper?: boolean
  /**
   * A reply picked up after a restart (Phase 12b, round 1 of the review): no
   * file tools (a Cancel given before the restart, which turned them off for
   * the rest of the reply, isn't known any more).
   */
  recovered?: boolean
  /**
   * The skills for this turn (Phase 14a; Chat and General modes): in use (in
   * full in the instructions) and listed (load_skill can read them).
   */
  skills?: { inUse: string[]; listed: string[] }
}

/** One call, as a plug-in sees it. */
export interface ToolCallCtx {
  sessionId: string
  /** The reply it's in. */
  messageId: string
  call: ToolCall
  turn: TurnInfo
  /** The message the reply answers. */
  user?: Message
  /** The chat up to this reply (messages queued meanwhile left out). */
  messages: Message[]
  signal: AbortSignal
  /** Why the chat model wouldn't take this picture in the call's result (its provider's own limits), or null. */
  imageProblem?: (img: ImageFacts) => string | null
}

/** What the card shows about a call (set from its checked arguments). */
export interface CardFields {
  prompt?: string
  /** The model it runs with (the one you chose, never the chat model's pick). */
  model?: ModelRef
  /** Images it uses (asset ids). */
  inputs?: string[]
  summary?: string
}

/** The arguments are fine: what the call will do. */
export interface Checked<A> {
  ok: true
  args: A
  card?: CardFields
}

/** The call can't go: nothing is run, and the chat model is told why. */
export interface Rejected {
  ok: false
  /** failed: the model got something wrong (an unknown image id…); refused: it can't be done here. */
  status: 'failed' | 'refused'
  /** What the card says. */
  note: string
  /** What the chat model is told. */
  tell: string
  card?: CardFields
}

/** A call's estimate before it runs. */
export interface Priced {
  /** `unknown` set when part of the price isn't known. */
  estimate: Cost
  /** An upper bound, used for the daily cap's hard stop when the cap is on (else the estimate). */
  bound?: Cost
  /** A video: the gate always asks first, and its bound is what's held (the video budget's stop). */
  video?: boolean
  /** A video: its length and resolution as sent ("5 s, 720p"), said in its OK (1.10.1). */
  clip?: string
}

/** What's written in the jobs journal (synced) before the call runs. */
export interface JournalSpec {
  /** image / video: a provider request (resumed after a restart from its provider id). tool: anything else. */
  op: 'image' | 'video' | 'tool'
  /** The provider it goes to, or the tool's source ("app", an add-on id). */
  provider: string
  model: string
  prompt?: string
  lineage?: Lineage
  /** A video's length, resolution and aspect ratio (kept with its clip in the gallery). */
  videoOptions?: { duration?: number; resolution?: string; aspectRatio?: string }
}

/** What a saved result records (its card and the library show it). */
export interface SaveMeta {
  ref: ModelRef
  chatRef?: ModelRef
  prompt: string
  parentId?: string | null
  options?: ImageOptions
  /** Made with the app's image tool because the daily cap is on (said on the image card). */
  capTool?: boolean
  /** Made with the app's image tool because it's a GIF (said on the image card). */
  gifTool?: boolean
  lineage?: Lineage
  /** The tool that made it (added by the tool runner). */
  tool?: AssetTool
  /** The file name the chat model gave (Phase 14a; the Name box wins over it). */
  name?: string
  /** What each image cost (its share of the call) and the call's estimate ("What was sent"). */
  cost?: Cost
  estimate?: Cost
}

export interface RunCtx extends ToolCallCtx {
  /** The provider's id for the request: journaled (awaited) before anything else. */
  onJob(handle: JobHandle): Promise<void>
  onProgress(fraction: number | null): void
  onPartial(index: number, image: ImageData): void
  /**
   * The final spending check, called by a provider that sends in one step as
   * the last step before its request (Gemini's images and clips): it throws
   * to send nothing.
   */
  beforeSend?(): void
  /**
   * What's held for this call, as written in its job before it was sent: a
   * result with no usage reported counts exactly this (1.8.3).
   */
  held?: Cost
  /**
   * Save results into this reply and the library (bytes, or downloads from
   * the URLs the provider returned, never with a key), through the reply's
   * own runtime (it works even if the chat was closed meanwhile).
   */
  saveResults(results: ResultRef[], meta: SaveMeta): Promise<{ ids: string[]; failed: number }>
  /** This reply's chat as it is now (after results were saved). */
  messagesNow(): Message[]
  /** A file tool (Phase 12b): its card as it was shown (where it goes, with your Send). */
  file?: FileCardInfo
}

/** A file a tool made (types only for now: the add-on phases use it). */
export interface ToolFile {
  assetId: string
  name: string
  mime: string
}

/** What a finished call gives back to the chat model. */
export interface ToolResult {
  output: string
  /**
   * A file tool (Phase 12b): whether what you chose to Send went into the
   * result (false: refused at Send, say the folder's AI access was turned off
   * meanwhile; nothing from it went).
   */
  fileSent?: boolean
  images?: ContextImage[]
  files?: ToolFile[]
  /** Results that were paid for but couldn't be saved (its journal entry stays open, to fetch them again). */
  unsaved?: number
  /** Shown on the call's card (e.g. why a batch made fewer images than asked). */
  note?: string
}

/**
 * A call that ran: what it used (its cost), and how to finish it. A failure in
 * `run` means nothing was done (the card says "Failed"); once `run` returns, it
 * was paid for, so a failure in `finish` leaves its journal entry open (picked
 * up again after a restart, never run again).
 */
export interface ToolRun {
  usage: UsageLine[]
  /** No usage reported: the call settles at exactly what was held for it (1.8.3). */
  usageMissing?: boolean
  /** A video's results (Phase 9b): a clip that finishes in the background is saved by the clip runner. */
  results?: ResultRef[]
  finish(): Promise<ToolResult>
}

/**
 * A file tool's card (Phase 12b, hard rule 9): what check() read, shown to
 * you before anything goes, always (whatever the approval settings say),
 * OK'd on the PC only (reason 'file'); run() sends exactly that.
 */
export interface FileCardSpec<A> {
  /**
   * What the card shows (saved with the chat: no content) and the content
   * itself (memory only, the PC's window only). `adds`: what it adds to the
   * next request (characters of text, images), for the card's estimate.
   */
  preview(
    args: A,
    ctx: ToolCallCtx
  ): {
    info: FileCardInfo
    content: FileCardContent
    adds: { chars: number; images: number }
  }
  /** You chose Cancel (or the reply was stopped): logged; nothing was sent. `info`: the card as it was shown. */
  cancelled(args: A, ctx: ToolCallCtx, info: FileCardInfo): void
  /**
   * This folder (by id, from a card you sent: FileCardInfo.folderId) is still
   * approved, with "The AI may read" on: what was sent from it may go again
   * in the reply's later requests (checked before each one).
   */
  folderAllowed(folderId: string): boolean
  /** The tools one Cancel turns off for the rest of the reply. */
  group: readonly string[]
  /** What the chat model is told on Cancel. */
  cancelTell: string
}

export interface ToolPlugin<A = unknown> {
  /** Unique; what the chat model calls (^[a-z][a-z0-9_]{0,63}$). */
  name: string
  description(turn: TurnInfo): string
  /**
   * Strict-mode JSON Schema for its arguments, for this turn (descriptions may
   * name the chosen model's limits): every property required, no extra ones
   * (optional values are nullable).
   */
  parameters(turn: TurnInfo): Record<string, unknown>
  source: ToolSource
  risk: ToolRisk
  /** Its own approval setting (overrides go on top). */
  approval: Approval
  card: { label: string; icon?: ToolIcon }
  /** One of the app's image tools: offered only when the turn makes images with them. */
  imageTool?: boolean
  /**
   * The video tool (Phase 9b): offered whenever a video model is chosen and
   * the chat model can call tools, alongside the provider's own image tool too.
   */
  videoTool?: boolean
  /**
   * A long job (video): once its provider has an id for it, the call returns
   * to the chat model ("started") and its result arrives in its card in the
   * background (src/main/chat/clips.ts waits for its stream; a clip that was
   * being made when the app closed is lost). Before that it runs like any
   * other call.
   */
  detach?: boolean
  /** Its arguments can be very long (ToolDef.longInput). */
  longInput?: boolean
  /** A drawing tool (1.14.0): offered for a code drawing only, where nothing else is. */
  draws?: boolean
  /**
   * Offered in General mode too (Phase 11 offers no tool there; Phase 12's
   * file tools will set this). Absent: never offered in General mode.
   */
  general?: boolean
  /** A file tool (Phase 12b): its card before anything is sent. */
  fileCard?: FileCardSpec<A>
  /**
   * A line it adds to the tool guidance in the instructions while it's
   * offered (the file tools' folders and their data rule; the same line from
   * several tools is added once).
   */
  guidance?(turn: TurnInfo): string
  /** Offered in this turn (e.g. edit only when the image model can edit). */
  offered(turn: TurnInfo): boolean
  /** The model it runs with, for its card (before its arguments are checked). */
  runsWith?(turn: TurnInfo): ModelRef | undefined
  /** Check and resolve the model's arguments (never throws for bad arguments). */
  check(args: unknown, ctx: ToolCallCtx): Promise<Checked<A> | Rejected>
  estimate(args: A, ctx: ToolCallCtx): Priced
  journal(args: A, ctx: ToolCallCtx): JournalSpec
  run(args: A, ctx: RunCtx): Promise<ToolRun>
}
