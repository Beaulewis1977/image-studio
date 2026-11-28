// The Google Gemini provider (Phase 9a): chat and Nano Banana images through
// the Interactions API, with an API key only (never a Google sign-in).
// Everything Gemini-specific stays in this folder; the rest of the app sees
// only the common types.
//
// No resume after a restart for chat and images (approved 2026-11-24): with
// `store: false` Google keeps nothing to pick up, so an interrupted reply
// shows Retry, and a request cut off counts as maybe charged (its hold stays).
//
// Video (Phase 9b, approved 2026-11-28): Gemini Omni clips go with
// `store: true`, so a paid clip is checked again by its id after a restart
// (never sent again), and its interaction is deleted at Google once the clip
// is saved (video.forget). Google can't cancel an Omni clip (no cancel).

import type { ModelInfo } from '@shared/providers/types'
import type { PriceTable } from '@shared/pricing'
import type {
  ChatContext,
  ChatOutcome,
  ChatRequest,
  ImageContext,
  ImageRequest,
  JobHandle,
  OpContext,
  Provider,
  VideoRequest
} from '../types'
import { GEMINI_ID, mappedIds, modelInfo } from './capabilities'
import type { GeminiClient } from './client'
import { runChat, runImages } from './interactions'
import type { GeminiModels } from './models'
import {
  boundChat,
  boundImage,
  boundVideo,
  chatHint,
  estimateChat,
  estimateImage,
  estimateVideo,
  geminiPrices
} from './prices'
import { forgetVideo, resumeVideo, runVideo, VIDEO_TIMING, type VideoTiming } from './video'

export interface GeminiProviderDeps {
  client: () => GeminiClient
  models: GeminiModels
  hasKey: () => boolean
  now?: () => Date
  /** How often a clip is checked by its id (tests make it quick). */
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

  hasKey(): boolean {
    return this.d.hasKey()
  }

  /**
   * The mapped models the key can use (the list read from Google), or all the
   * mapped ones when it hasn't been read yet (so a chosen model still shows
   * with its options; requests say when the key can't use it).
   */
  models(): ModelInfo[] {
    const ids = this.d.models.ids()
    const allowed = ids ? new Set(ids) : null
    const hint = (id: string): string | undefined => chatHint(id, this.now())
    return mappedIds()
      .filter((id) => !allowed || allowed.has(id))
      .map((id) => modelInfo(id, hint))
      .filter((m): m is ModelInfo => !!m)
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
    videoBound: boundVideo,
    fixedInputImageTokens: true
  }

  readonly chat = {
    run: (req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> =>
      runChat(this.d.client(), req, ctx)
  }

  readonly image = {
    run: (req: ImageRequest, ctx: ImageContext) => runImages(this.d.client(), req, ctx)
  }

  readonly video = {
    run: (req: VideoRequest, ctx: OpContext) =>
      runVideo(this.d.client(), req, ctx, this.d.videoTiming ?? VIDEO_TIMING),
    resume: (handle: JobHandle, ctx: OpContext) =>
      resumeVideo(this.d.client(), handle, ctx, undefined, this.d.videoTiming ?? VIDEO_TIMING),
    forget: (handle: JobHandle) => forgetVideo(this.d.client(), handle)
  }
}
