// Duplicating a chat whose Direct video is still being made (round 1 of the
// 1.9.2 review, P2 12): the reply is already done, its clip finishing in a
// card. The copy is never picked up and nothing in it ever finishes, so its
// card isn't left spinning: the copy gets what a restart leaves ("may have
// been charged", nothing under way). Fake Gemini server only: no real API is
// ever called and nothing is charged. Race-free: the clip is held in progress
// at the fake server until the test releases it.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  h?.gemini.releaseVideo()
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const tools = (m: Message | undefined): ReplyTool[] =>
  (m?.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')

describe('Duplicate while a Direct video is being made (1.9.2, round 1 P2 12)', () => {
  it('the copy has nothing under way: its card isn’t running, and it may have been charged', async () => {
    h = await chatHarness('duplicate-video')
    h.gemini.holdVideo()
    const s = h.chat.createSession()
    const user = await h.chat.send(s.id, {
      ...h.draft('a paper boat', {
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
      }),
      mode: 'direct',
      directVideo: true
    })
    // A video asks first, on the PC.
    await until(
      'the video waits for its OK',
      async () => (await h!.messages(s.id)).find((m) => m.id === user.id)?.status === 'waiting',
      harnessChanged(h)
    )
    await h.chat.confirm(s.id, user.id, null, true)
    // Google has it: the reply is done, its clip still being made in its card.
    await until(
      'the clip is being made in its card',
      async () => tools(reply(await h!.messages(s.id)))[0]?.detached === true,
      harnessChanged(h)
    )
    expect(tools(reply(await h.messages(s.id)))[0].status).toBe('running')
    const copy = await h.chat.branchSession(s.id, null)
    const a = reply(await h.messages(copy.id))
    expect(a.charged).toBe('maybe')
    expect(tools(a).map((t) => t.status)).not.toContain('running')
    expect(tools(a).map((t) => t.status)).not.toContain('waiting')
  })
})
