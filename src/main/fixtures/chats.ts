// Fixtures mode's sample chats: replies with images and costs, an image
// edited from an earlier one, an interrupted reply (with Retry), and a
// message waiting in the queue (paused, as after a restart). Fake data only.

import type { Message, ReplyImage, SendOptions } from '@shared/chat'
import type { Cost, ModelRef } from '@shared/providers/types'

const HOUR = 3_600_000
const MIN = 60_000
const DAY = 24 * HOUR

const sol: ModelRef = { provider: 'openai', model: 'gpt-6.2-sol' }
const sunburst: ModelRef = { provider: 'openai', model: 'gpt-image-2.6-sunburst' }

const send: SendOptions = {
  mode: 'chat',
  chatModel: sol,
  imageModel: sunburst,
  videoModel: null,
  image: {
    size: '1024x1024',
    quality: 'high',
    count: 1,
    format: 'png',
    background: 'auto',
    partialImages: 2,
    extras: { moderation: 'auto', complexity: 'high', compression: 100 }
  },
  reasoningEffort: 'default',
  stream: true
}

/** Priced like OpenAI's table (GPT-6.2 Sol $2 / $10, image output $30 per 1M tokens). */
function cost(input: number, output: number, image: number): Cost {
  const lines = [
    { category: 'chat' as const, model: sol, unit: 'input_token' as const, quantity: input, usd: (input * 2) / 1e6 },
    { category: 'chat' as const, model: sol, unit: 'output_token' as const, quantity: output, usd: (output * 10) / 1e6 },
    ...(image
      ? [{ category: 'image' as const, model: sunburst, unit: 'image_output_token' as const, quantity: image, usd: (image * 30) / 1e6 }]
      : [])
  ]
  return { lines, usd: lines.reduce((s, l) => s + l.usd, 0), unknown: false }
}

function img(key: string, assetId: string, prompt: string, revisedPrompt: string): ReplyImage {
  return { type: 'image', key, at: 10_000, status: 'done', assetId, model: sunburst, prompt, revisedPrompt }
}

export function sampleChats(now: number): Record<string, Message[]> {
  const msg = (id: string, sessionId: string, ago: number, m: Partial<Message> & Pick<Message, 'role' | 'text'>): Message => ({
    id,
    sessionId,
    createdAt: now - ago,
    updatedAt: now - ago,
    status: 'done',
    ...m
  })
  return {
    's-1': [
      msg('m-1', 's-1', 2 * HOUR + 2 * MIN, { role: 'user', text: 'A friendly fox barista mascot for Fieldstone Coffee, flat vector, warm colors', send }),
      msg('m-2', 's-1', 2 * HOUR + 100_000, {
        role: 'assistant',
        replyTo: 'm-1',
        text: 'Here’s a first take on the mascot: a cheerful fox in an apron, pouring latte art. I kept the palette warm and the shapes simple, so it works small on cups.',
        items: [img('ig_1', 'a-1', 'A friendly fox barista mascot', 'A cheerful red fox barista in a cream apron pouring latte art, flat vector illustration, warm terracotta and cream palette, simple rounded shapes, plain background')],
        cost: cost(1_240, 160, 1_756)
      }),
      msg('m-3', 's-1', 2 * HOUR + MIN, { role: 'user', text: 'Love it. Make the apron green, and give him round glasses', send }),
      msg('m-4', 's-1', 2 * HOUR, {
        role: 'assistant',
        replyTo: 'm-3',
        text: 'Done: a forest-green apron and round glasses. Everything else stays the same.',
        items: [img('ig_2', 'a-4', 'Make the apron green, round glasses', 'The same fox barista mascot, now with a forest-green apron and round tortoiseshell glasses, same pose and palette')],
        cost: cost(2_980, 120, 1_756)
      })
    ],
    's-4': [
      msg('m-5', 's-4', 5 * HOUR + MIN, { role: 'user', text: 'Chapter 1 opener: a small fox carrying a paper lantern through a misty forest, watercolor', send }),
      msg('m-6', 's-4', 5 * HOUR, {
        role: 'assistant',
        replyTo: 'm-5',
        text: 'A quiet opening spread: the lantern gives the only warm light, so it leads the eye.',
        items: [img('ig_3', 'a-2', 'A small fox carrying a paper lantern', 'A small fox carrying a glowing paper lantern along a misty forest path at dusk, loose watercolor, soft edges, warm lantern light against cool blue-green mist')],
        cost: cost(1_100, 140, 1_756)
      }),
      msg('m-7', 's-4', 4 * HOUR, { role: 'user', status: 'queued', queueOrder: 1, text: 'Now the same scene from above, the lantern a tiny dot of light', send })
    ],
    's-6': [
      msg('m-10', 's-6', 3 * DAY - 45 * MIN, {
        role: 'user',
        text: 'Replace the kitchen table with natural linen, soft morning light',
        send: { ...send, mode: 'direct' },
        attachments: [
          { assetId: 'a-u1', role: 'edit', sendAssetId: 'a-u1c', changes: ['no-location'], maskId: 'a-m1' }
        ]
      }),
      msg('m-11', 's-6', 3 * DAY - 40 * MIN, {
        role: 'assistant',
        replyTo: 'm-10',
        text: '',
        items: [{ type: 'image', key: 'direct#0', at: 0, status: 'done', assetId: 'a-5', model: sunburst, prompt: 'Replace the kitchen table with natural linen, soft morning light' }],
        cost: cost(0, 0, 1_756)
      }),
      msg('m-12', 's-6', 3 * DAY - 25 * MIN, {
        role: 'user',
        text: 'Make a variation of this image. Keep its subject, style and composition, and vary the details.',
        send: { ...send, mode: 'direct', image: { ...send.image, count: 2 } },
        attachments: [{ assetId: 'a-5', role: 'edit' }],
        action: { kind: 'variation', sourceId: 'a-5' }
      }),
      msg('m-13', 's-6', 3 * DAY - 20 * MIN, {
        role: 'assistant',
        replyTo: 'm-12',
        text: '',
        items: [
          { type: 'image', key: 'direct#0', at: 0, status: 'done', assetId: 'a-6', model: sunburst },
          { type: 'image', key: 'direct#1', at: 0, status: 'done', assetId: 'a-8', model: sunburst }
        ],
        cost: cost(0, 0, 3_512)
      })
    ],
    's-8': [
      msg('m-8', 's-8', 41 * MIN, { role: 'user', text: 'A cozy reading nook by a rainy window, warm lamp light', send }),
      msg('m-9', 's-8', 40 * MIN, { role: 'assistant', replyTo: 'm-8', status: 'interrupted', charged: 'maybe', text: 'Here’s a warm, quiet nook with a deep armchair, a stack of', items: [] })
    ]
  }
}
