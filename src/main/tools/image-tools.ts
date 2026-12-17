// The app's own image tools for the chat model (CLAUDE.md, Mix and match): when
// the chat model and the image (or video) model aren't the same provider's, or
// the daily cap is on, the chat model gets "create image", "edit image" and
// (when a video model is chosen) "create video". It writes the prompt and picks
// which earlier image to edit; the app runs it with the model YOU chose (the
// chat model can't pick another), with the reference images that model needs.
// The estimate, the spending gate, the daily cap and the journal are the tool
// runner's (src/main/chat/tool-runner.ts), the same for every tool.
//
// The schemas are strict-mode JSON Schema (every property required, no
// extra ones; optional values are nullable), which the Responses API's
// function tools accept (https://developers.openai.com/api/docs/guides/function-calling).
//
// Moved here from chat/tools.ts and ChatService.runTool in Step 0, with the
// same behavior.

import type { Message } from '@shared/chat'
import { refusedFormat } from '@shared/options'
import {
  clipLabel,
  coerceVideoOptions,
  videoInputProblem,
  videoMaxInputs
} from '@shared/video-options'
import { cleanFileName } from '@shared/naming'
import { costOf } from '@shared/pricing'
import { NAME_RULE, READ_FIRST } from '../skills/instructions'
import type { Lineage, MessageAttachment } from '@shared/edits'
import type { Cost, ImageCaps, ModelInfo, ModelRef } from '@shared/providers/types'
import { layered, requestInputs, sendIdIn, withSentHashes } from '../edits/inputs'
import type {
  ContextImage,
  ImageDims,
  ImageOptions,
  ImageOutcome,
  Provider,
  VideoOptions,
  VideoOutcome
} from '../providers/types'
import type { ProviderRegistry } from '../providers/registry'
import { imageUnavailable } from '../providers/context-images'
import type { Database } from '../services/db'
import type { ImageStore } from '../chat/image-store'
import {
  contextImage,
  imageFacts,
  imageHandles,
  resolveImage,
  type ImageLoader
} from '../chat/context'
import type { AnyTool } from './registry'
import type { Rejected, ToolCallCtx, ToolPlugin, TurnInfo } from './types'

export const CREATE_IMAGE = 'create_image'
export const EDIT_IMAGE = 'edit_image'
export const CREATE_VIDEO = 'create_video'

/** What the image tools need from the app (the chat service gives these). */
export interface ImageToolDeps {
  registry: ProviderRegistry
  db: Database
  images: ImageStore
  loader: ImageLoader
  /** The file that really goes for an image (a copy without location, checked again). */
  verifiedSend(a: Pick<MessageAttachment, 'assetId' | 'sendAssetId' | 'changes'>): Promise<string>
  imageOptions(send: TurnInfo['send'], info: ModelInfo | undefined, forEdit?: boolean): ImageOptions
  imageEstimate(
    ref: ModelRef,
    options: ImageOptions,
    promptChars: number,
    inputs: number | ImageDims[]
  ): Cost
  videoEstimate(ref: ModelRef, options: VideoOptions, promptChars: number, inputs: number): Cost
  /** The most a video can cost (held while it's made; the video budget's stop). */
  videoBound(
    ref: ModelRef,
    options: VideoOptions,
    promptBytes: number,
    inputs: number,
    estimate: Cost
  ): Cost
  imageBound(
    ref: ModelRef,
    opts: ImageOptions,
    promptBytes: number,
    inputs: ImageDims[],
    estimate: Cost
  ): Cost
  dims(assetId: string): ImageDims
}

/** A call's arguments, checked (the model's JSON may be anything). */
export function parseArgs(
  name: string,
  args: unknown,
  caps: ImageCaps | undefined
): { prompt: string; count?: number; imageIds: string[]; name?: string } | { error: string } {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : ''
  // Phase 14a: an optional file name, made safe (no folders, no extension, ≤ 60 characters).
  const fileName = name0(a.name)
  if (!prompt) return { error: 'The prompt was empty.' }
  if (prompt.length > 32_000)
    return { error: 'The prompt is too long (32,000 characters at most).' }
  if (name === CREATE_IMAGE) {
    const n = typeof a.count === 'number' && Number.isInteger(a.count) ? a.count : undefined
    return {
      prompt,
      ...(n ? { count: Math.max(1, Math.min(caps?.maxCount ?? 1, n)) } : {}),
      imageIds: [],
      ...(fileName ? { name: fileName } : {})
    }
  }
  if (name === EDIT_IMAGE) {
    const ids = Array.isArray(a.image_ids)
      ? a.image_ids.filter((x): x is string => typeof x === 'string').slice(0, 32)
      : []
    if (!ids.length) return { error: 'No image ids were given (use img_N).' }
    return { prompt, imageIds: ids, ...(fileName ? { name: fileName } : {}) }
  }
  if (name === CREATE_VIDEO) {
    // image_ids (Phase 9b; up to the model's limit) or image_id (one, as before).
    const ids = Array.isArray(a.image_ids)
      ? a.image_ids.filter((x): x is string => typeof x === 'string' && !!x).slice(0, 32)
      : typeof a.image_id === 'string' && a.image_id
        ? [a.image_id]
        : []
    return { prompt, imageIds: ids }
  }
  return { error: `There’s no tool called ${name}.` }
}

/** The model's file name, made safe (absent when there's nothing usable). */
function name0(v: unknown): string | undefined {
  return cleanFileName(v) || undefined
}

/**
 * The app's guidance for the chat model about images (added to the
 * instructions). `skillsListed`: load_skill is offered, so "read a skill
 * first" is added (Phase 14a; not in General mode).
 */
export function toolGuidance(
  mode: 'native' | 'tools' | 'none',
  image: ModelInfo | undefined,
  canEdit: boolean,
  general = false,
  skillsListed = false
): string {
  if (general)
    return 'This is a text chat (General mode): you can’t make images or videos here. If the user asks for one, say briefly that they can switch to Chat mode to make it.'
  if (mode === 'none')
    return 'You can’t make images in this chat (the chosen chat model can’t use the image tools). If the user asks for one, say so briefly.'
  const names =
    'Images in this conversation are named img_1, img_2 … in order; use these names when you refer to one.'
  if (mode === 'native')
    return [
      `${names} Use the image generation tool when the user asks for an image or a change to one.`,
      skillsListed ? READ_FIRST.native : ''
    ]
      .filter(Boolean)
      .join(' ')
  return [
    names,
    `Make images with the ${CREATE_IMAGE} tool${canEdit ? ` and change earlier ones with ${EDIT_IMAGE}` : ''}. They use ${image?.label ?? 'the image model'} (the user’s choice; you can’t pick another).`,
    canEdit
      ? ''
      : `${image?.label ?? 'The selected image model'} can’t edit images: if the user asks for a change to an earlier image, make a new one from a full prompt, and say that a model that can edit would keep more of the original.`,
    NAME_RULE,
    skillsListed ? READ_FIRST.tools : ''
  ]
    .filter(Boolean)
    .join(' ')
}

/** A checked image or video call: everything it sends, resolved once. */
export interface ImageArgs {
  name: string
  video: boolean
  prompt: string
  ref: ModelRef
  info: ModelInfo
  provider: Provider
  inputs: ContextImage[]
  layer?: ContextImage
  layerKind?: 'mask' | 'markup'
  opts?: ImageOptions
  /** A video's options (your choices, fitted to the model; never the chat model's). */
  vopts?: VideoOptions
  inDims: ImageDims[]
  lineage?: Lineage
  /** The file name the chat model gave (made safe; Phase 14a). */
  fileName?: string
}

function reject(
  status: Rejected['status'],
  note: string,
  tell: string,
  card?: Rejected['card']
): Rejected {
  return { ok: false, status, note, tell, ...(card ? { card } : {}) }
}

/** Check a call to one of the image tools (the steps and messages of Phase 2 and 3). */
async function checkImageCall(
  d: ImageToolDeps,
  name: string,
  args: unknown,
  ctx: ToolCallCtx
): Promise<ImageArgs | Rejected> {
  const { turn, user } = ctx
  const video = name === CREATE_VIDEO
  const ref = video ? (turn.send.videoModel ?? undefined) : turn.send.imageModel
  const info = video ? turn.videoInfo : turn.imageInfo
  const provider = ref ? d.registry.get(ref.provider) : undefined
  const parsed = parseArgs(name, args, info?.image)
  if ('error' in parsed) return reject('failed', parsed.error, `Error: ${parsed.error}`)
  const prompt = parsed.prompt
  if (!ref || !provider || (!video && !provider.image) || (video && !provider.video) || !info) {
    const note = video
      ? 'No video model is chosen (or it can’t make videos).'
      : 'The chosen image model isn’t available.'
    return reject('refused', note, `Not done: ${note} Tell the user.`, { prompt })
  }
  // The images to edit or animate, by handle: from this turn and the
  // messages sent before it only (a message queued meanwhile, with another
  // copy of the same photo, never changes what this call sends).
  const messages = ctx.messages
  const turnUser = user?.id ?? messages.find((m) => m.id === ctx.messageId)?.replyTo
  const inputs: ContextImage[] = []
  for (const id of parsed.imageIds) {
    const r = resolveImage(messages, id, turnUser)
    if (!r) {
      const note = `There’s no image called ${id}.`
      return reject('failed', note, `Error: ${note} Use the img_N names.`, { prompt })
    }
    // In the Trash (or gone): said so, free, before anything else (1.7.1; it
    // read as "can't take it (its type)" when the model has type limits).
    const trashed = (): Rejected => {
      const note = imageUnavailable(r.handle).info.message
      return reject('refused', note, `Not done: ${note} Tell the user.`, { prompt })
    }
    if (!d.db.assets.get(r.assetId)) return trashed()
    // An image you attached goes as the file you attached it as (a copy
    // without location…), checked again when it's meant to have none.
    let sendId: string
    try {
      sendId = await d.verifiedSend({
        assetId: r.assetId,
        sendAssetId: sendIdIn(messages, r.assetId, (x) => d.db.assets.get(x))
      })
    } catch (e) {
      const note = (e as Error).message
      return reject('refused', note, `Not done: ${note} Tell the user.`, { prompt })
    }
    if (!d.db.assets.get(sendId)) return trashed()
    inputs.push({
      assetId: r.assetId,
      handle: r.handle,
      sendId,
      mime: d.db.assets.get(sendId)?.mime ?? 'image/png',
      load: async () => {
        const b = await d.loader.bytesOf(sendId)
        if (!b) throw imageUnavailable(r.handle)
        return b.bytes
      }
    })
  }
  // Your mask or markup goes with the image you painted it on, put first.
  const forced = name === EDIT_IMAGE ? layered(user) : undefined
  let layer: ContextImage | undefined
  let layerKind: 'mask' | 'markup' | undefined
  if (forced && info?.image && (forced.maskId ? info.image.mask : info.image.markup)) {
    const at = inputs.findIndex((i) => i.assetId === forced.assetId)
    const target = at >= 0 ? inputs.splice(at, 1)[0] : undefined
    const ri = requestInputs(
      [forced],
      (id) => d.db.assets.get(id),
      d.loader,
      imageHandles(messages)
    )
    inputs.unshift(target ? { ...ri.inputs[0], handle: target.handle } : ri.inputs[0])
    layer = ri.mask ?? ri.markup
    layerKind = ri.mask ? 'mask' : 'markup'
  }
  const card = { prompt, inputs: inputs.map((i) => i.assetId) }
  // What the image model takes as inputs (checked here: Chat mode plans
  // attachments for the chat model, which may take more).
  const limits = video ? info?.video?.inputs : info?.image?.inputs
  if (limits) {
    for (const i of inputs) {
      // The file that goes, as resolved once above (validated, priced and sent the same).
      const a = d.db.assets.get(i.sendId ?? i.assetId)
      const mime = a?.facts?.mime ?? a?.mime ?? ''
      const bytes = a?.facts?.bytes ?? a?.bytes ?? 0
      const why = !limits.types.includes(mime)
        ? `${info!.label} can’t take ${i.handle} as it is (its type)`
        : bytes > limits.maxBytes
          ? `${i.handle} is too large for ${info!.label}`
          : null
      if (why) {
        const note = `${why}. Attach it in Direct mode to send a PNG or smaller copy (you OK it there).`
        return reject('refused', note, `Not done: ${note} Tell the user.`, card)
      }
    }
  }
  if (name === EDIT_IMAGE) {
    const caps = info.image
    if (!caps?.edit || caps.maxInputImages < 1) {
      const note = `${info.label} can’t edit images. Pick an image model that can edit to change an earlier image.`
      return reject(
        'refused',
        note,
        `Not done: ${note} Tell the user; you may offer to make a new image from a full prompt instead.`,
        card
      )
    }
    // More images than the model takes: refused (never cut silently and charged).
    if (inputs.length > caps.maxInputImages) {
      const note = `${info.label} takes at most ${caps.maxInputImages} image${caps.maxInputImages === 1 ? '' : 's'} per edit (${inputs.length} were given). Nothing was sent.`
      return reject(
        'refused',
        note,
        `Not done: ${note} Ask the user which images to keep, then call it again.`,
        card
      )
    }
  }
  // A format the provider refused (e.g. GIF): not done, never a PNG instead.
  const refused = video ? null : refusedFormat(turn.send.image, info.image, info.label)
  if (refused)
    return reject(
      'refused',
      refused,
      `Not done: ${refused} Tell the user; don't try again with another format yourself.`,
      card
    )
  // A video: your length, resolution and aspect ratio, fitted to the model.
  // Too many images, or two over the model's limit for them: refused here,
  // before anything is sent (so it costs nothing).
  let vopts: VideoOptions | undefined
  if (video) {
    const v = coerceVideoOptions(turn.send.video, info.video)
    vopts = { ...v, extras: {} }
    const why = videoInputProblem(info.label, info.video, inputs.length, v.duration)
    if (why)
      return reject(
        'refused',
        `${why} Nothing was sent.`,
        `Not done: ${why} Nothing was sent. Tell the user.`,
        card
      )
  }
  const opts = video ? undefined : d.imageOptions(turn.send, info, name === EDIT_IMAGE)
  if (opts && parsed.count) opts.count = Math.min(parsed.count, info.image?.maxCount ?? 1)
  const inDims = [
    ...inputs.map((i) => d.dims(i.sendId ?? i.assetId)),
    ...(layer ? [d.dims(layer.assetId)] : [])
  ]
  const lineage: Lineage | undefined =
    video && inputs.length
      ? {
          kind: 'video',
          parentId: inputs[0].assetId,
          inputIds: inputs.map((i) => i.assetId),
          sentIds: inputs.map((i) => i.sendId ?? i.assetId)
        }
      : name === EDIT_IMAGE && inputs.length
        ? {
            kind: layerKind ?? 'edit',
            parentId: inputs[0].assetId,
            inputIds: inputs.map((i) => i.assetId),
            // The files that really went, in order (copies without location…).
            sentIds: inputs.map((i) => i.sendId ?? i.assetId),
            ...(layer && layerKind === 'mask' ? { maskId: layer.assetId } : {}),
            ...(layer && layerKind === 'markup' ? { markupId: layer.assetId } : {})
          }
        : undefined
  return {
    name,
    video,
    prompt,
    ref,
    info,
    provider,
    inputs,
    ...(layer ? { layer } : {}),
    ...(layerKind ? { layerKind } : {}),
    ...(opts ? { opts } : {}),
    ...(vopts ? { vopts } : {}),
    inDims,
    ...(lineage ? { lineage } : {}),
    ...(parsed.name && !video ? { fileName: parsed.name } : {})
  }
}

function imagePlugin(
  d: ImageToolDeps,
  spec: Pick<ToolPlugin<ImageArgs>, 'name' | 'parameters' | 'card' | 'description' | 'offered'>
): ToolPlugin<ImageArgs> {
  const video = spec.name === CREATE_VIDEO
  return {
    ...spec,
    source: { kind: 'app' },
    risk: 'paid',
    // The spending gate decides when to ask (over your per-request limit, an
    // unknown price, video), exactly as before the registry.
    approval: 'never',
    imageTool: true,
    // create_video (Phase 9b): offered with the provider's own image tool too,
    // and it returns once the provider has the job (the clip finishes in its card).
    ...(video ? { videoTool: true, detach: true } : {}),
    runsWith: (turn) => (video ? (turn.send.videoModel ?? undefined) : turn.send.imageModel),
    async check(args, ctx) {
      const r = await checkImageCall(d, spec.name, args, ctx)
      if ('ok' in r) return r
      return {
        ok: true,
        args: r,
        card: { prompt: r.prompt, inputs: r.inputs.map((i) => i.assetId) }
      }
    },
    estimate(a) {
      if (a.video) {
        const estimate = d.videoEstimate(a.ref, a.vopts!, a.prompt.length, a.inputs.length)
        return {
          estimate,
          bound: d.videoBound(
            a.ref,
            a.vopts!,
            Buffer.byteLength(a.prompt),
            a.inputs.length,
            estimate
          ),
          video: true,
          clip: clipLabel({
            duration: a.vopts!.duration ?? 0,
            resolution: a.vopts!.resolution ?? ''
          })
        }
      }
      const estimate = d.imageEstimate(a.ref, a.opts!, a.prompt.length, a.inDims)
      return {
        estimate,
        bound: d.imageBound(a.ref, a.opts!, Buffer.byteLength(a.prompt), a.inDims, estimate)
      }
    },
    journal: (a) => ({
      op: a.video ? 'video' : 'image',
      provider: a.provider.info.id,
      model: a.ref.model,
      prompt: a.prompt,
      ...(a.lineage ? { lineage: a.lineage } : {}),
      ...(a.vopts ? { videoOptions: clipOptions(a.vopts) } : {})
    }),
    async run(a, ctx) {
      const outcome: ImageOutcome | VideoOutcome = a.video
        ? await a.provider.video!.run(
            { model: a.ref.model, prompt: a.prompt, options: a.vopts!, inputs: a.inputs },
            ctx
          )
        : await a.provider.image!.run(
            {
              model: a.ref.model,
              prompt: a.prompt,
              options: a.opts!,
              inputs: a.inputs,
              ...(a.layer && a.layerKind === 'mask' ? { mask: a.layer } : {}),
              ...(a.layer && a.layerKind === 'markup' ? { markup: a.layer } : {})
            },
            ctx
          )
      const usageMissing = !a.video && !!(outcome as ImageOutcome).usageMissing
      return {
        usage: outcome.usage,
        ...(usageMissing ? { usageMissing: true } : {}),
        ...(a.video ? { results: outcome.results } : {}),
        // Paid: from here a failure leaves its journal entry open (picked up after a restart).
        finish: async () => {
          const { ids: saved, failed } = await ctx.saveResults(outcome.results, {
            ref: a.ref,
            chatRef: ctx.turn.send.chatModel,
            prompt: a.prompt,
            parentId: a.inputs[0]?.assetId ?? null,
            options: a.opts,
            capTool: ctx.turn.capTool,
            ...(ctx.turn.gifTool ? { gifTool: true } : {}),
            ...(a.lineage
              ? {
                  lineage: withSentHashes(
                    a.lineage,
                    a.inputs[0],
                    a.layerKind === 'mask' ? a.layer : undefined
                  )
                }
              : {}),
            ...(a.fileName ? { name: a.fileName } : {}),
            // "What was sent": this call's estimate, and each image's share of its cost.
            ...(a.video
              ? {}
              : {
                  estimate: d.imageEstimate(a.ref, a.opts!, a.prompt.length, a.inDims),
                  // No usage reported: what was held for the call, split (1.8.3).
                  cost: shareOf(
                    usageMissing && ctx.held
                      ? ctx.held
                      : costOf(outcome.usage, d.registry.prices()),
                    Math.max(1, outcome.results.length)
                  )
                })
          })
          const answer = imageAnswer(d, ctx, ctx.messagesNow(), a, saved)
          // What the provider said (a batch that stopped early, and why): to the model and on the card.
          const notes = (outcome as ImageOutcome).notices ?? []
          return {
            unsaved: failed,
            ...answer,
            ...(notes.length
              ? { output: `${answer.output} ${notes.join(' ')}`, note: notes.join(' ') }
              : {})
          }
        }
      }
    }
  }
}

/** One image's share of a request's cost. */
export function shareOf(cost: Cost, n: number): Cost {
  if (n <= 1) return cost
  return {
    ...cost,
    lines: cost.lines.map((l) => ({
      ...l,
      quantity: l.quantity / n,
      usd: l.usd === null ? null : l.usd / n
    })),
    usd: cost.usd / n
  }
}

/** A clip's length, resolution and aspect ratio, as the gallery keeps them. */
export function clipOptions(o: VideoOptions): {
  duration?: number
  resolution?: string
  aspectRatio?: string
} {
  return {
    ...(o.duration !== undefined ? { duration: o.duration } : {}),
    ...(o.resolution ? { resolution: o.resolution } : {}),
    ...(o.aspectRatio ? { aspectRatio: o.aspectRatio } : {})
  }
}

/** The finished call's answer for the chat model (after its cost is counted). */
export function imageAnswer(
  d: ImageToolDeps,
  ctx: ToolCallCtx,
  messages: Message[],
  a: ImageArgs,
  saved: string[]
): { output: string; images: ContextImage[] } {
  const handles = imageHandles(messages)
  // Each image with its facts (1.7.1): the picture alone can't say it's an
  // animated GIF (with how many frames), so the chat model is told in words.
  const names = saved
    .map((x) => {
      const rec = d.db.assets.get(x)
      return `${handles.get(x) ?? 'img'}${rec ? ` (${imageFacts(rec)})` : ''}`
    })
    .join(', ')
  // Built as every image a chat model can be sent is (contextImage: one over
  // 40 MP goes as its text line; round 1 of the 1.10.0 review).
  const images: ContextImage[] = ctx.turn.chatInfo?.chat?.imageInput
    ? saved.map((id) => contextImage(id, handles.get(id) ?? 'img', d.loader))
    : []
  return { output: `Done: made ${names} with ${a.info.label}.`, images }
}

/** The image tools' optional file name (Phase 14a). */
const NAME_PARAM = {
  type: ['string', 'null'],
  description:
    'A short file name for the image (no folder, no extension), following any naming rule in your instructions; null for the app’s usual naming.'
}

/** The three image tools, in the order they're offered. */
export function imageTools(d: ImageToolDeps): AnyTool[] {
  return [
    imagePlugin(d, {
      name: CREATE_IMAGE,
      card: { label: 'Create image', icon: 'image-plus' },
      offered: (turn) => !!turn.imageInfo?.image?.generate,
      description: (turn) =>
        `Create new images with ${turn.imageInfo!.label} (the image model the user chose). Write a complete, detailed prompt. Returns the new images and their ids (img_N).`,
      parameters: (turn) => ({
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'The full image prompt.' },
          count: {
            type: ['integer', 'null'],
            description: `How many images (1–${turn.imageInfo!.image!.maxCount}); null for the user’s default.`
          },
          name: NAME_PARAM
        },
        required: ['prompt', 'count', 'name'],
        additionalProperties: false
      })
    }),
    imagePlugin(d, {
      name: EDIT_IMAGE,
      card: { label: 'Edit image', icon: 'pencil' },
      offered: (turn) => !!turn.imageInfo?.image?.edit && turn.imageInfo.image.maxInputImages > 0,
      description: (turn) =>
        `Edit earlier images with ${turn.imageInfo!.label}: give the ids of the images to change or use as references (img_N), and a prompt saying what to change. At most ${turn.imageInfo!.image!.maxInputImages} images.`,
      parameters: () => ({
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'What to change, in full.' },
          image_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'The ids of the images to edit or use as references (e.g. ["img_2"]).'
          },
          name: NAME_PARAM
        },
        required: ['prompt', 'image_ids', 'name'],
        additionalProperties: false
      })
    }),
    imagePlugin(d, {
      name: CREATE_VIDEO,
      card: { label: 'Create video', icon: 'clapperboard' },
      offered: (turn) =>
        !!turn.videoInfo?.video &&
        !!turn.send.videoModel &&
        !!d.registry.get(turn.send.videoModel.provider)?.video,
      description: (turn) => {
        const v = coerceVideoOptions(turn.send.video, turn.videoInfo!.video)
        const max = videoMaxInputs(turn.videoInfo!.video)
        return [
          `Create one video with ${turn.videoInfo!.label} (the video model the user chose): ${clipLabel(v)}, ${v.aspectRatio} (the user’s settings; you can’t change them).`,
          turn.videoInfo!.video?.audio
            ? 'It makes sound too: describe the sound, music or dialogue you want (or “no dialogue”).'
            : '',
          'Video is expensive: the user confirms each one.',
          'It’s made in the background: this returns once it has started, and the video appears in its card when it’s done (don’t call it again for the same video).',
          max
            ? `You may give up to ${max} image${max === 1 ? '' : 's'} (img_N) to start from or keep consistent.`
            : ''
        ]
          .filter(Boolean)
          .join(' ')
      },
      parameters: (turn) => ({
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'The full video prompt.' },
          image_ids: {
            type: ['array', 'null'],
            items: { type: 'string' },
            description: `Images to start from or use as references (img_N; at most ${Math.max(1, videoMaxInputs(turn.videoInfo?.video))}), or null for text to video.`
          }
        },
        required: ['prompt', 'image_ids'],
        additionalProperties: false
      })
    })
  ]
}
