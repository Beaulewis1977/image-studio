// The app's own tools for the chat model (CLAUDE.md, Mix and match): when the
// chat model and the image (or video) model aren't the same provider's, the
// chat model gets "create image", "edit image" and (when a video model is
// chosen) "create video". It writes the prompt and picks which earlier image
// to edit; the app runs it with the model YOU chose (the chat model can't pick
// another), with the reference images that model needs, after the cost
// estimate and the spending gate.
//
// The schemas are strict-mode JSON Schema (every property required, no
// extra ones; optional values are nullable), which the Responses API's
// function tools accept (https://developers.openai.com/api/docs/guides/function-calling).

import type { ImageCaps, ModelInfo } from '@shared/providers/types'
import type { ToolDef } from '../providers/types'

export const CREATE_IMAGE = 'create_image'
export const EDIT_IMAGE = 'edit_image'
export const CREATE_VIDEO = 'create_video'

export function toolDefs(image: ModelInfo | undefined, video: ModelInfo | undefined): ToolDef[] {
  const out: ToolDef[] = []
  if (image?.image?.generate)
    out.push({
      name: CREATE_IMAGE,
      description: `Create new images with ${image.label} (the image model the user chose). Write a complete, detailed prompt. Returns the new images and their ids (img_N).`,
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'The full image prompt.' },
          count: {
            type: ['integer', 'null'],
            description: `How many images (1–${image.image.maxCount}); null for the user’s default.`
          }
        },
        required: ['prompt', 'count'],
        additionalProperties: false
      }
    })
  if (image?.image?.edit && image.image.maxInputImages > 0)
    out.push({
      name: EDIT_IMAGE,
      description: `Edit earlier images with ${image.label}: give the ids of the images to change or use as references (img_N), and a prompt saying what to change. At most ${image.image.maxInputImages} images.`,
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'What to change, in full.' },
          image_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'The ids of the images to edit or use as references (e.g. ["img_2"]).'
          }
        },
        required: ['prompt', 'image_ids'],
        additionalProperties: false
      }
    })
  if (video?.video)
    out.push({
      name: CREATE_VIDEO,
      description: `Create a video with ${video.label} (the video model the user chose). Video is expensive: the user confirms each one.`,
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'The full video prompt.' },
          image_id: {
            type: ['string', 'null'],
            description: 'An image to animate (img_N), or null for text to video.'
          }
        },
        required: ['prompt', 'image_id'],
        additionalProperties: false
      }
    })
  return out
}

/** The app's guidance for the chat model about images (added to the instructions). */
export function toolGuidance(
  mode: 'native' | 'tools' | 'none',
  image: ModelInfo | undefined,
  canEdit: boolean
): string {
  if (mode === 'none')
    return 'You can’t make images in this chat (the chosen chat model can’t use the image tools). If the user asks for one, say so briefly.'
  const names =
    'Images in this conversation are named img_1, img_2 … in order; use these names when you refer to one.'
  if (mode === 'native')
    return `${names} Use the image generation tool when the user asks for an image or a change to one.`
  return [
    names,
    `Make images with the ${CREATE_IMAGE} tool${canEdit ? ` and change earlier ones with ${EDIT_IMAGE}` : ''}. They use ${image?.label ?? 'the image model'} (the user’s choice; you can’t pick another).`,
    canEdit
      ? ''
      : `${image?.label ?? 'The selected image model'} can’t edit images: if the user asks for a change to an earlier image, make a new one from a full prompt, and say that a model that can edit would keep more of the original.`
  ]
    .filter(Boolean)
    .join(' ')
}

/** A tool call's arguments, checked (the model's JSON may be anything). */
export function parseArgs(
  name: string,
  args: unknown,
  caps: ImageCaps | undefined
): { prompt: string; count?: number; imageIds: string[] } | { error: string } {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : ''
  if (!prompt) return { error: 'The prompt was empty.' }
  if (prompt.length > 32_000)
    return { error: 'The prompt is too long (32,000 characters at most).' }
  if (name === CREATE_IMAGE) {
    const n = typeof a.count === 'number' && Number.isInteger(a.count) ? a.count : undefined
    return {
      prompt,
      ...(n ? { count: Math.max(1, Math.min(caps?.maxCount ?? 1, n)) } : {}),
      imageIds: []
    }
  }
  if (name === EDIT_IMAGE) {
    const ids = Array.isArray(a.image_ids)
      ? a.image_ids.filter((x): x is string => typeof x === 'string').slice(0, 32)
      : []
    if (!ids.length) return { error: 'No image ids were given (use img_N).' }
    return { prompt, imageIds: ids }
  }
  if (name === CREATE_VIDEO)
    return { prompt, imageIds: typeof a.image_id === 'string' && a.image_id ? [a.image_id] : [] }
  return { error: `There’s no tool called ${name}.` }
}
