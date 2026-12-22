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
  chainCarried,
  endedChat,
  resumeChat,
  runChat as runStream,
  runChatNoStream
} from './responses'
import { noteImagesNotSent } from '../context-images'
import { CAPABILITIES_CHECKED, chatCapabilities, imageCapabilities } from './capabilities'
import { newModelEntry, newModelInfo } from '@shared/new-models'
import { gifRefusal, isEffortRefusal, refusedOption, type EffortMemory } from './effort-memory'
import { effortLabel, nearestEffort } from '@shared/options'

export interface OpenAIProviderDeps {
  client: () => OpenAIClient
  models: ModelsService
  /** Reasoning efforts the API refused per model (remembered for a week). */
  efforts: EffortMemory
  /** Image options the API refused per model (remembered for a week). */
  options: EffortMemory
  hasKey: () => boolean
  /** What you entered for new chat models (1.9.0; absent: nothing). */
  added?: () => Record<string, NewModel>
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
          // An option that names a model (the SVG author) is never taken off
          // for a remembered refusal (1.9.2): the saved one always goes.
          extras: m.image.extras.map((x) =>
            until.has(x.id) && !x.unavailable && !(x.kind === 'choice' && x.namesModel)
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
            quoted: undefined,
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
   * One chat request. The built-in image tool always gets the image model you
   * picked (1.9.2: no 2.6 → 2.5 stand-in, which had no OK or availability
   * check of its own): when OpenAI refuses it there (HTTP 400, nothing
   * charged), the request ends with that, and nothing is sent with another.
   */
  private async runOnce(req: ChatRequest, ctx: ChatContext): Promise<ChatOutcome> {
    noteImagesNotSent(req, (e) => ctx.emit(e))
    // A model whose page doesn't list streaming is sent without it (and checked until done).
    const runChat = chatCapabilities(req.model)?.streaming === false ? runChatNoStream : runStream
    try {
      return await runChat(this.d.client(), req, ctx)
    } catch (err) {
      const model = req.nativeImage?.model
      if (
        model &&
        err instanceof ProviderError &&
        err.charged === 'no' &&
        toolModelRefused(err.info, model)
      ) {
        const label = (id: string): string => imageCapabilities(id)?.label ?? id
        throw new ProviderError(
          {
            kind: err.info.kind,
            ...(err.info.status !== undefined ? { status: err.info.status } : {}),
            title: 'Image model refused in the chat',
            message: `OpenAI refused ${label(model)} in the chat’s image tool (nothing was charged). Pick GPT-Image 2.5 as the image model, or send it in Direct mode.`,
            retryable: false
          },
          'no'
        )
      }
      throw err
    }
  }

  readonly chat = {
    carried: (req: ChatRequest) => chainCarried(req),
    settlesHeld: true as const,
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
                quoted: undefined,
                title: 'GIF not available',
                message: `OpenAI refused GIF output for ${name} (nothing was charged). Animated GIF is a preview your account may not have yet. The app won’t offer GIF for this model for a week (Settings → Providers & accounts shows it). Pick another format to make a still image.`,
                retryable: false,
                optionRefused: { model, option: 'gif', label: 'GIF output' }
              }
            : {
                ...err.info,
                quoted: undefined,
                title: 'Too many pixels for one GIF',
                message: `OpenAI says this GIF doesn’t fit ${name}’s limits (nothing was charged). Use fewer frames, a smaller size or fewer images.`,
                retryable: false
              },
          'no'
        )
      }
      const option = refusedOption(err.info, extras)
      if (option) {
        const info = this.models().find((x) => x.ref.model === model)
        const spec = info?.image?.extras.find((x) => x.id === option)
        const label = spec?.label ?? option
        // An option that names a model (the SVG author: "SVG model selection"
        // isn't on every account) is never remembered as refused (1.9.2): the
        // author you saved goes every time, priced as itself, and OpenAI
        // refuses it each time (not charged) until you pick Default.
        if (spec?.kind === 'choice' && spec.namesModel)
          throw new ProviderError(
            {
              ...err.info,
              quoted: undefined,
              title: 'Option not accepted',
              message: `OpenAI refused the ${label} you picked for ${info?.label ?? model} (nothing was charged): your account may not have SVG model selection. Pick Default as the ${label} to make it without one.`,
              retryable: false,
              optionRefused: { model, option, label }
            },
            'no'
          )
        this.d.options.record(model, option)
        throw new ProviderError(
          {
            ...err.info,
            quoted: undefined,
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
    // An option that names a model is never remembered (1.9.2): one on disk
    // from before isn't shown (or used).
    const named = new Set(
      this.models().flatMap(
        (m) =>
          m.image?.extras.filter((x) => x.kind === 'choice' && x.namesModel).map((x) => x.id) ?? []
      )
    )
    return this.d.options.status().filter((o) => !named.has(o.effort))
  }
}

/**
 * OpenAI refused the image model it was given in its image tool (HTTP 400 on
 * `tools[N].model`, or naming that model with the tool): not an option it
 * refused, and not another 400.
 */
export function toolModelRefused(
  info: { kind: string; status?: number; param?: string; message?: string },
  model: string
): boolean {
  if (info.kind !== 'bad_request' && info.status !== 400) return false
  if (/^tools\[\d+\]\.model$/.test(info.param ?? '')) return true
  const m = info.message ?? ''
  return m.includes(model) && /image_generation|tool/i.test(m)
}
