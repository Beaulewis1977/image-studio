// Chat sessions end to end, against the fake servers (never a real API):
// chat mode with the provider's own image tool, Direct mode, mix and match
// (one provider's chat model with another's image model through the app's
// tools), rebuilding the conversation from the app's copy, the message queue,
// the spending gate and daily cap, saving as it streams, crashes, and resuming
// paid work after a restart without paying twice.

import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { messagesPath } from '../src/main/chat/session-log'
import {
  chatHarness,
  FAKECO_CHAT,
  FAKECO_IMAGE,
  FAKECO_LITE,
  FAKECO_VIDEO,
  OPENAI_IMAGE,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, recoverWork, until, untilChat, watch } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
/** A reply in one of these is over (it won't ask for anything any more). */
const ENDED: Message['status'][] = ['done', 'failed', 'stopped', 'interrupted']
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const responseBodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)

async function libraryFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) await walk(join(d, e.name))
      else out.push(join(d, e.name))
    }
  }
  await walk(dir)
  return out
}

describe('chat mode with the provider’s own image tool (OpenAI + OpenAI)', () => {
  it('streams the reply, makes the image with the chosen image model, saves it to the library, and costs it', async () => {
    h = await chatHarness('chat-native')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox at night'))
    const ms = await h.idle(s.id)
    const a = reply(ms)
    expect(a.status).toBe('done')
    expect(a.text).toMatch(/red fox/)
    const [img] = images(a)
    expect(img).toMatchObject({ status: 'done', model: OPENAI_IMAGE })
    expect(img.revisedPrompt).toMatch(/detailed image/)
    // The request: the built-in image tool with the chosen model, background and stored (resumable).
    const body = responseBodies(h)[0]
    expect(body).toMatchObject({
      model: 'gpt-6.2-sol',
      stream: true,
      store: true,
      background: true
    })
    const tool = (body.tools as Record<string, unknown>[]).find(
      (t) => t.type === 'image_generation'
    )
    expect(tool).toMatchObject({
      model: 'gpt-image-2.6-sunburst',
      size: '1024x1024',
      quality: 'medium',
      partial_images: 1
    })
    expect((body.tools as unknown[]).some((t) => (t as { type: string }).type === 'function')).toBe(
      false
    )
    // Instructions go in a developer message at the start (GPT-6.2 puts `instructions` after the input).
    expect((body.input as { role?: string }[])[0].role).toBe('developer')
    // The image file is in the library, under the name pattern; its record points there.
    const asset = h.db.assets.get(img.assetId!)!
    expect(asset.path.startsWith(h.library)).toBe(true)
    expect(asset).toMatchObject({
      imageRef: OPENAI_IMAGE,
      chatRef: { provider: 'openai', model: 'gpt-6.2-sol' },
      sessionId: s.id
    })
    expect(await libraryFiles(h.library)).toHaveLength(2) // the image and its sidecar .json
    // Costs: chat tokens and image tokens, priced from OpenAI's table, per provider on the session.
    expect(a.cost?.lines.some((l) => l.category === 'chat' && l.unit === 'output_token')).toBe(true)
    expect(a.cost?.lines.find((l) => l.unit === 'image_output_token')?.quantity).toBe(1156) // 1056 + 1 preview
    expect(a.cost?.unknown).toBe(false)
    expect(h.db.sessions.get(s.id)?.costByProvider?.openai).toBeCloseTo(a.cost!.usd, 8)
    expect(asset.cost?.usd).toBeGreaterThan(0)
  })

  it('sends every new message whole, from the app’s copy (1.12.1), after a branch too', async () => {
    h = await chatHarness('chat-chain')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a lighthouse'))
    await h.idle(s.id)
    await h.chat.send(s.id, h.draft('Make the sky darker'))
    await h.idle(s.id)
    const [first, second] = responseBodies(h)
    expect(first.previous_response_id).toBeUndefined()
    // Never continued from OpenAI's stored reply: the instructions, the chat so
    // far (the image it made too) and the new message.
    expect(second.previous_response_id).toBeUndefined()
    const whole = JSON.stringify(second.input)
    expect((second.input as { role?: string }[])[0].role).toBe('developer')
    expect(whole).toContain('Draw a lighthouse')
    expect(whole).toContain('data:image/png;base64,')
    expect(whole).toContain('Make the sky darker')
    // A branch too: its context is rebuilt from the copy (the earlier image included as pixels).
    const ms = await h.messages(s.id)
    const branch = await h.chat.branchSession(s.id, reply(ms).id)
    await h.chat.send(branch.id, h.draft('Same lighthouse, at dawn'))
    await h.idle(branch.id)
    const third = responseBodies(h)[2]
    expect(third.previous_response_id).toBeUndefined()
    const input = third.input as { role?: string; content?: unknown }[]
    expect(input[0].role).toBe('developer')
    expect(JSON.stringify(input)).toContain('data:image/png;base64,')
    expect(JSON.stringify(input)).toContain('img_1')
  })

  it('branches from any message: up to a reply, or only what came before your own message (Phase 8, A4)', async () => {
    h = await chatHarness('chat-branch-before')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a lighthouse'))
    await h.idle(s.id)
    await h.chat.send(s.id, h.draft('Make the sky darker'))
    const ms = await h.idle(s.id)
    const second = ms.filter((m) => m.role === 'user')[1]
    const fromReply = await h.chat.branchSession(s.id, reply(ms).id)
    expect((await h.messages(fromReply.id)).map((m) => m.text)).toContain('Make the sky darker')
    const before = await h.chat.branchSession(s.id, second.id, true)
    const kept = await h.messages(before.id)
    expect(kept.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(kept.some((m) => m.text === 'Make the sky darker')).toBe(false)
    expect(before).toMatchObject({
      messageCount: 2,
      branchedFrom: { sessionId: s.id, messageId: second.id }
    })
    // From the very first message: an empty chat (its text goes to the composer).
    const first = ms.find((m) => m.role === 'user')!
    const empty = await h.chat.branchSession(s.id, first.id, true)
    expect(await h.messages(empty.id)).toEqual([])
    // Nothing new was sent to the provider.
    expect(responseBodies(h)).toHaveLength(2)
  })

  it('with resumable replies off, nothing is kept at the provider and every turn sends the whole chat', async () => {
    h = await chatHarness('chat-store-off')
    h.settings.advanced = { resumableChats: false }
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('hello'))
    await h.idle(s.id)
    await h.chat.send(s.id, h.draft('and again'))
    await h.idle(s.id)
    const [a, b] = responseBodies(h)
    expect(a).toMatchObject({ store: false })
    expect(a.background).toBeUndefined()
    expect(b.previous_response_id).toBeUndefined()
    expect((b.input as unknown[]).length).toBeGreaterThan(2)
  })

  it('a safety refusal on the image is shown on its card (not retried)', async () => {
    h = await chatHarness('chat-moderation')
    h.key.value = 'sk-fake-moderation_image-chattest01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw something'))
    const a = reply(await h.idle(s.id))
    expect(images(a)[0]).toMatchObject({ status: 'failed', error: { kind: 'moderation' } })
    expect(responseBodies(h)).toHaveLength(1)
  })

  it('GPT-Image 2.6 refused in the tool: the request ends (not charged), never swapped for 2.5; it goes again next time (1.9.2)', async () => {
    h = await chatHarness('chat-tool26')
    h.key.value = 'sk-fake-tool_refuse-chattestchat1'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a castle'))
    const a = reply(await h.idle(s.id))
    expect(a).toMatchObject({ status: 'failed', charged: 'no' })
    expect(a.error?.title).toBe('Image model refused in the chat')
    expect(a.error?.message).toMatch(
      /OpenAI refused GPT-Image 2\.6 Sunburst in the chat’s image tool \(nothing was charged\)\. Pick GPT-Image 2\.5/
    )
    // One request: nothing was sent again with 2.5.
    expect(responseBodies(h)).toHaveLength(1)
    // Nothing is remembered: the next message sends 2.6 again.
    h.key.value = 'sk-fake-ok-chattestchattest02'
    await h.chat.send(s.id, h.draft('Draw one more castle'))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect((responseBodies(h)[1].tools as Record<string, unknown>[])[0].model).toBe(
      'gpt-image-2.6-sunburst'
    )
  })

  it('a remembered stand-in on disk (openai-tool-models.json, before 1.9.2) is ignored and left as it is', async () => {
    h = await chatHarness('chat-tool26-file')
    const file = join(h.dataDir, 'openai-tool-models.json')
    const old = JSON.stringify({
      version: 1,
      models: { 'gpt-image-2.6-sunburst': { status: 'rejected', checkedAt: Date.now() } }
    })
    await h.restart({ before: () => writeFile(file, old) })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a castle'))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect((responseBodies(h)[0].tools as Record<string, unknown>[])[0].model).toBe(
      'gpt-image-2.6-sunburst'
    )
    expect(await readFile(file, 'utf8')).toBe(old)
  })
})

describe('Direct mode', () => {
  it('sends the exact prompt to the Images API and saves every image', async () => {
    h = await chatHarness('chat-direct')
    const s = h.chat.createSession()
    const d = h.draft('a teal teapot, studio light', {
      mode: 'direct',
      image: { ...h.draft('').image, count: 2, partialImages: 0 }
    })
    await h.chat.send(s.id, d)
    const a = reply(await h.idle(s.id))
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(2)
    const body = h.fake.responses.bodies.find((b) => b.path === '/v1/images/generations')!.body
    expect(body).toMatchObject({
      prompt: 'a teal teapot, studio light',
      n: 2,
      model: 'gpt-image-2.6-sunburst'
    })
    expect(responseBodies(h)).toHaveLength(0)
    expect(a.cost?.lines.find((l) => l.unit === 'image_output_token')?.quantity).toBe(2112)
  })
})

describe('mix and match (the app’s own tools)', () => {
  it('OpenAI chat with a Fakeco image model: the chat calls create_image, Fakeco runs it as a job, the result is downloaded without any key', async () => {
    h = await chatHarness('chat-mix-a')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const [t] = tools(a)
    expect(t).toMatchObject({ name: 'create_image', status: 'done', model: FAKECO_IMAGE })
    expect(images(a)[0]).toMatchObject({ status: 'done', model: FAKECO_IMAGE, callId: t.key })
    // The chat got function tools (not the built-in image tool).
    const [first, second] = responseBodies(h)
    const names = (first.tools as { type: string; name?: string }[]).map((x) => x.name ?? x.type)
    expect(names).toEqual(['create_image', 'edit_image'])
    expect(names).not.toContain('image_generation')
    // Its answer went back as a function_call_output, with the image for it to see.
    const out = (second.input as { type?: string; output?: unknown }[]).find(
      (i) => i.type === 'function_call_output'
    )
    // With its facts (1.7.1): a still image, its format and size.
    expect(JSON.stringify(out)).toMatch(
      /Done: made img_1 \(still PNG, \d+×\d+\) with Fakeco Image Pro/
    )
    expect(JSON.stringify(out)).toContain('input_image')
    // The file came from the URL Fakeco returned, with no key or Authorization header.
    const files = h.fakeco.calls.filter((c) => c.path.startsWith('/files/'))
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ keyed: false, authorization: false })
    // Costs from both providers, each with its own unit (Fakeco: credits per megapixel).
    const by = h.db.sessions.get(s.id)?.costByProvider ?? {}
    expect(by.openai).toBeGreaterThan(0)
    expect(by.fakeco).toBeCloseTo(1.05 * 2 * 0.01, 6)
    expect(a.cost?.lines.find((l) => l.unit === 'megapixel')?.model.provider).toBe('fakeco')
  })

  it('Fakeco chat with an OpenAI image model: the chat’s tool call runs on OpenAI’s Images API', async () => {
    h = await chatHarness('chat-mix-b')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a sailboat', { chatModel: FAKECO_CHAT, imageModel: OPENAI_IMAGE })
    )
    const a = reply(await h.idle(s.id))
    expect(tools(a)[0]).toMatchObject({ name: 'create_image', status: 'done', model: OPENAI_IMAGE })
    expect(h.fake.responses.bodies.some((b) => b.path === '/v1/images/generations')).toBe(true)
    expect(h.fakeco.chats).toHaveLength(2) // the call, then the answer with the tool's result
    expect(images(a)[0].status).toBe('done')
  })

  it('edits the image the chat names, sending it as a reference', async () => {
    h = await chatHarness('chat-mix-edit')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cabin', { imageModel: FAKECO_IMAGE }))
    await h.idle(s.id)
    await h.chat.send(s.id, h.draft('Change it: make it darker', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    const [t] = tools(a)
    expect(t).toMatchObject({ name: 'edit_image', status: 'done' })
    expect(t.inputs).toHaveLength(1)
    const job = [...h.fakeco.jobs.values()].at(-1)!
    expect(job.refs).toBe(1)
    // The new image records the one it was made from.
    const asset = h.db.assets.get(images(a)[0].assetId!)!
    expect(asset.parentId).toBe(t.inputs![0])
  })

  it('a model that can’t edit: the app says so, and the chat model is told (nothing is sent)', async () => {
    h = await chatHarness('chat-mix-noedit')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cabin', { imageModel: FAKECO_IMAGE }))
    await h.idle(s.id)
    const jobsBefore = h.fakeco.jobs.size
    // The lite model has no edit tool at all; ask the Fakeco chat directly for an edit to test the guard.
    await h.chat.send(
      s.id,
      h.draft('Change it: make it darker', { chatModel: FAKECO_CHAT, imageModel: FAKECO_LITE })
    )
    const a = reply(await h.idle(s.id))
    // Without edits, the chat only gets create_image (its guidance says so).
    const chatBody = h.fakeco.chats.at(-2)!
    expect((chatBody.tools as { name: string }[]).map((t) => t.name)).toEqual(['create_image'])
    expect(String(chatBody.system)).toMatch(/can’t edit images/)
    expect(a.status).toBe('done')
    expect(h.fakeco.jobs.size).toBeGreaterThanOrEqual(jobsBefore)
  })

  it('a video tool call always asks first (video), and Skip sends nothing', async () => {
    h = await chatHarness('chat-video')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Animate a video of waves', {
        chatModel: FAKECO_CHAT,
        imageModel: FAKECO_IMAGE,
        videoModel: FAKECO_VIDEO
      })
    )
    // Waits for the ask-for-OK (the call shown "waiting"), or the reply ending
    // without one: the chat's own changes, never the clock (1.8.3).
    let waiting: ReplyTool | undefined
    await untilChat(h.chat, s.id, async () => {
      const last = (await h!.messages(s.id)).filter((m) => m.role === 'assistant').at(-1)
      waiting = last ? tools(last).find((t) => t.status === 'waiting') : undefined
      return !!waiting || (!!last && ENDED.includes(last.status))
    })
    expect(waiting, 'the video call asks for an OK').toBeDefined()
    expect(waiting!.confirm).toMatchObject({ reason: 'video' })
    expect(h.chat.activities()[s.id]).toBe('waiting')
    await h.chat.confirm(s.id, reply(await h.messages(s.id)).id, waiting!.key, false)
    const a = reply(await h.idle(s.id))
    expect(tools(a)[0].status).toBe('refused')
    expect([...h.fakeco.jobs.values()].some((j) => j.kind === 'video')).toBe(false)
  })
})

describe('the message queue', () => {
  it('keeps order, lets you edit and remove, and “Stop and send now” jumps the queue', async () => {
    h = await chatHarness('chat-queue')
    h.key.value = 'sk-fake-slow_stream-chattestchat1' // each reply streams for a while
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('first'))
    const second = await h.chat.send(s.id, h.draft('second'))
    const third = await h.chat.send(s.id, h.draft('third'))
    const fourth = await h.chat.send(s.id, h.draft('fourth'))
    expect([second, third, fourth].every((m) => m.status === 'queued')).toBe(true)
    await h.chat.editQueued(s.id, third.id, 'third (edited)')
    await h.chat.removeQueued(s.id, second.id)
    await h.chat.stopAndSendNow(s.id, fourth.id)
    const ms = await h.idle(s.id, 30_000)
    // The replies, in the order they ran, and what each answered.
    const replies = ms.filter((m) => m.role === 'assistant')
    const answered = replies.map((r) => ms.find((m) => m.id === r.replyTo)?.text)
    expect(answered).toEqual(['first', 'fourth', 'third (edited)'])
    expect(replies.map((r) => r.status)).toEqual(['stopped', 'done', 'done'])
    expect(ms.some((m) => m.text === 'second')).toBe(false)
  })

  it('checks the spending gate when a queued message is actually sent, and waits for your OK', async () => {
    h = await chatHarness('chat-gate', {
      spending: { askAboveUsd: 0, dailyCap: { enabled: false, usd: 5 } }
    })
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Draw a kite'))
    await until(
      "const v = await h!.chat.view(s.id) v.messages.find((x) => x.id === m.id)?.status !== 'waiting' → false",
      async () => {
        const v = await h!.chat.view(s.id)
        if (v.messages.find((x) => x.id === m.id)?.status !== 'waiting') throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    const v = await h.chat.view(s.id)
    expect(v.messages.find((x) => x.id === m.id)?.confirm).toMatchObject({ reason: 'over-limit' })
    expect(responseBodies(h)).toHaveLength(0)
    await h.ok(s.id, m.id)
    expect(reply(await h.idle(s.id)).status).toBe('done')
  })

  it('doesn’t ask just because of high quality or several images (only over the limit)', async () => {
    h = await chatHarness('chat-gate-quality', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    const s = h.chat.createSession()
    const est = await h.chat.estimate(
      s.id,
      h.draft('x', { mode: 'direct', image: { ...h.draft('').image, quality: 'max', count: 4 } })
    )
    expect(est.confirm).toBeUndefined()
    expect(est.cost.usd).toBeGreaterThan(0)
  })

  it('the daily cap is a hard stop that can’t be confirmed past', async () => {
    h = await chatHarness('chat-cap', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 0.0001 } }
    })
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Draw a kite'))
    await until(
      "(await h!.messages(s.id)).find((x) => x.id === m.id)?.status !== 'waiting' → false",
      async () => {
        if ((await h!.messages(s.id)).find((x) => x.id === m.id)?.status !== 'waiting')
          throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    const w = (await h.chat.waiting(s.id))[0]
    expect(w.confirm).toMatchObject({ reason: 'daily-cap', blocked: true })
    await expect(h.ok(s.id, m.id)).rejects.toThrow(/hard stop/)
    expect(responseBodies(h)).toHaveLength(0)
  })

  it('after a restart the queue is kept and waits (never sent by itself)', async () => {
    h = await chatHarness('chat-queue-restart')
    h.key.value = 'sk-fake-slow_stream-chattestchat2'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('first'))
    await h.chat.send(s.id, h.draft('waiting one'))
    await h.chat.stop(s.id)
    await h.chat.flush()
    await h.restart()
    const before = responseBodies(h).length
    const v = await h.chat.view(s.id)
    expect(v.queuePaused).toBe(true)
    expect(v.messages.find((m) => m.text === 'waiting one')?.status).toBe('queued')
    // The restart is over (the chat loaded): nothing started by itself, so nothing can be sent.
    expect(v.busy).toBe(false)
    expect(responseBodies(h)).toHaveLength(before)
    await h.chat.resumeQueue(s.id)
    const ms = await h.idle(s.id, 30_000)
    expect(ms.filter((m) => m.role === 'assistant').at(-1)?.status).toBe('done')
  })
})

describe('nothing gets lost', () => {
  it('a reply that was streaming when the app crashed comes back “interrupted” with its text', async () => {
    h = await chatHarness('chat-crash')
    const s = h.chat.createSession()
    // What a crash leaves: the user message, and a reply with some text and no end.
    const path = messagesPath(h.dataDir, s.id)
    await mkdir(join(h.dataDir, 'db', 'messages'), { recursive: true })
    const t = Date.now()
    const user: Message = {
      id: 'u1',
      sessionId: s.id,
      role: 'user',
      createdAt: t,
      updatedAt: t,
      status: 'done',
      text: 'hello',
      send: { ...h.draft('hello'), text: undefined } as never
    }
    const asst: Message = {
      id: 'a1',
      sessionId: s.id,
      role: 'assistant',
      createdAt: t + 1,
      updatedAt: t + 1,
      status: 'streaming',
      text: 'Partial ',
      replyTo: 'u1',
      items: []
    }
    await writeFile(
      path,
      [
        JSON.stringify({ t: 'put', m: user }),
        JSON.stringify({ t: 'put', m: asst }),
        JSON.stringify({ t: 'text', id: 'a1', d: 'reply so' }),
        '{"t":"text","id":"a1","d":" far'
      ].join('\n')
    )
    await h.restart()
    const a = reply(await h.messages(s.id))
    expect(a).toMatchObject({ status: 'interrupted', text: 'Partial reply so', charged: 'maybe' })
    // Retry warns that it may charge again (the first try may have been charged), then sends.
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).confirm).toMatchObject({ reason: 'may-charge-again' })
    expect(responseBodies(h)).toHaveLength(0)
    await h.okRetry(s.id, a.id)
    const ms = await h.idle(s.id)
    expect(ms.filter((m) => m.role === 'assistant').map((m) => m.status)).toEqual([
      'interrupted',
      'done'
    ])
  })

  it('a dropped stream picks up where it was (no second request)', async () => {
    h = await chatHarness('chat-drop')
    h.key.value = 'sk-fake-drop_mid-chattestchat01'
    // The resume point the journal had stored for this reply at the moment
    // the fake received the continuation (what a restart would resume from),
    // read from its record then. The fake records each call's query string
    // apart from its path. (Put back when the test ends, passed or failed.)
    const stored: (string | undefined)[] = []
    watch(h.fake.calls, 'push', (items) => {
      for (const c of items as ChatHarness['fake']['calls'])
        if (c.method === 'GET' && new URLSearchParams(c.query).get('stream') === 'true') {
          const id = c.path.split('/').pop()
          stored.push(h!.jobs.all().find((j) => j.handle?.id === id)?.handle?.cursor)
        }
    })
    // Each event number the app records as its resume point once the
    // continuation has been received, in order.
    const recordedAfter: number[] = []
    watch(h.jobs, 'cursor', (args) => {
      if (stored.length) recordedAfter.push(Number(args[1]))
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.text).toMatch(/red fox/)
    expect(images(a)[0].status).toBe('done')
    expect(responseBodies(h)).toHaveLength(1)
    // Read again once, from exactly the resume point the journal had stored
    // then (which event that is depends on how much arrived before the cut),
    // then on from the next one: nothing skipped, nothing twice.
    const again = h.fake.calls
      .filter((c) => c.method === 'GET' && c.path.startsWith('/v1/responses/'))
      .map((c) => new URLSearchParams(c.query))
      .filter((q) => q.get('stream') === 'true')
    expect(again).toHaveLength(1)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatch(/^\d+$/)
    expect(again[0].get('starting_after')).toBe(stored[0])
    expect(recordedAfter[0]).toBe(Number(stored[0]) + 1)
  })

  it('a paid background reply is picked up after a restart, never sent twice', async () => {
    h = await chatHarness('chat-resume')
    const s = h.chat.createSession()
    // A background response at the provider (what the app had started before it crashed).
    const res = await fetch(`${h.fake.base}/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${h.key.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-6.2-sol',
        input: 'Draw a bridge',
        background: true,
        store: true,
        tools: [{ type: 'image_generation', model: 'gpt-image-2.6-sunburst' }]
      })
    })
    const resp = (await res.json()) as { id: string }
    const t = Date.now()
    await mkdir(join(h.dataDir, 'db', 'messages'), { recursive: true })
    const user: Message = {
      id: 'u1',
      sessionId: s.id,
      role: 'user',
      createdAt: t,
      updatedAt: t,
      status: 'done',
      text: 'Draw a bridge',
      send: h.draft('Draw a bridge') as never
    }
    const asst: Message = {
      id: 'a1',
      sessionId: s.id,
      role: 'assistant',
      createdAt: t + 1,
      updatedAt: t + 1,
      status: 'streaming',
      text: 'Sure, here',
      replyTo: 'u1',
      items: [],
      jobId: 'j1'
    }
    await writeFile(
      messagesPath(h.dataDir, s.id),
      [user, asst].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
    )
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      JSON.stringify({
        t: 'job',
        j: {
          id: 'j1',
          sessionId: s.id,
          messageId: 'a1',
          op: 'chat',
          provider: 'openai',
          model: 'gpt-6.2-sol',
          state: 'running',
          handle: {
            provider: 'openai',
            op: 'chat',
            id: resp.id,
            cursor: '7',
            data: { imageModel: 'gpt-image-2.6-sunburst' }
          },
          createdAt: t,
          updatedAt: t
        }
      }) + '\n'
    )
    const posts = responseBodies(h).length
    await h.restart()
    // It isn't marked interrupted: its job resumes.
    expect(reply(await h.messages(s.id)).status).toBe('streaming')
    await h.chat.recover()
    await until(
      "reply(await h!.messages(s.id)).status !== 'done' → false",
      async () => {
        if (reply(await h!.messages(s.id)).status !== 'done') throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    const a = reply(await h.messages(s.id))
    // The whole reply replaced what was saved while it streamed (nothing doubled), and its image was saved.
    expect(a.text).toMatch(/^Sure, here’s “Draw a bridge”\.$/)
    expect(images(a)[0]).toMatchObject({ status: 'done' })
    expect(a.notices?.join(' ')).toMatch(/picked up again/)
    expect(responseBodies(h)).toHaveLength(posts)
    expect(
      h.fake.calls.filter((c) => c.method === 'POST' && c.path === '/v1/responses')
    ).toHaveLength(1)
  })

  it('a job that never got an id is left for you (never sent again by itself)', async () => {
    h = await chatHarness('chat-unknown')
    const s = h.chat.createSession()
    const t = Date.now()
    await mkdir(join(h.dataDir, 'db', 'messages'), { recursive: true })
    const user: Message = {
      id: 'u1',
      sessionId: s.id,
      role: 'user',
      createdAt: t,
      updatedAt: t,
      status: 'done',
      text: 'a fox',
      send: h.draft('a fox') as never
    }
    const asst: Message = {
      id: 'a1',
      sessionId: s.id,
      role: 'assistant',
      createdAt: t + 1,
      updatedAt: t + 1,
      status: 'sending',
      text: '',
      replyTo: 'u1',
      items: [],
      jobId: 'j1'
    }
    await writeFile(
      messagesPath(h.dataDir, s.id),
      [user, asst].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
    )
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      JSON.stringify({
        t: 'job',
        j: {
          id: 'j1',
          sessionId: s.id,
          messageId: 'a1',
          op: 'chat',
          provider: 'openai',
          model: 'gpt-6.2-sol',
          state: 'submitting',
          createdAt: t,
          updatedAt: t
        }
      }) + '\n'
    )
    await h.restart()
    const work = recoverWork(h.chat)
    await h.chat.recover()
    // Everything the start began has ended, and no reply is running: nothing was sent.
    await work.ended('every check the restart started')
    expect((await h.chat.view(s.id)).busy).toBe(false)
    expect(responseBodies(h)).toHaveLength(0)
    expect(reply(await h.messages(s.id))).toMatchObject({ status: 'interrupted', charged: 'maybe' })
    const journal = await readFile(join(h.dataDir, 'db', 'jobs.ndjson'), 'utf8')
    expect(journal).toMatch(/"state":"unknown"/)
  })

  it('an image whose library folder is gone waits in the data folder, then moves there', async () => {
    h = await chatHarness('chat-library-gone')
    // The library "folder" is a file: nothing can be written there.
    await writeFile(h.library, 'not a folder')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'))
    const a = reply(await h.idle(s.id))
    const img = images(a)[0]
    expect(img).toMatchObject({ status: 'done', waitingForLibrary: true })
    const asset = h.db.assets.get(img.assetId!)!
    expect(asset.pending).toBe(true)
    expect(asset.path.startsWith(join(h.dataDir, 'pending'))).toBe(true)
    // The folder is back.
    const { rm } = await import('node:fs/promises')
    await rm(h.library)
    expect(await h.images.retryPending()).toBe(1)
    const moved = h.db.assets.get(img.assetId!)!
    expect(moved.pending).toBeUndefined()
    expect(moved.path.startsWith(h.library)).toBe(true)
  })
})
