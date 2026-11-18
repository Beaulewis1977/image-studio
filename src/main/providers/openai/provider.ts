// The OpenAI provider: the first implementation of the provider interface
// (src/main/providers/types.ts). Everything OpenAI-specific stays in this
// folder; the rest of the app sees only the common types.

import type { ModelInfo } from '@shared/providers/types'
import {
  ProviderError,
  type ChatContext,
  type ChatOutcome,
  type ChatRequest,
  type JobHandle,
  type Provider
} from '../types'
import type { OpenAIClient } from './client'
import { OPENAI_ID } from './ids'
import { runImages } from './images'
import { catalogInfo, knownInfo } from './model-info'
import type { ModelsService } from './models-service'
import { estimateChat, estimateImage, openaiPrices, PRICES_CHECKED } from './prices'
import { cancelChat, resumeChat, runChat } from './responses'
import { isToolModelRefusal, type ToolFallback } from './tool-fallback'
import { CAPABILITIES_CHECKED } from './capabilities'

export interface OpenAIProviderDeps {
  client: () => OpenAIClient
  models: ModelsService
  fallback: ToolFallback
  hasKey: () => boolean
  now?: () => Date
}

function chatHint(id: string): string | undefined {
  const t = openaiPrices()
  const i = t.entries.find((e) => e.model === id && e.unit === 'input_token')
  const o = t.entries.find((e) => e.model === id && e.unit === 'output_token')
  if (!i?.usd || !o?.usd) return undefined
  return `$${i.usd} in · $${o.usd} out / 1M tokens`
}

export class OpenAIProvider implements Provider {
  readonly info = {
    id: OPENAI_ID,
    label: 'OpenAI',
    kind: 'builtin' as const,
    hosts: [{ origin: 'https://api.openai.com', source: 'fixed' as const }],
    linkHosts: ['openai.com']
  }

  constructor(private readonly d: OpenAIProviderDeps) {}

  /** When the capability map and prices were checked (Settings shows it). */
  readonly checked = { capabilities: CAPABILITIES_CHECKED, prices: PRICES_CHECKED }

  prices() {
    return openaiPrices()
  }

  hasKey(): boolean {
    return this.d.hasKey()
  }

  models(): ModelInfo[] {
    const cat = this.d.models.catalog()
    if (cat) return catalogInfo(cat, chatHint)
    // Not read yet (no key, or offline): the known models, shut-down ones too
    // (with their dates, so a chosen one is flagged; the pickers never offer them).
    return knownInfo(chatHint, () => false)
  }

  async refreshModels(): Promise<void> {
    await this.d.models.refresh()
  }

  onModelsChanged(fn: () => void): () => void {
    return this.d.models.onChange(fn)
  }

  modelsError() {
    return this.d.models.state().error
  }

  refreshing(): boolean {
    return this.d.models.state().refreshing
  }

  fetchedAt(): number | undefined {
    return this.d.models.catalog()?.fetchedAt
  }

  readonly estimate = {
    chat: estimateChat,
    image: estimateImage
  }

  readonly chat = {
    run: async (req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> => {
      if (!req.nativeImage) return runChat(this.d.client(), req, ctx)
      const choice = this.d.fallback.choose(req.nativeImage.model)
      const used = { ...req, nativeImage: { ...req.nativeImage, model: choice.use } }
      if (choice.notice) ctx.emit({ type: 'notice', text: choice.notice })
      try {
        const out = await runChat(this.d.client(), used, ctx, { imageModelUsed: choice.use })
        // The request went through with this model in the tool: it's allowed there.
        if (choice.probing) this.d.fallback.record(req.nativeImage.model, 'ok')
        return out
      } catch (err) {
        // A refusal before anything ran (HTTP 400): nothing was charged, so the
        // same turn goes again once with 2.5, and the app remembers it.
        if (
          choice.probing &&
          err instanceof ProviderError &&
          err.charged === 'no' &&
          isToolModelRefusal(err.info)
        ) {
          this.d.fallback.record(req.nativeImage.model, 'rejected')
          const next = this.d.fallback.choose(req.nativeImage.model)
          if (next.use !== req.nativeImage.model) {
            if (next.notice) ctx.emit({ type: 'notice', text: next.notice })
            return runChat(
              this.d.client(),
              { ...req, nativeImage: { ...req.nativeImage, model: next.use } },
              ctx,
              { imageModelUsed: next.use }
            )
          }
        }
        throw err
      }
    },
    resume: (handle: JobHandle, req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> => {
      const imageModel =
        typeof handle.data?.imageModel === 'string' ? handle.data.imageModel : undefined
      return resumeChat(
        this.d.client(),
        handle,
        imageModel && req.nativeImage
          ? { ...req, nativeImage: { ...req.nativeImage, model: imageModel } }
          : req,
        ctx
      )
    },
    cancel: (handle: JobHandle): Promise<void> => cancelChat(this.d.client(), handle)
  }

  readonly image = {
    run: (req: Parameters<typeof runImages>[1], ctx: Parameters<typeof runImages>[2]) =>
      runImages(this.d.client(), req, ctx)
  }

  /** What's remembered about 2.6 in the image tool (Settings → OpenAI account). */
  toolStatus() {
    return this.d.fallback.status()
  }
}
