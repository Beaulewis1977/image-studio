// The provider interface's operations half (main process only): what the app
// asks of a provider. Every provider (OpenAI now; Gemini, Runway, Atlas Cloud,
// Microsoft Foundry and custom OpenAI-compatible endpoints later) implements
// the parts its models support, in these terms. Chat, sessions, the library,
// costs and (later) the gallery and phone use only these types.
//
// Two styles of work are covered:
//  - a quick reply (one request answers, possibly streamed), and
//  - a long-running job (submit, check until done, download the result). A
//    provider reports its job's id through `onJob` as soon as it has one, so
//    the app can journal it and resume checking after a restart: a paid job is
//    never lost or paid for twice.

import type {
  Cost,
  ErrorInfo,
  ModelInfo,
  ModelRef,
  OptionValue,
  ProviderHost,
  ProviderId,
  ProviderKind,
  RemovedProvider,
  ThirdPartyInfo,
  UsageLine
} from '@shared/providers/types'
import type { PriceEntry, PriceTable } from '@shared/pricing'
import type { NewModel } from '@shared/new-models'
import { redactSecrets } from '../core/secret-text'

export interface ImageData {
  mime: string
  bytes: Uint8Array
}

/** An image in the conversation that may be sent to a provider. */
export interface ContextImage {
  assetId: string
  /** The short name the chat model uses for it ("img_3"). */
  handle: string
  mime: string
  load: () => Promise<Uint8Array>
  /** The provider's own id for it, when that provider made it (e.g. an image_generation_call id). */
  nativeId?: { provider: ProviderId; id: string }
  /** The prompt it was made with (revised, when the model rewrote it). */
  prompt?: string
  /** Its facts for the model ("animated GIF, 3 frames, 0.6 s, 1024×640"): it sees one picture only. */
  facts?: string
  /** The file that goes for it (a copy without location…), resolved once. */
  sendId?: string
  /** That file is a copy without location data. */
  locationFree?: boolean
  /** Never sent as pixels (a copy meant to have no location that has some): a text line only. */
  withheld?: boolean
  /**
   * Over 40 MP (1.10.0, LARGE_IMAGE_PIXELS): never sent as pixels (no chat
   * model's request takes an image that size), a text line that says so.
   */
  tooLarge?: boolean
  /** The SHA-256 of the bytes `load` last gave (shared by copies of this object; Phase 14c keep). */
  loaded?: { sha256?: string }
  /**
   * An image the AI's read_file read from your folders (Phase 12b): where it
   * is ("Art/fox.png"). Never an asset (never in the gallery); sent in its
   * tool result only, as you saw it on its file card.
   */
  fromFile?: string
}

/**
 * A file you attached to discuss (Phase 11): text the app reads and sends as
 * text, or a PDF sent as the provider's documented file block. It goes with
 * every later message in the chat.
 */
export interface ContextFile {
  assetId: string
  /** The name you attached it with (never a folder). */
  name: string
  kind: 'text' | 'pdf'
  mime: string
  bytes: number
  /** Text: characters. */
  chars?: number
  load: () => Promise<Uint8Array>
}

export interface ToolCall {
  /** The provider's call id (answered with the same id). */
  id: string
  name: string
  /** The parsed arguments (null when they weren't valid JSON). */
  args: unknown
}

/** One entry of the app's own copy of a conversation (always complete enough to rebuild it). */
export type ContextItem =
  | { key: string; role: 'user'; text: string; images: ContextImage[]; files?: ContextFile[] }
  | {
      key: string
      role: 'assistant'
      text: string
      /** Images the assistant made in this reply. */
      images: ContextImage[]
      toolCalls: ToolCall[]
    }
  | {
      key: string
      role: 'tool'
      callId: string
      name: string
      output: string
      images: ContextImage[]
    }

/** A tool the app offers the chat model (JSON Schema parameters). */
export interface ToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
  /**
   * Its arguments can be very long (a whole SVG; 1.14.0): a provider that
   * holds a long argument back until it's finished is asked to stream it.
   */
  longInput?: boolean
}

/** Image options after the session → project → global defaults and the model's limits. */
export interface ImageOptions {
  size?: string
  quality?: string
  count: number
  format?: string
  background?: string
  /** Partial previews to stream (0: none). */
  partialImages: number
  /** The model's own extra options, by option id. */
  extras: Record<string, OptionValue>
}

export interface VideoOptions {
  duration?: number
  resolution?: string
  aspectRatio?: string
  audio?: boolean
  extras: Record<string, OptionValue>
}

/** The provider's note on how to continue a conversation (e.g. OpenAI's previous_response_id). */
export interface ChatState {
  provider: ProviderId
  model: string
  /** The key of the last context item the provider has (the chain is valid while that's unchanged). */
  lastKey: string
  /** How many context items it covers. */
  count: number
  at: number
  data: Record<string, unknown>
  /**
   * The note is kept for the next message: it's keyed by the app's own items
   * and sent back whole (Gemini's stateless steps). Absent: it's only for the
   * next step of the same reply (OpenAI's stored response).
   */
  keepAfterTools?: boolean
}

export interface ChatRequest {
  model: string
  /** The app's, the session's and (Phase 5) the project's instructions. */
  instructions: string
  /** The whole conversation, from the app's own copy. */
  context: ContextItem[]
  reasoningEffort?: string
  /** The app's own tools (mix and match: the image or video model is another provider's). */
  tools: ToolDef[]
  /** Make the model call this one of the app's tools (a masked edit goes through edit_image). */
  toolChoice?: string
  /** The provider's own image tool, with the image model you chose (same provider only). */
  nativeImage?: { model: string; options: ImageOptions }
  /** The note from the last turn of this branch, if any (the provider checks it still applies). */
  state?: ChatState
  /** Let the provider keep the response so an interrupted turn can resume (Settings → Advanced). */
  resumable: boolean
  /**
   * The chat model can't read images (a new chat model without "Sees
   * images", 1.9.0): every image goes as its text line. (A custom endpoint
   * reads this from its own model.)
   */
  textOnly?: boolean
  /**
   * The most output (and reasoning) tokens the reply may use: set from what's
   * left under the daily cap, so the cap is a hard stop.
   */
  maxOutputTokens?: number
}

export interface JobHandle {
  provider: ProviderId
  op: 'chat' | 'image' | 'video'
  /** The provider's id for the request or job. */
  id: string
  /** Where a resumed stream picks up (e.g. the last sequence number). */
  cursor?: string
  data?: Record<string, unknown>
}

export type ChatEvent =
  | { type: 'text'; delta: string }
  /** The whole reply text (a resumed reply read whole: it replaces what was saved while streaming). */
  | { type: 'text-replace'; text: string }
  | { type: 'image-start'; key: string }
  | { type: 'image-partial'; key: string; index: number; image: ImageData }
  | {
      type: 'image-done'
      key: string
      image: ImageData
      model: ModelRef
      revisedPrompt?: string
      size?: string
      quality?: string
      background?: string
      nativeId?: string
      /** The provider's tool said whether it made a new image or edited one. */
      action?: 'generate' | 'edit'
    }
  | { type: 'image-failed'; key: string; error: ErrorInfo }
  /**
   * Something you should know ("GPT-Image 2.6 isn't available in chat yet; used
   * 2.5 Sunburst"). `whileWorking`: it holds only while the reply works (it goes
   * when the reply ends, however it ends). `gone`: a note this run showed no
   * longer applies (taken off; the reply's state is never changed by it).
   */
  | { type: 'notice'; text: string; whileWorking?: true; gone?: true }

export interface ChatOutcome {
  status: 'completed' | 'incomplete'
  /** Why it's incomplete ("max_output_tokens", "content_filter"…). */
  reason?: string
  /** The app's tools the model called: the app runs them, then continues the turn. */
  toolCalls: ToolCall[]
  usage: UsageLine[]
  /**
   * The provider reported no usage (a custom endpoint may not): the reply
   * settles at exactly what was held for it, never less.
   */
  usageMissing?: boolean
  /**
   * With usageMissing: what its own image tool reported all the same. Only for
   * its images' own cost (the gallery, exports): it's inside what was held,
   * never counted again.
   */
  imageUsage?: UsageLine[]
  /** The note to continue from next turn. */
  state?: ChatState
}

/** What the app gives every operation. */
export interface OpContext {
  signal: AbortSignal
  /**
   * The provider has an id for this request or job: the app journals it
   * (awaited) before anything else happens, so a restart can resume it.
   */
  onJob(handle: JobHandle): Promise<void>
  /** A newer resume position (saved now and then, not on every event). */
  onCursor?(cursor: string): void
  /** Progress of a long job (0–1, or null when the provider doesn't say). */
  onProgress?(fraction: number | null, label?: string): void
  /**
   * Called synchronously as the last step before the request is sent (a
   * video's final spending check, Phase 9b): it throws to send nothing.
   */
  beforeSend?(): void
}

export interface ChatContext extends OpContext {
  emit(e: ChatEvent): void
}

export interface ImageRequest {
  model: string
  prompt: string
  options: ImageOptions
  /** Images to edit, or reference images (only as many as the model takes). The first is the one edited. */
  inputs: ContextImage[]
  /** A mask on the first input (transparent where it may change). Only where the model's caps say `mask`. */
  mask?: ContextImage
  /** A markup layer on the first input. Only where the caps say `markup`; never with a mask. */
  markup?: ContextImage
}

export interface ImageContext extends OpContext {
  onPartial?(index: number, image: ImageData): void
}

/** A result: the bytes, or a URL the provider returned for this job (downloaded without the key). */
export type ResultRef =
  | { kind: 'bytes'; image: ImageData; revisedPrompt?: string }
  | { kind: 'url'; url: string; mime?: string; revisedPrompt?: string }

export interface ImageOutcome {
  results: ResultRef[]
  usage: UsageLine[]
  notices?: string[]
  /**
   * Images came back with no usage reported (1.8.3): the request settles at
   * exactly what was held for it, once, split across its images.
   */
  usageMissing?: boolean
}

export interface VideoRequest {
  model: string
  prompt: string
  options: VideoOptions
  inputs: ContextImage[]
}

export interface VideoOutcome {
  results: ResultRef[]
  usage: UsageLine[]
}

/** A provider error, with whether the request may already have been charged. */
export class ProviderError extends Error {
  /** What the provider said, with every saved key taken out (it's logged, shown and sent to the phone). */
  readonly info: ErrorInfo
  constructor(
    info: ErrorInfo,
    /** no: nothing was accepted. maybe: the request may have reached the provider. */
    readonly charged: 'no' | 'maybe' = 'no'
  ) {
    const clean = cleanError(info)
    super(clean.message)
    this.info = clean
    this.name = 'ProviderError'
  }
}

/** An error's text with every saved key (any provider's) redacted. */
export function cleanError<T extends { title?: string; message: string; code?: string }>(
  info: T
): T {
  return {
    ...info,
    ...(info.title !== undefined ? { title: redactSecrets(info.title) } : {}),
    message: redactSecrets(info.message),
    ...(info.code !== undefined ? { code: redactSecrets(info.code) } : {})
  }
}

export interface ProviderInfo {
  id: ProviderId
  label: string
  kind: ProviderKind
  hosts: ProviderHost[]
  thirdParty?: ThirdPartyInfo
  /** Hosts of its terms and privacy pages (links open in the browser). */
  linkHosts?: string[]
  /** A fake provider (tests, `--fixtures --fake-providers`); never in the packaged app. */
  testOnly?: boolean
  /**
   * false: closing a streamed reply isn't known to stop what it's charged
   * (the provider can't be asked to cancel it or what it used), so a Stop
   * keeps its whole hold. Absent: a closed stream stops it, and the hold is
   * cut down to what it could have made by then.
   */
  stopEndsCharges?: boolean
  /** A custom endpoint you removed (its models' saved labels, for old messages). */
  removed?: RemovedProvider
}

/** What a provider estimates before a request (the app prices it with the provider's table). */
/** An image's size, when it's known (for an upper bound on what it costs as an input). */
export interface ImageDims {
  width?: number
  height?: number
}

/** An image as it would be sent (for a provider's own limits). */
export interface ImageFacts {
  mime: string
  bytes: number
  width: number
  height: number
}

/** What a chat request holds, for an upper bound on its input. */
export interface RequestSize {
  /** UTF-8 bytes of all its text (instructions, messages, tool calls and results, tool definitions). */
  bytes: number
  /** Items (messages, tool calls, tool results). */
  items: number
  images: ImageDims[]
  /** PDFs in it (Phase 11): its input is bounded by the model's input limit. */
  pdfs?: number
}

export interface Estimator {
  chat?(model: string, inputChars: number, imageInputs: number): UsageLine[]
  /** Characters a token, as `chat` counts them (absent: 4). */
  charsPerToken?: number
  /**
   * Upper bounds, for the daily cap's hard stop: never less than the request
   * can cost (output tokens: one, as the price per token; the app bounds how
   * many). Absent: the cap works from the estimate. null: this request can't
   * be bounded (with the daily cap on, it isn't sent).
   */
  chatBound?(model: string, input: RequestSize): UsageLine[] | null
  /** null: this model's cost can't be bounded (with the daily cap on, it isn't sent). */
  imageBound?(
    model: string,
    options: ImageOptions,
    promptBytes: number,
    inputs: ImageDims[]
  ): UsageLine[] | null
  /** `inputs`: the input images that go (their sizes, when known), or how many. */
  image?(
    model: string,
    options: ImageOptions,
    promptChars: number,
    inputs: number | ImageDims[]
  ): UsageLine[] | null
  /** `inputs`: how many input images go (a start image or references). */
  video?(
    model: string,
    options: VideoOptions,
    promptChars?: number,
    inputs?: number
  ): UsageLine[] | null
  /**
   * The most a video can cost (the video budget's hard stop, and what's held
   * while it's made). Absent: its estimate.
   */
  videoBound?(
    model: string,
    options: VideoOptions,
    promptBytes: number,
    inputs: number
  ): UsageLine[] | null
}

export interface ChatOps {
  run(req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome>
  /**
   * The provider's note for a reply that ends right after the app's tools ran,
   * with no further round (1.8.3: a send the final limits check refused,
   * "Send now", the tool-step limit): from `req`, whose context ends with that
   * step's tool results, so each call kept in the note has its result.
   * Absent: the last round's note is kept.
   */
  noteAfterTools?(req: ChatRequest): ChatState | undefined
  /**
   * What the provider still has for this request, when it goes on from a
   * stored response (1.12.1): every token of it is billed as input again, and
   * it can hold more than the app's copy (an earlier step's tool results after
   * a restart, the model's reasoning). `tokens`: as the provider reported them;
   * `from`: the first context item they may not count. Absent, or undefined:
   * the request is sent whole from the app's copy.
   */
  carried?(req: ChatRequest): { tokens: number; from: number } | undefined
  /**
   * Why this provider wouldn't take a picture a tool is about to return into
   * this reply (its own limits; 1.13.0), as its card says it, or null. `req`:
   * with what the step's tools returned so far. Asked before a file card is
   * offered, so what the card says was sent really goes. Absent: it takes any
   * the app sends.
   */
  imageProblem?(req: ChatRequest, img: ImageFacts): string | null
  /** Pick up a turn after a restart (absent: the provider can't). `req`: the turn, rebuilt from the app's copy. */
  resume?(handle: JobHandle, req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome>
  /** Stop it at the provider too, where the provider allows it. */
  cancel?(handle: JobHandle): Promise<void>
  /**
   * A request that ended early (stopped, or picked up after it was): what the
   * provider says about it, read back by its id (nothing is sent again). null:
   * the provider can't say (it doesn't keep the request). `usage` is null until
   * the provider reports what it cost.
   */
  ended?(handle: JobHandle, model: string): Promise<EndedChat | null>
}

/** A chat request that ended early, as its provider reports it. */
export type EndedChat =
  /** Still running there (a cancel hasn't taken yet): it may cost all it was allowed. */
  | { running: true }
  | {
      running: false
      /** What it cost, when the provider reports it (with every image it made). */
      usage: UsageLine[] | null
      /** The provider's own image tool started an image in it. */
      image: boolean
      /**
       * Images its own image tool finished (they're paid for), as the stream
       * would have sent them: saved even when the reply was stopped first.
       */
      images?: Extract<ChatEvent, { type: 'image-done' }>[]
    }

export interface ImageOps {
  run(req: ImageRequest, ctx: ImageContext): Promise<ImageOutcome>
  resume?(handle: JobHandle, ctx: ImageContext): Promise<ImageOutcome>
  cancel?(handle: JobHandle): Promise<void>
}

export interface VideoOps {
  run(req: VideoRequest, ctx: OpContext): Promise<VideoOutcome>
  resume?(handle: JobHandle, ctx: OpContext): Promise<VideoOutcome>
  cancel?(handle: JobHandle): Promise<void>
}

/** A batch at the provider (Phase 15), in the app's own words. */
export interface BatchInfo {
  id: string
  /** The provider's status word (OpenAI: validating, in_progress, finalizing, completed, failed, expired, cancelling, cancelled). */
  status: string
  /** Finished: its results (if any) can be read; nothing more will run. */
  ended: boolean
  /** It never ran (the input was refused): nothing was charged. */
  refused: boolean
  inputFileId: string | null
  outputFileId: string | null
  errorFileId: string | null
  createdAt: number
  /** When it ended (ms), if it has. */
  endedAt: number | null
  counts: { total: number; completed: number; failed: number }
  /** Usage totals, when reported. */
  usage: { input: number; output: number } | null
  /** The provider's message for a refused batch. */
  errors: string | null
  metadata: Record<string, string>
}

/** One request of an image batch (one image). */
export interface BatchImageLine {
  customId: string
  model: string
  prompt: string
  size: string
  quality: string
  format: 'jpeg'
  compression: number
}

/** One result line read back: an image with its cost, or a failure. */
export type BatchResult =
  | { customId: string; ok: true; image: Buffer; cost: Cost; format: string | null }
  | { customId: string; ok: false; code: string; message: string; cost: Cost | null }

/**
 * Batch image jobs (Phase 15; OpenAI's Batch API only): an input file
 * uploaded, a batch created from it, checked until it ends, its results
 * file downloaded a piece at a time.
 */
export interface ImageBatchOps {
  /** One request line (JSON, no line break). */
  line(l: BatchImageLine): string
  /** A result line → its image or failure (null: not a result line). */
  parseResult(text: string, model: string): BatchResult | null
  /** The batch price of usage lines (USD; unknown → null). */
  price(lines: UsageLine[]): Cost
  /** The estimate and the most one request can cost (usage lines). */
  estimate(l: BatchImageLine): { estimate: UsageLine[]; bound: UsageLine[] } | null
  /** The most a batch's usage totals can cost (every input token at the dearest input rate). */
  usageBound(model: string, usage: { input: number; output: number }): number
  /** Upload the request file: exactly these bytes (the ones the OK hashed). */
  uploadInput(bytes: Uint8Array, signal?: AbortSignal): Promise<string>
  create(inputFileId: string, metadata: Record<string, string>): Promise<BatchInfo>
  get(id: string): Promise<BatchInfo>
  list(after?: string): Promise<{ data: BatchInfo[]; more: boolean }>
  cancel(id: string): Promise<BatchInfo>
  /** Download a results file into `to` (streamed); resolves with its size. */
  download(fileId: string, to: string, signal?: AbortSignal): Promise<number>
}

export interface Provider {
  readonly info: ProviderInfo
  /** The dated price table (bundled; editable from Phase 5). */
  prices(): PriceTable
  /**
   * Your prices for one of its new chat models (1.9.0), as entries in the
   * units it reports usage in (absent: it has no new models). They go after
   * the bundled entries, so a model the map learns later keeps its own.
   */
  newModelPrices?(model: string, s: NewModel): PriceEntry[]
  hasKey(): boolean
  /** The models this key can use, with their capabilities (from the cache when offline). */
  models(): ModelInfo[]
  /**
   * A model that isn't in models() (1.9.0, round 1 of review, P1 #4): a chat
   * model its capability map doesn't know is a new model with your saved
   * entry, whether or not the models list has been read (never a known
   * model's defaults). undefined: a mapped model, or the provider has none.
   */
  unlisted?(model: string): ModelInfo | undefined
  /** Fetch the models list again (the connection test). */
  refreshModels(): Promise<void>
  /** The models list state changed (refresh started or ended, key changed). */
  onModelsChanged(fn: () => void): () => void
  /** The last refresh's error, if it failed. */
  modelsError(): ErrorInfo | undefined
  refreshing(): boolean
  fetchedAt(): number | undefined
  readonly estimate: Estimator
  readonly chat?: ChatOps
  readonly image?: ImageOps
  readonly video?: VideoOps
}
