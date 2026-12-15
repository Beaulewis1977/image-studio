// Step 0 (docs/future-addons.md): a tool that isn't an image tool (the test-only
// fake tool) goes through everything the image tools do: the chat's tool loop,
// a card, your approval when its setting says so, the spending gate and the
// daily cap, never running twice after a restart, and working next to OpenAI's
// built-in image tool in the same request. Everything here runs against the
// fake servers: no real API, no cost.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIMITS_CHANGED } from '../src/main/chat/service'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import type { JobRecord } from '../src/main/chat/jobs'
import { messagesPath } from '../src/main/chat/session-log'
import { chatHarness, FAKECO_IMAGE, type ChatHarness, type HarnessExtras } from './chat-harness'
import type { Cost } from '../src/shared/providers/types'
import { gate } from '../src/shared/gate'
import { appError } from '../src/shared/errors'
import { ProviderError } from '../src/main/providers/types'
import type { AppSettings } from '../src/shared/types'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { FAKE_TOOL, fakeTool, type FakeTool, type FakeToolOptions } from './fake-tool'
import { harnessChanged, until, untilJob } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

type Json = Record<string, unknown>
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const toolTypes = (body: Json): string[] =>
  ((body.tools as Json[] | undefined) ?? []).map((t) =>
    t.type === 'function' ? String(t.name) : String(t.type)
  )
/** The output the app sent back for a function call (the next request's last item). */
const toolOutput = (body: Json): string => {
  const input = body.input as Json[]
  const out = input.at(-1) as { type: string; output: { text: string }[] }
  expect(out.type).toBe('function_call_output')
  return out.output.map((p) => p.text).join(' ')
}

async function start(
  name: string,
  o: FakeToolOptions = {},
  patch: Partial<AppSettings> = {},
  extras: HarnessExtras = {}
): Promise<FakeTool> {
  const f = fakeTool(o)
  h = await chatHarness(name, patch, { tools: [f.tool], ...extras })
  return f
}

/** Wait until the reply has a card in this state, and return it. */
async function cardIn(sid: string, status: ReplyTool['status'], name = FAKE_TOOL) {
  let found: { a: Message; t: ReplyTool } | undefined
  // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
  await vi.waitFor(
    async () => {
      const a = reply(await h!.messages(sid))
      const t = a ? tools(a).find((x) => x.name === name && x.status === status) : undefined
      if (!t) throw new Error('not yet')
      found = { a, t }
    },
    { timeout: 10_000, interval: 20 }
  )
  return found!
}

describe('a non-image tool next to the built-in image tool', () => {
  it('one request carries both; the image is made, the tool runs, the reply goes on', async () => {
    const f = await start('tools-both')
    const s = h!.chat.createSession()
    const before = await h!.chat.estimate(s.id, h!.draft('Make a picture of a cat and a note'))
    await h!.chat.send(s.id, h!.draft('Make a picture of a cat and a note'))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('done')
    // The image from the built-in tool, and the tool's card (label from the registry).
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(tools(a)).toEqual([
      expect.objectContaining({
        name: FAKE_TOOL,
        label: 'Fake note',
        status: 'done',
        summary: 'Note: Make a picture of a cat and a note'
      })
    ])
    expect(f.runs).toEqual(['Make a picture of a cat and a note'])
    // Both requests carry the function tool and the built-in image tool, with
    // max_tool_calls 1 (it counts built-in calls only, per response).
    const [first, second] = posts(h!)
    expect(posts(h!)).toHaveLength(2)
    for (const b of [first, second]) {
      expect(toolTypes(b)).toEqual([FAKE_TOOL, 'image_generation'])
      expect(b.max_tool_calls).toBe(1)
    }
    expect(toolOutput(second)).toMatch(/Noted: Make a picture/)
    // Written down before it ran, between the two chat requests.
    const jobs = h!.jobs.forMessage(a.id).sort((x, y) => x.createdAt - y.createdAt)
    expect(jobs.map((j) => j.op)).toEqual(['chat', 'tool', 'chat'])
    expect(jobs.every((j) => j.state === 'done')).toBe(true)
    // Each chat request held an estimate with one image in it (to the cent: the
    // request also carries the tool definition; the second
    // carries more context, so it's at least as large).
    expect(before.includesImage).toBe(true)
    expect(jobs[0].hold).toBeCloseTo(before.cost.usd, 2)
    expect(jobs[2].hold!).toBeGreaterThanOrEqual(jobs[0].hold!)
    // The card is saved: still there after a restart.
    await h!.restart()
    const again = reply(await h!.messages(s.id))
    expect(tools(again)[0]).toMatchObject({ label: 'Fake note', status: 'done' })
  })

  it('with no other tools, the request is the same as before: one request, the image tool only', async () => {
    h = await chatHarness('tools-none')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat and a note'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(tools(a)).toEqual([])
    expect(posts(h)).toHaveLength(1)
    expect(toolTypes(posts(h)[0])).toEqual(['image_generation'])
    expect(posts(h)[0].max_tool_calls).toBe(1)
    expect(posts(h)[0].tool_choice).toBe('auto')
  })

  it('a later step with the image tool goes through the gate: “Next step” waits for Send', async () => {
    const f = await start('tools-next', {}, {
      spending: { ...DEFAULT_SETTINGS.spending, askAboveUsd: 0.01 }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a picture of a fox and a note'))
    // The message itself is over the limit: you OK it first, as before.
    await until(
      '!(await h!.chat.waiting(s.id)).length → false',
      async () => {
        if (!(await h!.chat.waiting(s.id)).length) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    const [msg] = await h!.chat.waiting(s.id)
    await h!.chat.confirm(s.id, msg.id, null, true)
    // The tool ran; the next step (which may make another image) waits.
    const { a, t } = await cardIn(s.id, 'waiting', 'next_step')
    expect(f.runs).toHaveLength(1)
    expect(t).toMatchObject({ label: 'Next step', summary: 'May make another image' })
    expect(t.confirm).toMatchObject({ reason: 'over-limit' })
    expect(t.confirm!.message).toMatch(/may make another image/)
    expect(posts(h!)).toHaveLength(1)
    await h!.chat.confirm(s.id, a.id, t.key, true)
    const done = reply(await h!.idle(s.id))
    expect(done.status).toBe('done')
    expect(tools(done).find((x) => x.name === 'next_step')?.status).toBe('done')
    expect(posts(h!)).toHaveLength(2)
  })

  it('Skip on “Next step”: nothing more is sent, and what the reply made is kept', async () => {
    await start('tools-next-skip', {}, {
      spending: { ...DEFAULT_SETTINGS.spending, askAboveUsd: 0.01 }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a picture of a fox and a note'))
    await until(
      '!(await h!.chat.waiting(s.id)).length → false',
      async () => {
        if (!(await h!.chat.waiting(s.id)).length) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    await h!.chat.confirm(s.id, (await h!.chat.waiting(s.id))[0].id, null, true)
    const { a, t } = await cardIn(s.id, 'waiting', 'next_step')
    await h!.chat.confirm(s.id, a.id, t.key, false)
    const done = reply(await h!.idle(s.id))
    expect(done.status).toBe('done')
    expect(tools(done).find((x) => x.name === 'next_step')).toMatchObject({
      status: 'refused',
      note: expect.stringMatching(/Skip/)
    })
    expect(images(done).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(posts(h!)).toHaveLength(1)
  })
})

describe('approval', () => {
  it('“always”: the card waits for your OK; Allow runs it', async () => {
    const f = await start('tools-allow', { approval: 'always', risk: 'read' })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const { a, t } = await cardIn(s.id, 'waiting')
    expect(t.confirm).toMatchObject({ reason: 'approval' })
    expect(t.confirm!.message).toMatch(/Fake note waits for your OK: Note: Please write a note/)
    expect(f.runs).toHaveLength(0)
    expect(h!.chat.activities()[s.id]).toBe('waiting')
    await h!.chat.confirm(s.id, a.id, t.key, true)
    const done = reply(await h!.idle(s.id))
    expect(tools(done)[0]).toMatchObject({ status: 'done', confirm: undefined })
    expect(f.runs).toHaveLength(1)
  })

  it('Skip: not run, and the chat model is told', async () => {
    const f = await start('tools-skip', { approval: 'always' })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const { a, t } = await cardIn(s.id, 'waiting')
    await h!.chat.confirm(s.id, a.id, t.key, false)
    const done = reply(await h!.idle(s.id))
    expect(tools(done)[0]).toMatchObject({ status: 'refused', note: 'Not run (you chose Skip).' })
    expect(f.runs).toHaveLength(0)
    expect(toolOutput(posts(h!)[1])).toMatch(/didn’t allow this call/)
    expect(h!.jobs.forMessage(done.id).map((j) => j.op)).toEqual(['chat', 'chat'])
  })

  it('Stop while it waits: nothing runs', async () => {
    const f = await start('tools-stop', { approval: 'always' })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    await cardIn(s.id, 'waiting')
    await h!.chat.stop(s.id)
    const done = reply(await h!.idle(s.id))
    expect(done.status).toBe('stopped')
    expect(tools(done)[0].status).toBe('cancelled')
    expect(f.runs).toHaveLength(0)
  })

  it('“ask for changes”: a read tool runs at once, a change tool waits', async () => {
    const reader = await start('tools-changes-read', { approval: 'changes', risk: 'read' })
    let s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    expect(tools(reply(await h!.idle(s.id)))[0].status).toBe('done')
    expect(reader.runs).toHaveLength(1)
    await h!.close()
    const changer = await start('tools-changes-change', { approval: 'changes', risk: 'change' })
    s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    await cardIn(s.id, 'waiting')
    expect(changer.runs).toHaveLength(0)
  })

  it('“never”: no approval asked; an override in code can still ask', async () => {
    const f = await start('tools-never', { approval: 'never', risk: 'send' })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    expect(tools(reply(await h!.idle(s.id)))[0].status).toBe('done')
    expect(f.runs).toHaveLength(1)
    await h!.close()
    await start(
      'tools-override',
      { approval: 'never' },
      {},
      {
        approvals: () => ({ addons: { 'fake-addon': 'always' } })
      }
    )
    const s2 = h!.chat.createSession()
    await h!.chat.send(s2.id, h!.draft('Please write a note about tea'))
    expect((await cardIn(s2.id, 'waiting')).t.confirm?.reason).toBe('approval')
  })
})

describe('the spending gate', () => {
  it('over your per-request limit: a cost card waits for Send, even with “never ask”', async () => {
    const f = await start('tools-gate', { approval: 'never', usd: 0.5 }, {
      spending: { ...DEFAULT_SETTINGS.spending, askAboveUsd: 0.3 }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const { a, t } = await cardIn(s.id, 'waiting')
    expect(t.confirm).toMatchObject({ reason: 'over-limit', estimateUsd: 0.5 })
    expect(f.runs).toHaveLength(0)
    await h!.chat.confirm(s.id, a.id, t.key, true)
    await h!.idle(s.id)
    expect(f.runs).toHaveLength(1)
  })

  it('an unknown price asks first', async () => {
    await start('tools-unknown', { approval: 'never', usd: null })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    expect((await cardIn(s.id, 'waiting')).t.confirm?.reason).toBe('unknown-price')
  })

  it('the daily cap stops it, before any approval is asked', async () => {
    const f = await start('tools-cap', { approval: 'always', usd: 5 }, {
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 1 } }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const done = reply(await h!.idle(s.id))
    expect(tools(done)[0]).toMatchObject({
      status: 'refused',
      confirm: expect.objectContaining({ reason: 'daily-cap', blocked: true })
    })
    expect(f.runs).toHaveLength(0)
    expect(toolOutput(posts(h!)[1])).toMatch(/daily spending cap/)
  })

  it('the daily cap is checked again after your OK (an earlier OK never gets past it)', async () => {
    const f = await start('tools-cap-after', { approval: 'always', usd: 0.4 }, {
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 1 } }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const { a, t } = await cardIn(s.id, 'waiting')
    // Meanwhile, another chat spends most of today's cap.
    h!.spend.reserve('another-chat', 0.9)
    await h!.chat.confirm(s.id, a.id, t.key, true)
    await cardIn(s.id, 'refused')
    h!.spend.release('another-chat')
    await h!.idle(s.id)
    expect(f.runs).toHaveLength(0)
  })
})

describe('never twice', () => {
  it('the app closes while it runs: after a restart it isn’t run again, and the reply is interrupted', async () => {
    const f = await start('tools-crash', { hold: true })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    await f.started
    // Written down (synced) before it ran; it has no provider id to check later.
    const asst = reply(await h!.messages(s.id))
    const tj = h!.jobs.forMessage(asst.id).find((j) => j.op === 'tool')!
    expect(tj).toMatchObject({ state: 'submitting', provider: 'fake-addon', model: FAKE_TOOL })
    // As if the app closed now (the run never finishes).
    await h!.restart()
    await h!.chat.recover()
    await untilJob(h!.jobs, tj.id, (j) => j?.state === 'failed')
    const a = reply(await h!.messages(s.id))
    expect(a.status).toBe('interrupted')
    expect(f.runs).toHaveLength(1)
    // Nothing more was sent after the restart.
    expect(posts(h!)).toHaveLength(1)
  })

  it('a chat request picked up after a restart returns the same call: “already done”, not run again', async () => {
    const f = await start('tools-resume')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const a = reply(await h!.idle(s.id))
    expect(f.runs).toHaveLength(1)
    const jobs = h!.jobs.forMessage(a.id).sort((x, y) => x.createdAt - y.createdAt)
    expect(jobs.map((j) => j.op)).toEqual(['chat', 'tool', 'chat'])
    const [round0, tool] = jobs
    expect(round0.handle).toBeDefined()
    // As if the app closed during the first chat request: it's still open
    // (with its id at OpenAI), the tool call is written down as done, and the
    // reply on disk doesn't know what was counted yet.
    await writeFile(
      join(h!.dataDir, 'db', 'jobs.ndjson'),
      [{ ...round0, state: 'running', settle: undefined } as JobRecord, tool]
        .map((j) => JSON.stringify({ t: 'job', j }))
        .join('\n') + '\n'
    )
    const user = (await h!.messages(s.id)).find((m) => m.id === a.replyTo)!
    const onDisk: Message = {
      ...a,
      status: 'streaming',
      text: '',
      items: [],
      costJobs: undefined,
      cost: undefined
    }
    await h!.chat.flush()
    await h!.restart()
    await writeFile(
      messagesPath(h!.dataDir, s.id),
      [user, onDisk].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
    )
    await h!.restart()
    const sent = posts(h!).length
    await h!.chat.recover()
    await untilJob(h!.jobs, round0.id, (j) => j?.state === 'done')
    const done = reply(await h!.idle(s.id))
    expect(done.status).toBe('done')
    // The call came back with the picked-up request, and wasn't run again.
    expect(f.runs).toHaveLength(1)
    expect(toolOutput(posts(h!).at(-1)!)).toMatch(/Already done earlier in this reply/)
    // Only the next request was sent (the first was read back, not sent again).
    expect(posts(h!).length).toBe(sent + 1)
  })
})

describe('the round limit', () => {
  it('is a setting in code: the reply stops after that many rounds, and says so', async () => {
    const f = await start('tools-rounds', {}, {}, { maxToolRounds: 1 })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const a = reply(await h!.idle(s.id))
    expect(f.runs).toHaveLength(1)
    expect(posts(h!)).toHaveLength(1)
    expect(a.notices).toContain(
      'The chat model kept calling tools, so the app stopped it after 1 round.'
    )
  })
})

describe('review fixes (PR #6)', () => {
  it('the estimate the gate sees when a message is sent counts the other tools’ definitions', async () => {
    h = await chatHarness('tools-est-base')
    const s0 = h.chat.createSession()
    const base = await h.chat.estimate(s0.id, h.draft('Please write a note about tea'))
    await h.close()
    const f = fakeTool()
    h = await chatHarness(
      'tools-est-big',
      {},
      {
        tools: [{ ...f.tool, description: () => 'A very long description. '.repeat(4000) }]
      }
    )
    const s1 = h.chat.createSession()
    const big = await h.chat.estimate(s1.id, h.draft('Please write a note about tea'))
    expect(big.cost.usd).toBeGreaterThan(base.cost.usd)
    const chat = (c: typeof base.cost): number =>
      c.lines.filter((l) => l.category === 'chat').reduce((t, l) => t + (l.quantity ?? 0), 0)
    // About 100,000 more characters of tool definitions: thousands more tokens.
    expect(chat(big.cost) - chat(base.cost)).toBeGreaterThan(20_000)
  })

  it('a later step without the built-in image tool is gated too (a large tool result)', async () => {
    const f = await start('tools-next-noimage', { output: 'A long tool result. '.repeat(25_000) }, {
      spending: {
        ...DEFAULT_SETTINGS.spending,
        askAboveUsd: 0.01,
        dailyCap: { enabled: false, usd: 5 }
      }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    // Fakeco's image model: the app's image tools, no built-in image tool.
    await h!.chat.send(
      s.id,
      h!.draft('Please write a note about tea', {
        imageModel: { provider: 'fakeco', model: 'fakeco-image-pro' }
      })
    )
    await until(
      '!(await h!.chat.waiting(s.id)).length → false',
      async () => {
        if (!(await h!.chat.waiting(s.id)).length) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    await h!.chat.confirm(s.id, (await h!.chat.waiting(s.id))[0].id, null, true)
    const { a, t } = await cardIn(s.id, 'waiting', 'next_step')
    expect(f.runs).toHaveLength(1)
    expect(posts(h!)[0].tools).toBeDefined()
    expect(toolTypes(posts(h!)[0])).not.toContain('image_generation')
    expect(t).toMatchObject({ summary: 'The chat model wants to go on' })
    expect(t.confirm).toMatchObject({ reason: 'over-limit' })
    expect(t.confirm!.message).not.toMatch(/another image/)
    expect(posts(h!)).toHaveLength(1)
    await h!.chat.confirm(s.id, a.id, t.key, true)
    expect(reply(await h!.idle(s.id)).status).toBe('done')
    expect(posts(h!)).toHaveLength(2)
  })

  it('resumable chats off: the next step’s request shows the model the image it just made, before its tool calls', async () => {
    await start('tools-rebuilt', {}, {
      advanced: { resumableChats: false }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a picture of a cat and a note'))
    const a = reply(await h!.idle(s.id))
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    const second = posts(h!)[1]
    expect(second.previous_response_id).toBeUndefined()
    const input = second.input as Json[]
    const call = input.findIndex((i) => i.type === 'function_call')
    const output = input.findIndex((i) => i.type === 'function_call_output')
    const shown = input.findIndex(
      (i) => i.role === 'user' && JSON.stringify(i.content).includes('that you made')
    )
    // Before the step's function call, which stays right before its output
    // (the request still ends with the tool result), with the image's pixels.
    expect(shown).toBeGreaterThanOrEqual(0)
    expect(call).toBeGreaterThan(shown)
    expect(output).toBe(call + 1)
    expect(output).toBe(input.length - 1)
    expect(JSON.stringify(input[shown])).toMatch(/input_image/)
  })

  it('resumable chats on (chained): OpenAI has the image already, so it isn’t sent again', async () => {
    await start('tools-chained')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a picture of a cat and a note'))
    await h!.idle(s.id)
    const second = posts(h!)[1]
    expect(second.previous_response_id).toBeDefined()
    expect(JSON.stringify(second.input)).not.toMatch(/that you made/)
  })

  it('a call to a tool this request didn’t offer is refused and never run (an image tool next to the built-in one)', async () => {
    await start('tools-not-offered')
    const run = h!.openai.chat!.run.bind(h!.openai.chat!)
    vi.spyOn(h!.openai.chat!, 'run')
      .mockImplementationOnce(async (req) => {
        // The request offered fake_note (and the built-in image tool), not create_image.
        expect(req.tools.map((t) => t.name)).toEqual([FAKE_TOOL])
        return {
          status: 'completed',
          toolCalls: [
            { id: 'call-x', name: 'create_image', args: { prompt: 'a cat', count: null } }
          ],
          usage: []
        }
      })
      .mockImplementation(run)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a picture of a cat'))
    const a = reply(await h!.idle(s.id))
    expect(tools(a)[0]).toMatchObject({
      name: 'create_image',
      status: 'failed',
      note: 'There’s no tool called create_image.'
    })
    expect(h!.jobs.forMessage(a.id).map((j) => j.op)).toEqual(['chat', 'chat'])
    expect(h!.fake.responses.bodies.some((b) => b.path.startsWith('/v1/images'))).toBe(false)
  })
})

describe('review fixes, round 2 (PR #6)', () => {
  /** Make a message's and its steps' estimates what a test needs (unknown prices, say). */
  function priceSteps(first: Cost, later: Cost): void {
    // The queue's estimate (1.9.1: it carries its gate decision's limits).
    const svc = h!.chat as unknown as {
      estimateFor: ChatHarness['chat']['estimate']
      roundEstimate: (...a: unknown[]) => Cost
    }
    const est = svc.estimateFor.bind(h!.chat)
    vi.spyOn(svc, 'estimateFor').mockImplementation(async (sid, d) => {
      const real = await est(sid, d)
      const confirm = gate({
        estimate: first,
        spending: h!.settings.spending,
        today: h!.spend.today()
      })
      return { ...real, cost: first, ...(confirm ? { confirm } : {}) }
    })
    let n = 0
    vi.spyOn(svc, 'roundEstimate').mockImplementation(() => (n++ === 0 ? first : later))
  }
  const unknownAt = (usd: number): Cost => ({ lines: [], usd, unknown: true, estimated: true })

  async function sendOkd(text: string): Promise<string> {
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft(text, { imageModel: FAKECO_IMAGE }))
    // Sent at an unknown price: you OK the message first.
    await until(
      '!(await h!.chat.waiting(s.id)).length → false',
      async () => {
        if (!(await h!.chat.waiting(s.id)).length) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    const [w] = await h!.chat.waiting(s.id)
    expect(w.confirm.reason).toBe('unknown-price')
    await h!.chat.confirm(s.id, w.id, null, true)
    return s.id
  }

  it('a message OK’d at an unknown price: a step whose known part is over your limit still asks', async () => {
    await start('tools-unknown-over', {}, {
      spending: { ...DEFAULT_SETTINGS.spending, askAboveUsd: 0.5 }
    } as Partial<AppSettings>)
    priceSteps(unknownAt(0.01), unknownAt(2))
    const sid = await sendOkd('Please write a note about tea')
    const { a, t } = await cardIn(sid, 'waiting', 'next_step')
    expect(t.confirm).toMatchObject({ reason: 'over-limit', estimateUsd: 2 })
    expect(t.confirm!.message).toMatch(
      /Part of it has no price set, so it isn’t counted in your budgets/
    )
    await h!.chat.confirm(sid, a.id, t.key, true)
    expect(reply(await h!.idle(sid)).status).toBe('done')
  })

  it('a message OK’d at an unknown price: a step whose known part is under your limit doesn’t ask again', async () => {
    await start('tools-unknown-under', {}, {
      spending: { ...DEFAULT_SETTINGS.spending, askAboveUsd: 0.5 }
    } as Partial<AppSettings>)
    priceSteps(unknownAt(0.01), unknownAt(0.02))
    const sid = await sendOkd('Please write a note about tea')
    const a = reply(await h!.idle(sid))
    expect(a.status).toBe('done')
    expect(tools(a).some((x) => x.name === 'next_step')).toBe(false)
    expect(posts(h!)).toHaveLength(2)
  })

  it('a request picked up after a restart: the image it saved before the app closed is in the rebuilt next step', async () => {
    const f = await start('tools-resume-image')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a picture of a cat and a note'))
    const a = reply(await h!.idle(s.id))
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    const jobs = h!.jobs.forMessage(a.id).sort((x, y) => x.createdAt - y.createdAt)
    expect(jobs.map((j) => j.op)).toEqual(['chat', 'tool', 'chat'])
    const [round0, tool] = jobs
    // As if the app closed during the first request, after its image was saved:
    // the request is still open (with its id at OpenAI), the tool call is done,
    // and the reply on disk has the image but not what came after.
    await writeFile(
      join(h!.dataDir, 'db', 'jobs.ndjson'),
      [{ ...round0, state: 'running', settle: undefined } as JobRecord, tool]
        .map((j) => JSON.stringify({ t: 'job', j }))
        .join('\n') + '\n'
    )
    const user = (await h!.messages(s.id)).find((m) => m.id === a.replyTo)!
    const onDisk: Message = {
      ...a,
      status: 'streaming',
      items: images(a),
      costJobs: undefined,
      cost: undefined,
      notices: undefined
    }
    await h!.chat.flush()
    await h!.restart()
    await writeFile(
      messagesPath(h!.dataDir, s.id),
      [user, onDisk].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
    )
    await h!.restart()
    // The next step is rebuilt from the app's copy (resumable chats now off).
    h!.settings.advanced = { ...h!.settings.advanced, resumableChats: false }
    const sent = posts(h!).length
    await h!.chat.recover()
    await untilJob(h!.jobs, round0.id, (j) => j?.state === 'done')
    const done = reply(await h!.idle(s.id))
    expect(done.status).toBe('done')
    expect(images(done).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(f.runs).toHaveLength(1)
    expect(posts(h!).length).toBe(sent + 1)
    const next = posts(h!).at(-1)!
    expect(next.previous_response_id).toBeUndefined()
    const input = next.input as Json[]
    const shown = input.findIndex(
      (i) => i.role === 'user' && JSON.stringify(i.content).includes('that you made')
    )
    const call = input.findIndex((i) => i.type === 'function_call')
    expect(shown).toBeGreaterThanOrEqual(0)
    expect(call).toBeGreaterThan(shown)
    expect(JSON.stringify(input[shown])).toMatch(/input_image/)
    expect(toolOutput(next)).toMatch(/Already done earlier in this reply/)
  })
})

describe('review fixes, round 3 (PR #6)', () => {
  it('the daily cap turned on while a reply works: later steps go on without the built-in image tool', async () => {
    const f = await start('tools-cap-mid', { hold: true })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a picture of a cat and a note'))
    await f.started
    h!.settings.spending = { ...h!.settings.spending, dailyCap: { enabled: true, usd: 5 } }
    f.release()
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('done')
    const [first, second] = posts(h!)
    expect(posts(h!)).toHaveLength(2)
    expect(toolTypes(first)).toEqual([FAKE_TOOL, 'image_generation'])
    // No built-in image tool (its cost can't be bounded), held by its upper bound.
    expect(toolTypes(second)).toEqual([FAKE_TOOL])
    expect(second.max_tool_calls).toBeUndefined()
    expect(second.max_output_tokens).toBeDefined()
    expect(a.notices?.some((n) => /daily cap was turned on/.test(n))).toBe(true)
  })

  it('a paid tool under way when the app closed: what was held for it keeps counting today, after every restart', async () => {
    const f = await start('tools-maybe', { hold: true, usd: 0.4 }, {
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 1 } }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    await f.started
    const asst = reply(await h!.messages(s.id))
    const tj = h!.jobs.forMessage(asst.id).find((j) => j.op === 'tool')!
    expect(tj.hold).toBeCloseTo(0.4, 6)
    await h!.restart()
    await h!.chat.recover()
    await untilJob(h!.jobs, tj.id, (j) => j?.state === 'failed')
    expect(h!.jobs.get(tj.id)?.maybeCharged).toBe(true)
    expect(h!.spend.today().reserved).toBeCloseTo(0.4, 6)
    // Still counted after another restart (from the journal), and never run again.
    await h!.restart()
    await h!.chat.recover()
    expect(h!.spend.today().reserved).toBeCloseTo(0.4, 6)
    expect(f.runs).toHaveLength(1)
  })

  it('a free tool under way when the app closed holds nothing afterwards', async () => {
    await start('tools-maybe-free', { hold: true })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    await until(
      "const a = reply(await h!.messages(s.id)) !h!.jobs.forMessage(a.id).some((j) => j.op === 'tool') → false",
      async () => {
        const a = reply(await h!.messages(s.id))
        if (!h!.jobs.forMessage(a.id).some((j) => j.op === 'tool')) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    await h!.restart()
    await h!.chat.recover()
    expect(h!.spend.today().reserved).toBe(0)
  })
})

describe('review fixes, round 4 (PR #6)', () => {
  it('the daily cap turned on while “Next step” waits: the step goes without the built-in image tool', async () => {
    await start('tools-next-capped', {}, {
      spending: { ...DEFAULT_SETTINGS.spending, askAboveUsd: 0.01 }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a picture of a fox and a note'))
    await until(
      '!(await h!.chat.waiting(s.id)).length → false',
      async () => {
        if (!(await h!.chat.waiting(s.id)).length) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    await h!.chat.confirm(s.id, (await h!.chat.waiting(s.id))[0].id, null, true)
    const { a, t } = await cardIn(s.id, 'waiting', 'next_step')
    // While it waits, you turn the daily cap on; then you OK the step.
    h!.settings.spending = { ...h!.settings.spending, dailyCap: { enabled: true, usd: 5 } }
    await h!.chat.confirm(s.id, a.id, t.key, true)
    const done = reply(await h!.idle(s.id))
    expect(done.status).toBe('done')
    const second = posts(h!)[1]
    expect(toolTypes(second)).toEqual([FAKE_TOOL])
    expect(second.max_tool_calls).toBeUndefined()
    expect(done.notices?.some((n) => /daily cap was turned on/.test(n))).toBe(true)
  })

  it('a paid tool that fails in a way that may have been charged: its hold keeps counting today', async () => {
    await start('tools-fail-maybe', { usd: 0.4, fail: 'maybe' }, {
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 1 } }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const a = reply(await h!.idle(s.id))
    expect(tools(a)[0].status).toBe('failed')
    const tj = h!.jobs.forMessage(a.id).find((j) => j.op === 'tool')!
    expect(tj).toMatchObject({ state: 'failed', maybeCharged: true })
    expect(h!.spend.today().reserved).toBeCloseTo(0.4, 6)
    // After a restart too.
    await h!.restart()
    await h!.chat.recover()
    expect(h!.spend.today().reserved).toBeCloseTo(0.4, 6)
  })

  it('a paid tool the provider refused (not charged): nothing stays held', async () => {
    await start('tools-fail-no', { usd: 0.4, fail: 'no' }, {
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 1 } }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const a = reply(await h!.idle(s.id))
    expect(tools(a)[0]).toMatchObject({ status: 'failed', charged: 'no' })
    expect(h!.jobs.forMessage(a.id).find((j) => j.op === 'tool')?.maybeCharged).toBeUndefined()
    expect(h!.spend.today().reserved).toBe(0)
  })

  // A conversion stopped from its own card (real-data check of PR #20): the
  // card said "Failed · Something went wrong: Stopped.".
  it('a tool stopped by its own Stop says “Stopped”, not failed; the reply goes on', async () => {
    await start('tools-stopped', { fail: 'stopped' })
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const a = reply(await h!.idle(s.id))
    expect(a.status).toBe('done')
    const card = tools(a)[0]
    expect(card).toMatchObject({ status: 'cancelled', charged: 'no' })
    expect(card.error).toBeUndefined()
    expect(h!.jobs.forMessage(a.id).find((j) => j.op === 'tool')?.state).toBe('cancelled')
    expect(toolOutput(posts(h!)[1])).toMatch(/^Stopped by the user: the note was stopped\./)
  })

  it('a chat request that fails after reaching the provider keeps its hold for the day', async () => {
    h = await chatHarness('tools-chat-fail')
    h.key.value = 'sk-fake-fail_stream-chattestchattest01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('hello there'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'chat')!
    expect(job.hold).toBeGreaterThan(0)
    expect(job).toMatchObject({ state: 'failed', maybeCharged: true })
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
  })

  it('after a restart, the hold moves to the day before the job closes (nothing is let go in between)', async () => {
    const f = await start('tools-move-first', { hold: true, usd: 0.4 }, {
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 1 } }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    await f.started
    const asst = reply(await h!.messages(s.id))
    const tj = h!.jobs.forMessage(asst.id).find((j) => j.op === 'tool')!
    await h!.restart()
    const end = h!.jobs.end.bind(h!.jobs)
    const seen: number[] = []
    vi.spyOn(h!.jobs, 'end').mockImplementation(async (id, state, o) => {
      // When it closes, the day's hold is already there (with the job's own, let go next).
      if (id === tj.id) seen.push(h!.spend.today().reserved)
      return end(id, state, o)
    })
    await h!.chat.recover()
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBeCloseTo(0.8, 6)
    expect(h!.spend.today().reserved).toBeCloseTo(0.4, 6)
  })
})

describe('independent review (PR #6)', () => {
  it('a reply picked up after a restart asks again with a new “Next step” card (never one already answered)', async () => {
    const f = fakeTool()
    h = await chatHarness(
      'tools-resume-next',
      { spending: { ...DEFAULT_SETTINGS.spending, askAboveUsd: 0.000001 } } as Partial<AppSettings>,
      { tools: [f.tool] }
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Please write a note about tea', { imageModel: FAKECO_IMAGE }))
    await until(
      '!(await h!.chat.waiting(s.id)).length → false',
      async () => {
        if (!(await h!.chat.waiting(s.id)).length) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    await h.chat.confirm(s.id, (await h.chat.waiting(s.id))[0].id, null, true)
    const first = await cardIn(s.id, 'waiting', 'next_step')
    await h.chat.confirm(s.id, first.a.id, first.t.key, true)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const jobs = h.jobs.forMessage(a.id).sort((x, y) => x.createdAt - y.createdAt)
    expect(jobs.map((j) => j.op)).toEqual(['chat', 'tool', 'chat'])
    const [c0, t1, c1] = jobs
    // As if the app closed while the step after the OK was under way at OpenAI.
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      [c0, t1, { ...c1, state: 'running', settle: undefined } as JobRecord]
        .map((j) => JSON.stringify({ t: 'job', j }))
        .join('\n') + '\n'
    )
    const user = (await h.messages(s.id)).find((m) => m.id === a.replyTo)!
    const onDisk: Message = {
      ...a,
      status: 'streaming',
      costJobs: a.costJobs?.filter((j) => j !== c1.id)
    }
    await h.chat.flush()
    await h.restart()
    await writeFile(
      messagesPath(h.dataDir, s.id),
      [user, onDisk].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
    )
    await h.restart()
    // The picked-up request calls the tool again, so its next step asks again.
    vi.spyOn(h.openai.chat!, 'resume').mockResolvedValueOnce({
      status: 'completed',
      toolCalls: [{ id: 'call-again', name: FAKE_TOOL, args: { text: 'again' } }],
      usage: []
    })
    await h.chat.recover()
    const again = await cardIn(s.id, 'waiting', 'next_step')
    expect(again.t.key).not.toBe(first.t.key)
    expect(again.t.confirm).toBeDefined()
    await h.chat.confirm(s.id, again.a.id, again.t.key, true)
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(f.runs).toHaveLength(2)
  })

  it('Stop with the daily cap on: the request’s upper bound keeps counting for the day (its charge isn’t known)', async () => {
    h = await chatHarness('tools-stop-hold', {
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 5 } }
    } as Partial<AppSettings>)
    let started!: () => void
    const begun = new Promise<void>((r) => (started = r))
    vi.spyOn(h.openai.chat!, 'run').mockImplementation(async (_req, ctx) => {
      started()
      await new Promise<void>((r) =>
        ctx.signal.addEventListener('abort', () => r(), { once: true })
      )
      throw new ProviderError(appError('cancelled', 'Stopped', 'stopped'), 'maybe')
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hello there', { imageModel: FAKECO_IMAGE }))
    await begun
    const job = h.jobs.forMessage(reply(await h.messages(s.id)).id)[0]
    expect(job.hold!).toBeGreaterThan(0)
    await h.chat.stop(s.id)
    await h.idle(s.id)
    expect(h.jobs.get(job.id)).toMatchObject({ state: 'cancelled', maybeCharged: true })
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    // The same after a restart (from the journal), never more.
    await h.restart()
    await h.chat.recover()
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
  })

  it('a plain tool call that reported an id: after a restart it’s closed (never left running or resumed)', async () => {
    const f = await start('tools-tool-handle', { hold: true, usd: 0.4, reportJob: true }, {
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 1 } }
    } as Partial<AppSettings>)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    await f.started
    const asst = reply(await h!.messages(s.id))
    let tj!: JobRecord
    await until(
      "tj = h!.jobs.forMessage(asst.id).find((j) => j.op === 'tool')! tj?.state !== 'running' → false",
      () => {
        tj = h!.jobs.forMessage(asst.id).find((j) => j.op === 'tool')!
        if (tj?.state !== 'running') throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    expect(tj.handle?.id).toBe('remote-1')
    await h!.restart()
    await h!.chat.recover()
    expect(h!.jobs.get(tj.id)).toMatchObject({ state: 'failed', maybeCharged: true })
    expect(h!.spend.today().reserved).toBeCloseTo(0.4, 6)
    // Counted once, not again on top at the next start.
    await h!.restart()
    await h!.chat.recover()
    expect(h!.spend.today().reserved).toBeCloseTo(0.4, 6)
    expect(f.runs).toHaveLength(1)
  })

  it('a tool’s results are saved through the reply’s own runtime (the chat closed meanwhile)', async () => {
    h = await chatHarness('tools-save-rt')
    const ops = h.registry.get('fakeco')!.image!
    const run = ops.run.bind(ops)
    let sid = ''
    type Rt = { live?: unknown; log: { close(): Promise<void> } }
    const rts = (h.chat as unknown as { rts: Map<string, Rt> }).rts
    let gone: Rt | undefined
    vi.spyOn(ops, 'run').mockImplementation(async (req, ctx) => {
      const out = await run(req, ctx)
      // The provider returned; the chat's runtime leaves the session map.
      gone = rts.get(sid)
      rts.delete(sid)
      return out
    })
    const s = h.chat.createSession()
    sid = s.id
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    // The reply's own runtime goes on writing (the screen would read it from
    // disk afterwards): the paid image is saved and its request closed.
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      () => {
        if (!h!.db.assets.list().some((x) => x.sessionId === sid)) throw new Error('not yet')
      },
      { timeout: 10_000, interval: 20 }
    )
    const saved = h.db.assets.list().filter((x) => x.sessionId === sid)
    expect(saved).toHaveLength(1)
    const msgId = saved[0].messageId!
    await until(
      "const j = h!.jobs.forMessage(msgId).find((x) => x.op === 'image') j?.state !== 'done' → false",
      () => {
        const j = h!.jobs.forMessage(msgId).find((x) => x.op === 'image')
        if (j?.state !== 'done') throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    // Let the reply's own runtime finish, then close its log (as closing the
    // chat would), so the test's folder can be removed.
    await until(
      'gone?.live → false',
      () => {
        if (gone?.live) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    await gone?.log.close()
  })
})

describe('final review (PR #6): the cap changed while a request was written down', () => {
  /** Turn the daily cap on (at `usd`) while the first journal entry of this kind is being written. */
  function capOnDuringWrite(op: JobRecord['op'], usd: number): void {
    const begin = h!.jobs.begin.bind(h!.jobs)
    let done = false
    vi.spyOn(h!.jobs, 'begin').mockImplementation(async (j) => {
      const rec = await begin(j)
      if (!done && j.op === op) {
        done = true
        h!.settings.spending = { ...h!.settings.spending, dailyCap: { enabled: true, usd } }
      }
      return rec
    })
  }

  it('a chat request: closed unsent and checked again, then the final limits check sends nothing (1.9.1)', async () => {
    h = await chatHarness('final-chat-write')
    capOnDuringWrite('chat', 5)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat'))
    const a = reply(await h.idle(s.id))
    // The cap was turned on after your OK: a limit changed, so nothing is sent
    // (1.9.1, as for Direct images since 1.8.3); before, it was sent by its bound.
    expect(a.status).toBe('failed')
    expect(a.error?.title).toBe(LIMITS_CHANGED)
    expect(a.charged).toBe('no')
    const jobs = h.jobs.forMessage(a.id).sort((x, y) => x.createdAt - y.createdAt)
    expect(jobs[0].state).toBe('cancelled')
    expect(jobs.every((j) => !j.maybeCharged)).toBe(true)
    // Every job closed, nothing counted or held.
    expect(jobs.every((j) => !['submitting', 'running', 'unknown'].includes(j.state))).toBe(true)
    expect(posts(h)).toHaveLength(0)
    expect(h.spend.today()).toEqual({ spent: 0, reserved: 0 })
  })

  it('Direct mode: closed unsent and checked again: a cap it doesn’t fit stops it', async () => {
    h = await chatHarness('final-direct-write')
    capOnDuringWrite('image', 0.001)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('A red bicycle', { mode: 'direct' }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error?.kind).toBe('spend_limit')
    const jobs = h.jobs.forMessage(a.id)
    expect(jobs.map((j) => j.state)).toEqual(['cancelled'])
    expect(h.fake.responses.bodies.some((b) => b.path.startsWith('/v1/images'))).toBe(false)
  })

  it('a tool call: closed unrun and checked again: a cap it doesn’t fit stops it', async () => {
    const f = await start('final-tool-write', { usd: 0.4 })
    capOnDuringWrite('tool', 0.1)
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Please write a note about tea'))
    const a = reply(await h!.idle(s.id))
    expect(tools(a)[0]).toMatchObject({
      status: 'refused',
      confirm: expect.objectContaining({ reason: 'daily-cap' })
    })
    expect(f.runs).toHaveLength(0)
    const tj = h!.jobs.forMessage(a.id).filter((j) => j.op === 'tool')
    expect(tj.map((j) => j.state)).toEqual(['cancelled'])
  })
})
