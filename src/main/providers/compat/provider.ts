// A custom OpenAI-compatible endpoint as a provider (Phase 10a, approved
// 2026-11-30): one per endpoint you add (`custom-…`), with the models you
// chose and the prices you entered. Chat (Chat Completions, streamed) and new
// images (one per send); no video, edits or PDFs. Nothing to resume after a
// restart (an interrupted reply shows Retry), and a Stop keeps its whole hold
// (whether closing the stream stops the charges isn't known).
//
// A removed endpoint stays registered with no key and no models, so old
// records keep its name; its host is already blocked (the allow-list reads
// your endpoints on each request).

import type { ModelInfo } from '@shared/providers/types'
import type { PriceTable } from '@shared/pricing'
import { missingPrices, type Endpoint, type EndpointModel } from '@shared/endpoints'
import { isLoopbackOrigin, type DownloadGrants } from '../../core/net-guard'
import {
  ProviderError,
  type ChatContext,
  type ChatOutcome,
  type ChatRequest,
  type ImageContext,
  type ImageOptions,
  type ImageRequest,
  type Provider,
  type ProviderInfo,
  type RequestSize
} from '../types'
import { runChat } from './chat'
import type { CompatClient } from './client'
import { runImage } from './images'
import { boundChat, endpointPrices, estimateChat, estimateImage, priceHint } from './prices'

export interface CompatDeps {
  /** The endpoint as saved now (it changes as you edit it in Settings). */
  endpoint: () => Endpoint
  client: CompatClient
  /** A key is saved for it. */
  keySaved: () => boolean
  /** It's saved and not removed (checked at the time of each image link download). */
  live: () => boolean
  grants: DownloadGrants
}

/** The model as ModelInfo (what the pickers and the chat service see). */
export function modelInfoOf(e: Endpoint, m: EndpointModel): ModelInfo {
  const thirdParty = {
    vendor: `${e.name} (added by you)`,
    ...(e.termsUrl ? { termsUrl: e.termsUrl } : {})
  }
  const base: ModelInfo = {
    ref: { provider: e.id, model: m.id },
    label: m.label,
    blurb: `Added by you · ${e.name}`,
    known: true,
    thirdParty,
    priceHint: priceHint(m)
  }
  if (m.kind === 'chat')
    return {
      ...base,
      chat: {
        streaming: true,
        maxOutputTokens: m.maxOutput,
        // A price you haven't entered: no tools (each request asks on its own).
        functionTools: m.tools && !missingPrices(m).length,
        imageInput: m.vision,
        pdfInput: false
      }
    }
  return {
    ...base,
    image: {
      generate: true,
      edit: false,
      mask: false,
      maxInputImages: 0,
      maxPartialImages: 0,
      style: 'sync',
      qualities: [],
      sizes: { presets: m.sizes.length ? m.sizes : ['auto'] },
      formats: ['png'],
      backgrounds: ['auto'],
      // One image per send.
      maxCount: 1,
      extras: []
    }
  }
}

export class CompatProvider implements Provider {
  private readonly listeners = new Set<() => void>()

  constructor(private readonly d: CompatDeps) {}

  private get e(): Endpoint {
    return this.d.endpoint()
  }

  get info(): ProviderInfo {
    const e = this.e
    let linkHost: string | undefined
    try {
      linkHost = e.termsUrl ? new URL(e.termsUrl).hostname : undefined
    } catch {
      linkHost = undefined
    }
    return {
      id: e.id,
      label: e.name,
      kind: 'custom',
      hosts: e.removed ? [] : [{ origin: new URL(e.base).origin, source: 'user' }],
      thirdParty: {
        vendor: `${e.name} (added by you)`,
        ...(e.termsUrl ? { termsUrl: e.termsUrl } : {})
      },
      ...(linkHost ? { linkHosts: [linkHost] } : {}),
      stopEndsCharges: false,
      ...(e.removed
        ? { removed: { labels: Object.fromEntries(e.models.map((m) => [m.id, m.label])) } }
        : {})
    }
  }

  /** The endpoint changed (saved in Settings, or removed). */
  changed(): void {
    for (const l of this.listeners) l()
  }

  prices(): PriceTable {
    return endpointPrices(this.e)
  }

  /** A key in use, or none needed (a server on this PC); never once removed. */
  hasKey(): boolean {
    const e = this.e
    return !e.removed && (this.d.keySaved() || isLoopbackOrigin(e.base))
  }

  models(): ModelInfo[] {
    const e = this.e
    return e.removed ? [] : e.models.map((m) => modelInfoOf(e, m))
  }

  /** Its models are the ones you chose: nothing to fetch (Settings reads its list on request). */
  async refreshModels(): Promise<void> {
    this.changed()
  }

  onModelsChanged(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  modelsError(): undefined {
    return undefined
  }

  refreshing(): boolean {
    return false
  }

  fetchedAt(): undefined {
    return undefined
  }

  /** GET {base}/models (free): the ids it lists, for Settings. */
  listRemote(signal?: AbortSignal): Promise<string[]> {
    return this.d.client.listModels(signal)
  }

  private model(id: string, kind: EndpointModel['kind']): EndpointModel {
    const m = this.e.models.find((x) => x.id === id && x.kind === kind)
    if (!m || this.e.removed)
      throw new ProviderError(
        {
          kind: 'not_found',
          title: 'Model not set up',
          message: `${id} isn’t one of ${this.e.name}’s ${kind} models any more (Settings → Providers & accounts → Custom endpoints).`,
          retryable: false
        },
        'no'
      )
    return m
  }

  readonly estimate = {
    chat: (model: string, inputChars: number, imageInputs: number) =>
      estimateChat(
        this.e.id,
        model,
        this.e.models.find((m) => m.id === model)?.maxOutput,
        inputChars,
        imageInputs
      ),
    chatBound: (model: string, input: RequestSize) => boundChat(this.e.id, model, input),
    image: (model: string, options: ImageOptions) => estimateImage(this.e.id, model, options),
    imageBound: (model: string, options: ImageOptions) => estimateImage(this.e.id, model, options)
  }

  readonly chat = {
    run: (req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> => {
      const e = this.e
      return runChat(
        this.d.client,
        {
          provider: e.id,
          model: this.model(req.model, 'chat'),
          streamUsage: e.streamUsage,
          maxTokensField: e.maxTokensField
        },
        req,
        ctx
      )
    }
  }

  readonly image = {
    run: (req: ImageRequest, ctx: ImageContext) => {
      this.model(req.model, 'image')
      return runImage(this.d.client, this.e.id, this.d.grants, req, ctx, this.d.live)
    }
  }
}
