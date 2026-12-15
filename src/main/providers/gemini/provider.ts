// The Google Gemini provider (Phase 9a): chat and Nano Banana images through
// the Interactions API, with an API key only (never a Google sign-in).
// Everything Gemini-specific stays in this folder; the rest of the app sees
// only the common types.
//
// No resume after a restart for chat and images (approved 2026-11-24): with
// `store: false` Google keeps nothing to pick up, so an interrupted reply
// shows Retry, and a request cut off counts as maybe charged (its hold stays).
//
// Video (Phase 9b, approved 2026-11-28, round 3): a Gemini Omni clip is one
// streamed request with `store: false`, like chat and images: Google keeps
// nothing, and nothing is checked or sent again (no resume). Google can't
// cancel an Omni clip (no cancel).

import type { ModelInfo } from '@shared/providers/types'
import type { PriceTable } from '@shared/pricing'
import type {
  ChatContext,
  ChatOutcome,
  ChatRequest,
  ImageContext,
  ImageRequest,
  OpContext,
  Provider,
  VideoRequest
} from '../types'
import { GEMINI_ID, isNewChatModel, mappedIds, modelInfo } from './capabilities'
import { newModelEntry, newModelInfo, type NewModel } from '@shared/new-models'
import type { GeminiClient } from './client'
import { noteAfterTools, runChat, runImages } from './interactions'
import type { GeminiModels } from './models'
import {
  boundChat,
  boundImage,
  boundVideo,
  chatHint,
  estimateChat,
  estimateImage,
  estimateVideo,
  geminiPrices,
  newModelPrices
} from './prices'
import { runVideo, VIDEO_TIMING, type VideoTiming } from './video'

export interface GeminiProviderDeps {
  client: () => GeminiClient
  models: GeminiModels
  hasKey: () => boolean
  /** What you entered for new chat models (1.9.0; absent: nothing). */
  added?: () => Record<string, NewModel>
  now?: () => Date
  /** How long a clip's stream may go quiet, and its size limit (tests make them small). */
  videoTiming?: VideoTiming
}

export class GeminiProvider implements Provider {
  readonly info = {
    id: GEMINI_ID,
    label: 'Google Gemini',
    kind: 'builtin' as const,
    hosts: [{ origin: 'https://generativelanguage.googleapis.com', source: 'fixed' as const }],
    // Its terms, keys and billing pages open in the browser.
    linkHosts: ['aistudio.google.com', 'ai.google.dev', 'policies.google.com'],
    // Nothing to cancel or read back (store: false), and thinking isn't seen
    // as it's made: a Stop keeps the whole hold.
    stopEndsCharges: false
  }

  constructor(private readonly d: GeminiProviderDeps) {}

  private now(): Date {
    return this.d.now?.() ?? new Date()
  }

  prices(): PriceTable {
    return geminiPrices(this.now())
  }

  newModelPrices(model: string, s: NewModel) {
    return newModelPrices(model, s)
  }

  unlisted(model: string): ModelInfo | undefined {
    if (mappedIds().includes(model)) return undefined
    const ref = { provider: GEMINI_ID, model }
    return newModelInfo(ref, newModelEntry(this.d.added?.(), ref))
  }

  hasKey(): boolean {
    return this.d.hasKey()
  }

  /**
   * The mapped models the key can use (the list read from Google), or all the
   * mapped ones when it hasn't been read yet (so a chosen model still shows
   * with its options; requests say when the key can't use it). Then (1.9.0)
   * the new chat models the list has: generateContent and isNewChatModel.
   */
  models(): ModelInfo[] {
    const ids = this.d.models.ids()
    const allowed = ids ? new Set(ids) : null
    const hint = (id: string): string | undefined => chatHint(id, this.now())
    const mapped = mappedIds()
      .filter((id) => !allowed || allowed.has(id))
      .map((id) => modelInfo(id, hint))
      .filter((m): m is ModelInfo => !!m)
    const added = this.d.added?.()
    const fresh = (ids ?? [])
      .filter((id) => this.d.models.generates(id) && isNewChatModel(id))
      .map((id) => {
        const ref = { provider: GEMINI_ID, model: id }
        return newModelInfo(ref, newModelEntry(added, ref))
      })
    return [...mapped, ...fresh]
  }

  async refreshModels(): Promise<void> {
    await this.d.models.refresh()
  }

  onModelsChanged(fn: () => void): () => void {
    return this.d.models.onChange(fn)
  }

  modelsError() {
    return this.d.models.error()
  }

  refreshing(): boolean {
    return this.d.models.refreshing()
  }

  fetchedAt(): number | undefined {
    return this.d.models.fetchedAt()
  }

  /** The key in use changed: the list is for the old key. */
  keyChanged(): void {
    this.d.models.clear()
    if (this.d.hasKey()) void this.d.models.refresh()
  }

  readonly estimate = {
    chat: estimateChat,
    chatBound: boundChat,
    image: estimateImage,
    imageBound: boundImage,
    video: estimateVideo,
    videoBound: boundVideo
  }

  readonly chat = {
    run: (req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> =>
      runChat(this.d.client(), req, ctx),
    noteAfterTools
  }

  readonly image = {
    run: (req: ImageRequest, ctx: ImageContext) => runImages(this.d.client(), req, ctx)
  }

  readonly video = {
    run: (req: VideoRequest, ctx: OpContext) =>
      runVideo(this.d.client(), req, ctx, this.d.videoTiming ?? VIDEO_TIMING)
  }
}
