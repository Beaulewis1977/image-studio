// A very long sample chat for measuring (Phase 8):
// `npm run dev -- --fixtures --fixture-chat-messages=2000` (or
// STUDIO_FIXTURE_CHAT_MESSAGES). Fake data only, in the fixtures folder.
// Replies alternate with your messages; every fifth reply has an image (the
// sample images, reused), and the text is a few Markdown paragraphs.

import type { Message, ReplyImage } from '@shared/chat'
import type { Session } from '@shared/entities'
import type { ModelRef } from '@shared/providers/types'

export const LONG_CHAT_ID = 's-long'

/** How many messages `--fixture-chat-messages=N` asked for (0: none; at most 20,000). */
export function fixtureChatCount(argv: readonly string[], env: NodeJS.ProcessEnv): number {
  const arg = argv.find((a) => a.startsWith('--fixture-chat-messages='))?.split('=')[1]
  const n = Number(arg ?? env.STUDIO_FIXTURE_CHAT_MESSAGES ?? 0)
  return Number.isFinite(n) && n > 0 ? Math.min(20_000, Math.floor(n)) : 0
}

const sol: ModelRef = { provider: 'openai', model: 'gpt-6.2-sol' }
const sunburst: ModelRef = { provider: 'openai', model: 'gpt-image-2.6-sunburst' }
const SUBJECTS = ['a fox barista', 'a misty harbor', 'a paper lantern', 'a ceramic mug', 'a neon street', 'a koi pond']
const PARAGRAPH =
  'I kept the palette warm and the shapes simple, so it reads well at small sizes. The light comes from the upper left, and the background stays quiet so the subject leads the eye.'

/** The chat's record and its messages (oldest first), ending `ago` ms before `now`. */
export function longChat(
  count: number,
  now: number,
  imageIds: readonly string[]
): { session: Session; messages: Message[] } {
  const messages: Message[] = []
  const step = 60_000
  const start = now - count * step
  let replies = 0
  for (let i = 0; i < count; i++) {
    const at = start + i * step
    const subject = SUBJECTS[i % SUBJECTS.length]
    const base = { id: `ml-${i}`, sessionId: LONG_CHAT_ID, createdAt: at, updatedAt: at, status: 'done' as const }
    if (i % 2 === 0) {
      messages.push({ ...base, role: 'user', text: `Message ${i + 1}: try ${subject}, a little brighter this time` })
      continue
    }
    replies++
    const image: ReplyImage | undefined =
      replies % 5 === 0 && imageIds.length
        ? {
            type: 'image',
            key: `ig_l${i}`,
            at: 5_000,
            status: 'done',
            assetId: imageIds[replies % imageIds.length],
            model: sunburst,
            prompt: `Try ${subject}`,
            revisedPrompt: `${subject}, brighter, warm palette, simple shapes`
          }
        : undefined
    messages.push({
      ...base,
      role: 'assistant',
      replyTo: `ml-${i - 1}`,
      text: `**Reply ${replies}:** here is ${subject}.\n\n${PARAGRAPH}\n\n- brighter sky\n- softer shadows\n- the same framing`,
      ...(image ? { items: [image] } : {}),
      cost: {
        lines: [{ category: 'chat', model: sol, unit: 'output_token', quantity: 120, usd: 0.0012 }],
        usd: 0.0012,
        unknown: false
      }
    })
  }
  const usd = Math.round(messages.reduce((t, m) => t + (m.cost?.usd ?? 0), 0) * 10_000) / 10_000
  return {
    session: {
      id: LONG_CHAT_ID,
      title: `Long chat (${count.toLocaleString('en-US')} messages)`,
      projectId: null,
      createdAt: start,
      updatedAt: now,
      messageCount: count,
      costUsd: usd,
      costByProvider: { openai: usd }
    },
    messages
  }
}
