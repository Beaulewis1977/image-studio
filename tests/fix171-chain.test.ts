// 1.7.1 B1: a step that continues OpenAI's stored response
// (previous_response_id) sends only the tool outputs, never that response's
// own function calls or text again (sent again, the model saw each call twice
// with one result and sometimes made it again: two images for one request).
// Every path, with the fake OpenAI server (no real API, $0): a continued step
// after a function call; load_skill then the image; Retry of an interrupted
// reply; a job picked up after a restart; and the full rebuild, as before,
// when the stored response can't be continued (expired, not stored, another
// model or instructions).

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { messagesPath } from '../src/main/chat/session-log'
import { buildBody } from '../src/main/providers/openai/responses'
import type { ChatRequest, ContextItem } from '../src/main/providers/types'
import { SkillStore } from '../src/main/skills/store'
import { chatHarness, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'

type Json = Record<string, unknown>
let h: ChatHarness | undefined
const temps: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
  for (const d of temps.splice(0)) await removeTemp(d)
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image' && i.status === 'done')
const toolCards = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const types = (body: Json): string[] => (body.input as Json[]).map((i) => String(i.type ?? i.role))

/** A continued step: chained, and its input is only the tool outputs. */
function continuedStep(body: Json): void {
  expect(typeof body.previous_response_id).toBe('string')
  const t = types(body)
  expect(t.length).toBeGreaterThan(0)
  expect(t.every((x) => x === 'function_call_output')).toBe(true)
}

const APP_TOOLS = { appImageTools: true }

// ─── The request itself ──────────────────────────────────────────────────

describe('buildBody: what a continued step sends', () => {
  const context: ContextItem[] = [
    { key: 'u1', role: 'user', text: 'Make a cat', images: [] },
    {
      key: 'a1#0',
      role: 'assistant',
      text: 'On it.',
      images: [],
      toolCalls: [{ id: 'call_1', name: 'create_image', args: { prompt: 'a cat' } }]
    },
    {
      key: 'call_1',
      role: 'tool',
      callId: 'call_1',
      name: 'create_image',
      output: 'Done: made img_1.',
      images: []
    }
  ]
  const req = (state: Partial<NonNullable<ChatRequest['state']>> = {}): ChatRequest => ({
    model: 'gpt-6-luna',
    instructions: 'Be brief.',
    context,
    tools: [],
    resumable: true,
    state: {
      provider: 'openai',
      model: 'gpt-6-luna',
      lastKey: 'u1',
      count: 1,
      at: Date.now(),
      data: { responseId: 'resp_1', stored: true, tokens: 50, instructions: undefined },
      ...state
    }
  })
  /** The instructions' hash as the provider records it (taken from a chained request). */
  const withHash = async (r: ChatRequest): Promise<ChatRequest> => {
    // The hash is private to responses.ts: a state with the wrong one isn't chained,
    // so find it from a request that records it (the outcome's state isn't built here).
    const { createHash } = await import('node:crypto')
    const hash = createHash('sha256').update(r.instructions).digest('hex').slice(0, 16)
    return { ...r, state: { ...r.state!, data: { ...r.state!.data, instructions: hash } } }
  }

  it('continued: only the function_call_output (no function_call, no assistant text)', async () => {
    const { body, chained } = await buildBody(await withHash(req()))
    expect(chained).toBe(true)
    expect(body.previous_response_id).toBe('resp_1')
    expect(types(body)).toEqual(['function_call_output'])
  })

  it('not continued (rebuilt from the app’s copy): the call and its output, in order, as before', async () => {
    const cases: ChatRequest[] = [
      // Expired: older than the 29 days the app trusts.
      await withHash(req({ at: Date.now() - 30 * 86_400_000 })),
      // Not stored at OpenAI (resumable replies were off): it can't be continued.
      await withHash(req({ data: { responseId: 'resp_1', stored: false, tokens: 50 } })),
      // Another model, or other instructions.
      await withHash(req({ model: 'gpt-6.2-sol' })),
      req()
    ]
    for (const r of cases) {
      const { body, chained } = await buildBody(r)
      expect(chained).toBe(false)
      expect(body.previous_response_id).toBeUndefined()
      expect(types(body)).toEqual([
        'developer',
        'user',
        'assistant',
        'function_call',
        'function_call_output'
      ])
    }
  })
})

// ─── Every path, end to end with the fake server ─────────────────────────

describe('a continued step never sends the step’s function calls again', () => {
  it('after a function call: one image, and the next step sends only its output', async () => {
    h = await chatHarness('fix171-chain-call')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat', APP_TOOLS))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(images(a)).toHaveLength(1)
    expect(toolCards(a).filter((t) => t.name === 'create_image')).toHaveLength(1)
    const [first, second] = posts(h)
    expect(posts(h)).toHaveLength(2)
    expect(first.previous_response_id).toBeUndefined()
    continuedStep(second)
  })

  it('a follow-up that edits the image: the new turn is rebuilt whole (a turn with tools starts fresh), its next step continued', async () => {
    h = await chatHarness('fix171-chain-followup')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat', APP_TOOLS))
    const cat = images(reply(await h.idle(s.id)))[0].assetId
    await h.chat.send(s.id, h.draft('Now change it to blue', APP_TOOLS))
    const a = reply(await h.idle(s.id))
    // One call, on the cat.
    const cards = toolCards(a)
    expect(cards.map((t) => `${t.name}:${t.status}`)).toEqual(['edit_image:done'])
    expect(cards[0].inputs).toEqual([cat])
    expect(images(a)).toHaveLength(1)
    const bodies = posts(h)
    expect(bodies).toHaveLength(4)
    // The follow-up's first request is rebuilt from the app's copy (not continued).
    expect(bodies[2].previous_response_id).toBeUndefined()
    continuedStep(bodies[3])
  })

  it('load_skill, then the image in the next step: each continued step sends only its output', async () => {
    const dir = await makeTemp('fix171-skills')
    temps.push(dir)
    const skills = new SkillStore({ dataDir: dir, off: () => [], setOff: () => undefined })
    await skills.load()
    h = await chatHarness('fix171-chain-skill', {}, { skills })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a frog skill:exact-text', APP_TOOLS))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(toolCards(a).map((t) => `${t.name}:${t.status}`)).toEqual([
      'load_skill:done',
      'create_image:done'
    ])
    expect(images(a)).toHaveLength(1)
    const bodies = posts(h)
    expect(bodies).toHaveLength(3)
    continuedStep(bodies[1])
    continuedStep(bodies[2])
  })

  it('Retry of an interrupted reply: one image, its next step continued', async () => {
    h = await chatHarness('fix171-chain-retry')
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
      text: 'Make a picture of a cat',
      send: h.draft('Make a picture of a cat', APP_TOOLS) as never
    }
    const asst: Message = {
      id: 'a1',
      sessionId: s.id,
      role: 'assistant',
      createdAt: t + 1,
      updatedAt: t + 1,
      status: 'interrupted',
      text: 'On it',
      replyTo: 'u1',
      items: []
    }
    await writeFile(
      messagesPath(h.dataDir, s.id),
      [user, asst].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
    )
    await h.restart()
    await h.chat.retry(s.id, 'a1')
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(images(a)).toHaveLength(1)
    const bodies = posts(h)
    expect(bodies).toHaveLength(2)
    continuedStep(bodies[1])
  })

  it('a job picked up after a restart: never sent again, and the step after its call is continued', async () => {
    h = await chatHarness('fix171-chain-resume')
    const s = h.chat.createSession()
    // What the app had started before it closed: a background response that calls create_image.
    const res = await fetch(`${h.fake.base}/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${h.key.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-6.2-sol',
        input: 'Make a picture of a cat',
        background: true,
        store: true,
        tools: [{ type: 'function', name: 'create_image', parameters: {} }]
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
      text: 'Make a picture of a cat',
      send: h.draft('Make a picture of a cat', APP_TOOLS) as never
    }
    const asst: Message = {
      id: 'a1',
      sessionId: s.id,
      role: 'assistant',
      createdAt: t + 1,
      updatedAt: t + 1,
      status: 'streaming',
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
          chatMode: 'tools',
          step: 0,
          state: 'running',
          handle: {
            provider: 'openai',
            op: 'chat',
            id: resp.id,
            cursor: '0',
            data: { stored: true }
          },
          createdAt: t,
          updatedAt: t
        }
      }) + '\n'
    )
    const before = posts(h).length
    await h.restart()
    await h.chat.recover()
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        if (reply(await h!.messages(s.id)).status !== 'done') throw new Error('not yet')
      },
      { timeout: 10_000, interval: 20 }
    )
    const a = reply(await h.messages(s.id))
    expect(images(a)).toHaveLength(1)
    // The picked-up response wasn't sent again; the one request after it is continued.
    const after = posts(h).slice(before)
    expect(after).toHaveLength(1)
    expect(after[0].previous_response_id).toBe(resp.id)
    continuedStep(after[0])
  })

  it('resumable replies off: every step is rebuilt whole, with the call and its output (as before)', async () => {
    h = await chatHarness('fix171-chain-off', { advanced: { resumableChats: false } } as never)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat', APP_TOOLS))
    const a = reply(await h.idle(s.id))
    expect(images(a)).toHaveLength(1)
    const second = posts(h)[1]
    expect(second.previous_response_id).toBeUndefined()
    const t = types(second)
    expect(t.indexOf('function_call_output')).toBe(t.indexOf('function_call') + 1)
    expect(t.at(-1)).toBe('function_call_output')
  })
})
