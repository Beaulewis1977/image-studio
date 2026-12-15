// The OpenAI provider: the first implementation of the provider interface
// (src/main/providers/types.ts). Everything OpenAI-specific stays in this
// folder; the rest of the app sees only the common types.

import type { ModelInfo } from '@shared/providers/types'
import {
  ProviderError,
  type ChatContext,
  type ChatOutcome,
  type ChatRequest,
  type EndedChat,
  type JobHandle,
  type Provider
} from '../types'
import type { OpenAIClient } from './client'
import { OPENAI_ID } from './ids'
import { runImages } from './images'
import { catalogInfo, knownInfo } from './model-info'
import type { ModelsService } from './models-service'
import {
  boundChat,
  boundImage,
  estimateChat,
  estimateImage,
  newModelPrices,
  openaiPrices,
  PRICES_CHECKED
} from './prices'
import type { NewModel } from '@shared/new-models'
import {
  cancelChat,
  endedChat,
  resumeChat,
  runChat as runStream,
  runChatNoStream
} from './responses'
import { fallbackFor, isToolModelRefusal, type ToolFallback } from './tool-fallback'
import { noteImagesNotSent } from '../context-images'
import { CAPABILITIES_CHECKED, chatCapabilities, imageCapabilities } from './capabilities'
import { newModelEntry, newModelInfo } from '@shared/new-models'
import { gifRefusal, isEffortRefusal, refusedOption, type EffortMemory } from './effort-memory'
import { effortLabel, nearestEffort } from '@shared/options'

export interface OpenAIProviderDeps {
  client: () => OpenAIClient
  models: ModelsService
  fallback: ToolFallback
  /** Reasoning efforts the API refused per model (remembered for a week). */
  efforts: EffortMemory
  /** Image options the API refused per model (remembered for a week). */
  options: EffortMemory
  hasKey: () => boolean
  /** What you entered for new chat models (1.9.0; absent: nothing). */
  added?: () => Record<string, NewModel>
  /** The models you hid (1.9.0; by provider:model): never a stand-in in the image tool. */
  hidden?: () => readonly string[]
  now?: () => Date
  /** How long a resumed reply waits "queued" before its card says so (tests; default 2 min). */
  queuedNoteMs?: number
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

  newModelPrices(model: string, s: NewModel) {
    return newModelPrices(model, s)
  }

  unlisted(model: string): ModelInfo | undefined {
    if (chatCapabilities(model) || imageCapabilities(model)) return undefined
    const ref = { provider: OPENAI_ID, model }
    return newModelInfo(ref, newModelEntry(this.d.added?.(), ref))
  }

  hasKey(): boolean {
    return this.d.hasKey()
  }

  models(): ModelInfo[] {
    const cat = this.d.models.catalog()
    // Not read yet (no key, or offline): the known models, shut-down ones too
    // (with their dates, so a chosen one is flagged; the pickers never offer them).
    const list = cat
      ? catalogInfo(cat, chatHint, this.d.added?.())
      : knownInfo(chatHint, () => false)
    return list.map((m) => this.withRefusals(m))
  }

  /**
   * A model without what the API refused for it lately: a chat model's
   * efforts (the nearest one becomes its default), an image model's options
   * (shown as unavailable, with when they're tried again).
   */
  private withRefusals(m: ModelInfo): ModelInfo {
    if (m.image) {
      const refused = this.d.options.refused(m.ref.model)
      if (!refused.length) return m
      const until = new Map(refused.map((r) => [r.value, r.until]))
      const day = (id: string): string => new Date(until.get(id)!).toISOString().slice(0, 10)
      // GIF output refused (e.g. no preview access): not offered until then.
      const gif = until.has('gif') && m.image.formats.includes('gif')
      return {
        ...m,
        image: {
          ...m.image,
          ...(gif
            ? {
                formats: m.image.formats.filter((f) => f !== 'gif'),
                refusedFormats: {
                  ...m.image.refusedFormats,
                  gif: `OpenAI refused GIF output for this model (it may need preview access); tried again after ${day('gif')}`
                }
              }
            : {}),
          extras: m.image.extras.map((x) =>
            until.has(x.id) && !x.unavailable
              ? {
                  ...x,
                  unavailable: `OpenAI refused it for this model; tried again after ${new Date(until.get(x.id)!).toISOString().slice(0, 10)}`
                }
              : x
          )
        }
      }
    }
    const e = m.chat?.efforts
    if (!e) return m
    const refused = this.d.efforts.refused(m.ref.model)
    if (!refused.length) return m
    const gone = new Set(refused.map((r) => r.value))
    const values = e.values.filter((v) => !gone.has(v))
    if (!values.length) return m
    const def = values.includes(e.default)
      ? e.default
      : (nearestEffort(e.default, values) ?? values[0])
    return {
      ...m,
      chat: {
        ...m.chat!,
        efforts: {
          ...e,
          values,
          default: def,
          ...(def !== e.default ? { defaultUnconfirmed: true } : {}),
          refused
        }
      }
    }
  }

  async refreshModels(): Promise<void> {
    await this.d.models.refresh()
  }

  onModelsChanged(fn: () => void): () => void {
    const a = this.d.models.onChange(fn)
    const b = this.d.efforts.onChange(fn)
    return () => {
      a()
      b()
    }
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
    image: estimateImage,
    chatBound: boundChat,
    imageBound: boundImage
  }

  /**
   * A chat request, with what the API says about its reasoning effort: a
   * refusal (HTTP 400, nothing charged) is remembered for the model and
   * becomes a clear error naming the nearest allowed value. It's never sent
   * again by itself.
   */
  private async withEffort(
    req: ChatRequest,
    run: () => Promise<ChatOutcome>
  ): Promise<ChatOutcome> {
    try {
      const out = await run()
      if (req.reasoningEffort) this.d.efforts.accepted(req.model, req.reasoningEffort)
      return out
    } catch (err) {
      if (
        err instanceof ProviderError &&
        err.charged === 'no' &&
        isEffortRefusal(err.info, req.reasoningEffort)
      ) {
        const effort = req.reasoningEffort!
        this.d.efforts.record(req.model, effort)
        const info = this.models().find((m) => m.ref.model === req.model)
        const next = nearestEffort(effort, info?.chat?.efforts?.values ?? []) ?? 'default'
        throw new ProviderError(
          {
            ...err.info,
            title: 'Reasoning effort not accepted',
            message: `${info?.label ?? req.model} doesn’t accept the reasoning effort “${effortLabel(effort)}” (OpenAI refused it; nothing was charged). The Chat picker now uses “${effortLabel(next)}” for this model, and the app remembers this for a week. Send again to use it.`,
            retryable: false,
            effortRefused: { model: req.model, effort, next }
          },
          'no'
        )
      }
      throw err
    }
  }

  /**
   * The image tool's stand-in for a model (2.6 → 2.5) is never one you hid
   * (1.9.0, round 1 of review, P1 #6): the request ends refused, before
   * anything is sent (not charged).
   */
  private standInAllowed(model: string, use: string): void {
    if (use === model || !(this.d.hidden?.() ?? []).includes(`${OPENAI_ID}:${use}`)) return
    const label = (id: string): string => imageCapabilities(id)?.label ?? id
    throw new ProviderError(
      {
        kind: 'bad_request',
        title: 'The image tool’s stand-in is hidden',
        message: `${label(model)} isn’t available in the chat’s image tool yet, and its stand-in ${label(use)} is hidden in Settings, so nothing was sent. Unhide it, or pick another image model.`,
        retryable: false
      },
      'no'
    )
  }

  /** One chat request, with the image tool's 2.6 → 2.5 fallback. */
  private async runOnce(req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> {
    noteImagesNotSent(req, (e) => ctx.emit(e))
    // A model whose page doesn't list streaming is sent without it (and checked until done).
    const runChat = chatCapabilities(req.model)?.streaming === false ? runChatNoStream : runStream
    if (!req.nativeImage) return runChat(this.d.client(), req, ctx)
    const choice = this.d.fallback.choose(req.nativeImage.model)
    this.standInAllowed(req.nativeImage.model, choice.use)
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
        !isEffortRefusal(err.info, req.reasoningEffort) &&
        !refusedOption(err.info, req.nativeImage.options.extras) &&
        isToolModelRefusal(err.info)
      ) {
        this.d.fallback.record(req.nativeImage.model, 'rejected')
        const next = this.d.fallback.choose(req.nativeImage.model)
        this.standInAllowed(req.nativeImage.model, next.use)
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
  }

  readonly chat = {
    // What the image tool will run with: the remembered stand-in, if any (a
    // read only; probing for 2.6 again happens when it's sent).
    imageToolModel: (model: string): string => this.d.fallback.choose(model).use,
    // Any model the tool may use within the request: the one asked for, and
    // the 2.5 stand-in it switches to when 2.6 is refused (1.9.1: prices).
    imageToolModels: (model: string): string[] => {
      const fb = fallbackFor(model)
      return fb ? [model, fb] : [model]
    },
    run: async (req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> => {
      try {
        return await this.withEffort(req, () => this.runOnce(req, ctx))
      } catch (err) {
        if (!req.nativeImage) throw err
        return this.optionRefusal(err, req.nativeImage.model, req.nativeImage.options.extras)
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
        ctx,
        { queuedNoteMs: this.d.queuedNoteMs }
      )
    },
    cancel: (handle: JobHandle): Promise<void> => cancelChat(this.d.client(), handle),
    ended: (handle: JobHandle, model: string): Promise<EndedChat | null> =>
      endedChat(this.d.client(), handle, model)
  }

  /** Reasoning efforts refused per model (Settings → Providers & accounts). */
  effortStatus() {
    return this.d.efforts.status()
  }

  /**
   * A refusal (HTTP 400, nothing charged) naming one of the image options sent
   * is remembered for that image model for a week (it isn't sent to it again
   * until then, and Settings shows it) and becomes a clear error with Retry.
   */
  private optionRefusal(
    err: unknown,
    model: string,
    extras: Record<string, unknown> | undefined,
    format?: string
  ): never {
    if (err instanceof ProviderError && err.charged === 'no') {
      const gif = gifRefusal(err.info, format)
      if (gif) {
        const name = this.models().find((x) => x.ref.model === model)?.label ?? model
        if (gif === 'gif') this.d.options.record(model, 'gif')
        throw new ProviderError(
          gif === 'gif'
            ? {
                ...err.info,
                title: 'GIF not available',
                message: `OpenAI refused GIF output for ${name} (nothing was charged). Animated GIF is a preview your account may not have yet. The app won’t offer GIF for this model for a week (Settings → Providers & accounts shows it). Pick another format to make a still image.`,
                retryable: false,
                optionRefused: { model, option: 'gif', label: 'GIF output' }
              }
            : {
                ...err.info,
                title: 'Too many pixels for one GIF',
                message: `OpenAI says this GIF doesn’t fit ${name}’s limits (nothing was charged). Use fewer frames, a smaller size or fewer images.`,
                retryable: false
              },
          'no'
        )
      }
      const option = refusedOption(err.info, extras)
      if (option) {
        this.d.options.record(model, option)
        const info = this.models().find((x) => x.ref.model === model)
        const label = info?.image?.extras.find((x) => x.id === option)?.label ?? option
        throw new ProviderError(
          {
            ...err.info,
            title: 'Option not accepted',
            message: `${info?.label ?? model} doesn’t accept ${label} (OpenAI refused the request; nothing was charged). The app won’t send it to this model for a week (Settings → Providers & accounts shows it). Retry to make it without it.`,
            retryable: false,
            optionRefused: { model, option, label }
          },
          'no'
        )
      }
    }
    throw err
  }

  readonly image = {
    run: async (req: Parameters<typeof runImages>[1], ctx: Parameters<typeof runImages>[2]) => {
      try {
        return await runImages(this.d.client(), req, ctx)
      } catch (err) {
        return this.optionRefusal(err, req.model, req.options.extras, req.options.format)
      }
    }
  }

  /** Image options refused per model (Settings → Providers & accounts). */
  optionStatus() {
    return this.d.options.status()
  }

  /** What's remembered about 2.6 in the image tool (Settings → Providers & accounts). */
  toolStatus() {
    return this.d.fallback.status()
  }
}
