// OpenAI's catalog (GET /v1/models + the capability map) in the app's common
// terms: ModelInfo with ChatCaps / ImageCaps and the extra options the
// composer draws (complexity, moderation, compression, input fidelity).

import type { ChatCaps, ImageCaps, ModelInfo, OptionSpec } from '@shared/providers/types'
import {
  CHAT_FAMILIES,
  DEFAULT_MAX_OUTPUT_TOKENS,
  IMAGE_FAMILIES,
  INPUT_TYPES,
  MARKUP_MAX_PIXELS,
  MAX_INPUT_BYTES,
  maxInputTokens,
  STANDARD_SIZES,
  type ChatCapabilities,
  type ImageCapabilities
} from './capabilities'
import type { ChatModelOption, ImageModelOption, ModelCatalog } from './catalog'
import { newModelEntry, newModelInfo, type NewModel } from '@shared/new-models'
import { OPENAI_ID } from './ids'
import { imageOutputTokens } from './prices'

/** Custom sizes offered as presets on models that take custom sizes. */
export const CUSTOM_PRESETS = ['1536x864', '864x1536', '2048x2048', '2560x1440', '3840x2160']

/** A chat model that may author SVGs (the Images reference names no list). */
export interface SvgAuthor {
  id: string
  label: string
}

function extrasFor(c: ImageCapabilities, authors: SvgAuthor[]): OptionSpec[] {
  const out: OptionSpec[] = []
  if (c.complexity?.length)
    out.push({
      id: 'complexity',
      kind: 'choice',
      label: 'Complexity',
      help: 'How much the model plans the image (it overrides the reasoning effort for the image).',
      choices: c.complexity.map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })),
      default: c.complexity.includes('high') ? 'high' : c.complexity[c.complexity.length - 1],
      // Sent only where the docs confirm the model has it (2.6).
      ...(c.unconfirmed?.includes('complexity')
        ? { unavailable: 'Not confirmed in the docs for this model' }
        : {})
    })
  out.push({
    id: 'moderation',
    kind: 'choice',
    label: 'Moderation',
    help: 'Low filters less strictly (OpenAI’s policies still apply).',
    choices: [
      { value: 'auto', label: 'Auto' },
      { value: 'low', label: 'Low' }
    ],
    default: 'auto'
  })
  out.push({
    id: 'compression',
    kind: 'number',
    label: 'Compression',
    help: 'JPEG and WebP quality (100: least compression).',
    min: 0,
    max: 100,
    step: 5,
    default: 100,
    when: { format: ['jpeg', 'webp'] }
  })
  // Animated GIF (2.6 only): frame_count and frame_duration_ms, sent only with GIF.
  if (c.gifFrames) {
    const { count, durationMs } = c.gifFrames
    out.push({
      id: 'frameCount',
      kind: 'number',
      label: 'Frames',
      help: `How many frames the GIF has (${count.min}–${count.max}). Each frame is likely billed like an image: OpenAI doesn’t publish how frames are counted.`,
      min: count.min,
      max: count.max,
      step: 1,
      default: count.default,
      when: { format: ['gif'] }
    })
    out.push({
      id: 'frameDuration',
      kind: 'number',
      label: 'Frame length (ms)',
      help: `How long each frame shows (${durationMs.min}–${durationMs.max} ms, rounded to ${durationMs.step} ms).`,
      min: durationMs.min,
      max: durationMs.max,
      step: durationMs.step,
      default: durationMs.default,
      when: { format: ['gif'] }
    })
  }
  // SVG output: the model that writes the SVG (svg.model, the Images
  // reference 2026-11-21). Only for accounts with "SVG model selection";
  // otherwise the object is left out (Default). Its tokens are billed at its
  // own rates (svg_usage).
  if (c.formats.includes('svg'))
    out.push({
      id: 'svgModel',
      kind: 'choice',
      label: 'SVG author',
      help: 'The model that writes the SVG from the reference image. Default: OpenAI’s. Another needs “SVG model selection” on your OpenAI account; its tokens are billed at its own rates.',
      choices: [
        { value: 'default', label: 'Default' },
        ...authors.map((a) => ({ value: a.id, label: a.label }))
      ],
      default: 'default',
      when: { format: ['svg'] },
      namesModel: 'chat'
    })
  if (c.inputFidelity?.length)
    out.push({
      id: 'inputFidelity',
      kind: 'choice',
      label: 'Input fidelity',
      help: 'For edits: how closely the input image’s details are kept.',
      // Only sent with an edit (the request has input images).
      choices: c.inputFidelity.map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })),
      default: c.inputFidelity.includes('high') ? 'high' : c.inputFidelity[0]
    })
  return out
}

export function imageCaps(c: ImageCapabilities, authors: SvgAuthor[] = []): ImageCaps {
  return {
    generate: true,
    edit: true,
    mask: c.mask,
    markup: c.markup,
    maxInputImages: c.maxInputImages,
    inputs: {
      types: INPUT_TYPES,
      maxBytes: MAX_INPUT_BYTES,
      ...(c.markup ? { markupMaxPixels: MARKUP_MAX_PIXELS } : {}),
      maskSameFormat: true
    },
    // "GIF output does not support … masks" (the edit reference).
    noMaskFormats: ['gif'],
    maxPartialImages: c.maxPartialImages,
    style: 'sync',
    qualities: c.qualities,
    sizes: {
      presets: ['auto', ...STANDARD_SIZES, ...(c.customSize ? CUSTOM_PRESETS : [])],
      ...(c.customSize ? { custom: c.customSize } : {})
    },
    formats: c.formats,
    backgrounds: c.backgrounds,
    maxCount: c.maxCount,
    noPreviewFormats: ['gif', 'svg'],
    generateOnlyFormats: c.generateOnlyFormats,
    alphaFormats: ['png', 'webp'],
    singleImageFormats: ['svg'],
    previewFormats: c.previewFormats,
    ...(c.unconfirmedFormats?.length ? { unconfirmedFormats: c.unconfirmedFormats } : {}),
    extras: extrasFor(c, authors),
    ...(c.unconfirmed?.length ? { unconfirmed: c.unconfirmed } : {})
  }
}

export function chatCaps(c: ChatCapabilities, toolImageModels: string[]): ChatCaps {
  return {
    streaming: c.streaming !== false,
    maxOutputTokens: c.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    functionTools: true,
    imageInput: true,
    pdfInput: true,
    ...(maxInputTokens(c.family) ? { maxInputTokens: maxInputTokens(c.family) } : {}),
    efforts: {
      values: c.efforts,
      default: c.defaultEffort,
      source: c.effortsSource,
      ...(c.effortsUnconfirmed ? { unconfirmed: true } : {}),
      ...(c.defaultUnconfirmed ? { defaultUnconfirmed: true } : {})
    },
    ...(c.imageTool ? { nativeImageTool: { imageModels: toolImageModels } } : {})
  }
}

function usd(n: number): string {
  return n < 0.01 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`
}

/** "≈ $0.03 / image (medium, 1024²)" from the calculator formula. */
export function imagePriceHint(id: string, outputUsdPerM = 30): string | undefined {
  const t = imageOutputTokens(id, 1024, 1024, 'medium')
  if (t === null) return undefined
  return `≈ ${usd((t * outputUsdPerM) / 1e6)} / image (medium, 1024²)`
}

function imageInfo(o: ImageModelOption, authors: SvgAuthor[] = []): ModelInfo {
  return {
    ref: { provider: OPENAI_ID, model: o.id },
    label: o.label,
    blurb: o.blurb,
    image: imageCaps(o.caps, authors),
    known: o.known,
    ...(o.snapshot ? { snapshot: true } : {}),
    ...(o.shutdownDate ? { shutdownDate: o.shutdownDate } : {}),
    ...(o.recommended ? { recommended: true } : {}),
    ...(imagePriceHint(o.id) ? { priceHint: imagePriceHint(o.id) } : {})
  }
}

function chatInfo(
  o: ChatModelOption,
  toolImageModels: string[],
  hint?: string,
  added?: Record<string, NewModel>
): ModelInfo {
  const ref = { provider: OPENAI_ID, model: o.id }
  // A new chat model (1.9.0): no guessed options, your prices and ticks.
  if (!o.caps) return newModelInfo(ref, newModelEntry(added, ref))
  return {
    ref,
    label: o.label,
    blurb: o.blurb,
    chat: chatCaps(o.caps, toolImageModels),
    known: o.known,
    ...(o.snapshot ? { snapshot: true } : {}),
    ...(o.shutdownDate ? { shutdownDate: o.shutdownDate } : {}),
    ...(o.recommended ? { recommended: true } : {}),
    ...(hint ? { priceHint: hint } : {})
  }
}

/**
 * The catalog as ModelInfo. `chatHint`: the price line for a chat model
 * ("$2 in · $10 out / 1M"). `added`: what you entered for new chat models.
 */
export function catalogInfo(
  cat: ModelCatalog,
  chatHint: (id: string) => string | undefined,
  added?: Record<string, NewModel>
): ModelInfo[] {
  const toolModels = cat.image.filter((m) => m.caps.inTool !== false).map((m) => m.id)
  // SVG authors: mapped chat models only (a new one isn't confirmed for svg.model).
  const authors = cat.chat
    .filter((m) => !m.snapshot && m.known)
    .map((m) => ({ id: m.id, label: m.label }))
  return [
    ...cat.chat.map((m) => chatInfo(m, toolModels, chatHint(m.id), added)),
    ...cat.image.map((m) => imageInfo(m, authors))
  ]
}

/** The known models (no key yet, or offline): the capability map's families. */
export function knownInfo(
  chatHint: (id: string) => string | undefined,
  isGone: (date?: string) => boolean
): ModelInfo[] {
  const images = IMAGE_FAMILIES.filter((f) => !isGone(f.shutdownDate))
  const toolModels = images.filter((f) => f.inTool !== false).map((f) => f.family)
  const authors = CHAT_FAMILIES.filter((f) => !isGone(f.shutdownDate)).map((f) => ({
    id: f.family,
    label: f.label
  }))
  return [
    ...CHAT_FAMILIES.filter((f) => !isGone(f.shutdownDate)).map((f) =>
      chatInfo(
        {
          kind: 'chat',
          id: f.family,
          label: f.label,
          blurb: f.blurb,
          known: true,
          snapshot: false,
          shutdownDate: f.shutdownDate,
          recommended: !!f.recommended,
          caps: f
        },
        toolModels,
        chatHint(f.family)
      )
    ),
    ...images.map((f) =>
      imageInfo(
        {
          kind: 'image',
          id: f.family,
          label: f.label,
          blurb: f.blurb,
          known: true,
          snapshot: false,
          shutdownDate: f.shutdownDate,
          recommended: !!f.recommended,
          caps: f
        },
        authors
      )
    )
  ]
}
