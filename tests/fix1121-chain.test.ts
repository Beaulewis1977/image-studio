// 1.12.1, item 1: a request that goes on from OpenAI's stored response
// (previous_response_id) is billed for all of it, and that can hold more than
// the app's copy: an earlier step's tool results after a restart, the model's
// reasoning. Its bound (the daily cap's hold) counts what OpenAI reported for
// the response it continues, plus the new items. Fake OpenAI server only ($0).

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { PaidWork } from '../src/main/chat/paid-work'
import { messagesPath } from '../src/main/chat/session-log'
import { buildBody, chainCarried } from '../src/main/providers/openai/responses'
import type { ChatRequest, ContextItem } from '../src/main/providers/types'
import { SkillStore } from '../src/main/skills/store'
import { chatHarness, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'
import { recoverWork } from './until'

type Json = Record<string, unknown>
let h: ChatHarness | undefined
const temps: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
  for (const d of temps.splice(0)) await removeTemp(d)
})

const CAP = { spending: { dailyCap: { enabled: true, usd: 50 } } } as never
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!

/** The input tokens each chat request is bounded at (the cap's hold), and estimated at. */
function claims(): { bound: number; estimate: number }[] {
  const out: { bound: number; estimate: number }[] = []
  const real = PaidWork.prototype.claimChat
  const input = (c: Parameters<typeof real>[1] | null): number =>
    (c?.lines ?? [])
      .filter((l) => l.category === 'chat' && l.unit !== 'output_token')
      .reduce((n, l) => n + l.quantity, 0)
  vi.spyOn(PaidWork.prototype, 'claimChat').mockImplementation(function (this: PaidWork, ...a) {
    out.push({ bound: input(a[2]), estimate: input(a[1]) })
    return real.apply(this, a)
  })
  return out
}

/** The stored response a chained request goes on from: the tokens OpenAI bills again. */
async function heldBy(id: unknown): Promise<number> {
  const res = await fetch(`${h!.fake.base}/responses/${String(id)}`, {
    headers: { Authorization: `Bearer ${h!.key.value}` }
  })
  const u = ((await res.json()) as { usage: { input_tokens: number; output_tokens: number } }).usage
  return u.input_tokens + u.output_tokens
}

/** A tool result the app's copy doesn't have after a restart: 80,000 characters, 20,000 fake tokens. */
const RESULT = 'S'.repeat(80_000)

/**
 * A reply whose second step was under way when the app closed: its first step
 * (load_skill, with RESULT) is only in OpenAI's stored chain. Picked up again.
 */
async function pickedUpAtStep1(name: string, script: string): Promise<string> {
  const dir = await makeTemp(name)
  temps.push(dir)
  const skills = new SkillStore({ dataDir: dir, off: () => [], setOff: () => undefined })
  await skills.load()
  h = await chatHarness(name, CAP, { skills })
  const s = h.chat.createSession()
  const post = async (body: Json): Promise<Json> => {
    const res = await fetch(`${h!.fake.base}/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${h!.key.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-6.2-sol',
        background: true,
        store: true,
        tools: [{ type: 'function', name: 'load_skill', parameters: {} }],
        ...body
      })
    })
    return (await res.json()) as Json
  }
  const first = await post({ input: [{ role: 'user', content: script }] })
  const second = await post({
    previous_response_id: first.id,
    input: [{ type: 'function_call_output', call_id: 'c0', output: RESULT }]
  })
  const t = Date.now()
  const user = {
    id: 'u1',
    sessionId: s.id,
    role: 'user',
    createdAt: t,
    updatedAt: t,
    status: 'done',
    text: script,
    send: h.draft(script, { appImageTools: true } as never)
  }
  const asst = {
    id: 'a1',
    sessionId: s.id,
    role: 'assistant',
    createdAt: t + 1,
    updatedAt: t + 1,
    status: 'streaming',
    text: '',
    replyTo: 'u1',
    items: [],
    jobId: 'j1',
    step: 1
  }
  const job = {
    id: 'j1',
    sessionId: s.id,
    messageId: 'a1',
    op: 'chat',
    provider: 'openai',
    model: 'gpt-6.2-sol',
    chatMode: 'tools',
    step: 1,
    state: 'running',
    handle: { provider: 'openai', op: 'chat', id: second.id, cursor: '0', data: { stored: true } },
    createdAt: t,
    updatedAt: t
  }
  await mkdir(join(h.dataDir, 'db', 'messages'), { recursive: true })
  await writeFile(
    messagesPath(h.dataDir, s.id),
    [user, asst].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
  )
  await writeFile(join(h.dataDir, 'db', 'jobs.ndjson'), JSON.stringify({ t: 'job', j: job }) + '\n')
  await h.restart()
  return s.id
}

/** Picked up, and finished with everything it goes on to do. */
async function recovered(sid: string): Promise<void> {
  const work = recoverWork(h!.chat)
  await h!.chat.recover()
  await work.ended('the reply picked up after the restart', 2)
  expect(reply(await h!.messages(sid)).status).toBe('done')
}

describe('a request that continues a stored response counts all of it', () => {
  it('the step after a later step picked up after a restart', async () => {
    const sid = await pickedUpAtStep1(
      'fix1121-step',
      'go\nfcall@1 load_skill {"name":"precise-edits"}'
    )
    const seen = claims()
    await recovered(sid)
    const next = posts(h!).at(-1)!
    expect(typeof next.previous_response_id).toBe('string')
    const held = await heldBy(next.previous_response_id)
    expect(held).toBeGreaterThan(20_000)
    expect(seen).toHaveLength(1)
    expect(seen[0].bound).toBeGreaterThan(held)
    // Its gate's estimate too.
    expect(seen[0].estimate).toBeGreaterThan(held)
  })

  it('the next message after such a reply: sent whole, from the app’s copy (as after any reply with tools)', async () => {
    const sid = await pickedUpAtStep1('fix1121-next', 'go')
    await recovered(sid)
    await h!.chat.send(sid, h!.draft('And now?'))
    expect(reply(await h!.idle(sid)).status).toBe('done')
    const next = posts(h!).at(-1)!
    expect(next.previous_response_id).toBeUndefined()
    expect(JSON.stringify(next.input)).not.toContain('SSSS')
  })

  it('a new message and a Retry are never chained: what’s gated is all of what’s sent', async () => {
    h = await chatHarness('fix1121-whole', CAP)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hello'))
    await h.idle(s.id)
    // The reply thought a lot: OpenAI's stored copy holds 30,000 tokens more
    // than the app's. A chained message would be billed for them, unseen by
    // its estimate, the ask-above limit and the budgets.
    const stored = [...h.fake.responses.stored.values()].at(-1)!
    ;(stored.final.usage as { output_tokens: number }).output_tokens = 30_000
    const ok = h.key.value
    h.key.value = 'sk-fake-credit-fix1121fix1121'
    await h.chat.send(s.id, h.draft('Go on'))
    const failed = reply(await h.idle(s.id))
    expect(failed.status).toBe('failed')
    h.key.value = ok
    await h.chat.retry(s.id, failed.id)
    if ((await h.messages(s.id)).find((m) => m.id === failed.id)?.confirm)
      await h.okRetry(s.id, failed.id)
    expect(reply(await h.idle(s.id)).status).toBe('done')
    // The first message and the Retry (the refused one isn't recorded by the fake).
    expect(posts(h)).toHaveLength(2)
    for (const p of posts(h)) {
      expect(p.previous_response_id).toBeUndefined()
      expect(JSON.stringify(p.input)).toContain('Hello')
    }
    const last = [...h.fake.responses.stored.values()].at(-1)!
    expect((last.final.usage as { input_tokens: number }).input_tokens).toBeLessThan(5_000)
  })
})

describe('a failed reply (1b)', () => {
  it('a reply that failed after making an image: the next message still shows it to the model', async () => {
    h = await chatHarness('fix1121-failed')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hello'))
    await h.idle(s.id)
    // The reply's second request (after the image was made) fails.
    const ok = h.key.value
    let n = 0
    const real = PaidWork.prototype.claimChat
    vi.spyOn(PaidWork.prototype, 'claimChat').mockImplementation(function (this: PaidWork, ...a) {
      if (++n === 2) h!.key.value = 'sk-fake-fail_stream-fix1121fix1121'
      return real.apply(this, a)
    })
    await h.chat.send(s.id, h.draft('Make a picture of a cat', { appImageTools: true } as never))
    const failed = reply(await h.idle(s.id))
    expect(failed.status).toBe('failed')
    expect((failed.items ?? []).map((i) => `${i.type}:${i.status}`)).toContain('image:done')
    h.key.value = ok
    await h.chat.send(s.id, h.draft('What is in it?'))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    const next = posts(h).at(-1)!
    expect(next.previous_response_id).toBeUndefined()
    expect(JSON.stringify(next.input)).toContain('img_1')
    expect(JSON.stringify(next.input)).toContain('"type":"input_image"')
  })
})

describe('what the note must say', () => {
  const context: ContextItem[] = [
    { key: 'u1', role: 'user', text: 'Hi', images: [] },
    {
      key: 'a1#0',
      role: 'assistant',
      text: '',
      images: [],
      toolCalls: [{ id: 'c1', name: 'load_skill', args: {} }]
    },
    { key: 'c1', role: 'tool', callId: 'c1', name: 'load_skill', output: 'Read.', images: [] }
  ]
  const req = async (
    tokens: number | undefined,
    items: ContextItem[] = context
  ): Promise<ChatRequest> => {
    const { createHash } = await import('node:crypto')
    return {
      model: 'gpt-6-luna',
      instructions: 'Be brief.',
      context: items,
      tools: [],
      resumable: true,
      state: {
        provider: 'openai',
        model: 'gpt-6-luna',
        lastKey: 'u1',
        count: 1,
        at: Date.now(),
        data: {
          responseId: 'resp_1',
          stored: true,
          instructions: createHash('sha256').update('Be brief.').digest('hex').slice(0, 16),
          ...(tokens === undefined ? {} : { tokens })
        }
      }
    }
  }

  it('a reply’s own next step goes on from it; its own item counts as new (a built-in image isn’t in its tokens)', async () => {
    expect(chainCarried(await req(400))).toEqual({ tokens: 400, from: 1 })
  })

  it('anything else is sent whole: a new message, or a note left from before 1.12.1', async () => {
    const said: ContextItem = {
      key: 'a1',
      role: 'assistant',
      text: 'Hello.',
      images: [],
      toolCalls: []
    }
    const next: ContextItem = { key: 'u2', role: 'user', text: 'Go on', images: [] }
    for (const items of [
      [context[0], next],
      [context[0], said, next],
      [...context, said, next]
    ]) {
      const r = await req(400, items)
      expect(chainCarried(r)).toBeUndefined()
      expect((await buildBody(r)).body.previous_response_id).toBeUndefined()
    }
  })

  it('no usage reported, or a note from before 1.12.1: not continued, sent whole', async () => {
    for (const tokens of [undefined, 0]) {
      const r = await req(tokens)
      expect(chainCarried(r)).toBeUndefined()
      const { body, chained } = await buildBody(r)
      expect(chained).toBe(false)
      expect(body.previous_response_id).toBeUndefined()
      expect((body.input as Json[]).map((i) => i.role ?? i.type)).toEqual([
        'developer',
        'user',
        'function_call',
        'function_call_output'
      ])
    }
  })
})
