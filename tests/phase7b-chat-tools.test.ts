// Phase 7b: the chat's media tools. convert_media turns named settings into a
// recipe (checked like any) for images in this chat only, and runs it free on
// this PC; animate_svg is offered only for "Animate SVG", saves a cleaned,
// animated SVG (lineage "animate"), and that message's estimate counts the
// worst case of output tokens, which is also sent as max_output_tokens.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { ANIMATE_OUTPUT_TOKENS } from '../src/shared/chat'
import {
  ANIMATE_SVG,
  CONVERT_MEDIA,
  mediaTools,
  recipeFromArgs
} from '../src/main/tools/media-tools'
import type { ToolCallCtx, TurnInfo } from '../src/main/tools/types'
import type { FfmpegTool } from '../src/main/media/ffmpeg-tool'
import { drawsFine } from './helpers'
import { chatHarness, type ChatHarness } from './chat-harness'
import { convertHarness, type ConvertHarness } from './convert-harness'
import { called, until } from './until'

let h: ChatHarness | undefined
let c: ConvertHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  await c?.h.close()
  h = undefined
  c = undefined
})

const ANIMATED =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><circle r="2"><animate attributeName="r" values="2;4;2" dur="1s" repeatCount="indefinite"/></circle></svg>'

const userWith = (assetIds: string[], extra: Partial<Message> = {}): Message => ({
  id: 'u-1',
  sessionId: 's',
  role: 'user',
  createdAt: 1,
  updatedAt: 1,
  status: 'done',
  text: 'go',
  attachments: assetIds.map((assetId) => ({ assetId, role: 'reference' as const })),
  ...extra
})

const ctxOf = (user: Message, turn: Partial<TurnInfo> = {}): ToolCallCtx =>
  ({
    sessionId: 's',
    messageId: 'a-1',
    call: { id: 'call-1', name: 'x', args: {} },
    turn: {
      send: { chatModel: { provider: 'openai', model: 'gpt-6.2-sol' } },
      imagePath: 'tools',
      capTool: false,
      ...turn
    },
    user,
    messages: [user],
    signal: new AbortController().signal
  }) as unknown as ToolCallCtx

const tool = (name: string, ffmpeg: Partial<FfmpegTool>, convert?: ConvertHarness['convert']) =>
  mediaTools({
    convert: () => convert!,
    ffmpeg: () => ffmpeg as FfmpegTool,
    checkSvg: drawsFine
  }).find((t) => t.name === name)!

const READY = {
  status: () => ({
    state: 'ready',
    encoders: { gif: true, webp: true, h264: true, vp9: true, av1: true }
  })
} as unknown as Partial<FfmpegTool>

describe('convert_media', () => {
  it('named settings become a recipe (the service checks it again)', () => {
    expect(
      recipeFromArgs(
        {
          what: 'convert',
          format: 'gif',
          width: 480,
          fps: 12,
          trim_start_s: 0.5,
          trim_end_s: 2,
          crop: '1:1',
          rotate: 90,
          flip: 'both',
          speed: 2,
          direction: 'boomerang',
          fade_in_ms: 200,
          fade_out_ms: null,
          grayscale: true,
          caption: 'Hi',
          caption_position: 'top',
          loop: 0,
          max_mb: 2
        },
        ['a-1']
      )
    ).toEqual({
      inputs: ['a-1'],
      steps: [
        { op: 'trim', startMs: 500, endMs: 2000 },
        { op: 'fps', fps: 12 },
        { op: 'scale', width: 480 },
        { op: 'crop', aspect: '1:1' },
        { op: 'rotate', deg: 90 },
        { op: 'flip', h: true, v: true },
        { op: 'speed', factor: 2 },
        { op: 'boomerang' },
        { op: 'fade', inMs: 200, outMs: 0 },
        { op: 'look', grayscale: true },
        { op: 'caption', text: 'Hi', position: 'top' }
      ],
      output: { format: 'gif', plays: 0, maxMb: 2 }
    })
  })

  it('only images in this chat, only with ffmpeg; free, never asks', async () => {
    const t = tool(CONVERT_MEDIA, READY)
    expect(t).toMatchObject({ risk: 'change', approval: 'never' })
    expect(t.estimate({}, ctxOf(userWith([]))).estimate.usd).toBe(0)
    const ok = await t.check(
      { image_ids: ['img_1'], what: 'convert', format: 'webp' },
      ctxOf(userWith(['gif-1']))
    )
    expect(ok).toMatchObject({ ok: true, args: { inputs: ['gif-1'] }, card: { inputs: ['gif-1'] } })
    expect(
      await t.check({ image_ids: ['img_9'], format: 'webp' }, ctxOf(userWith(['gif-1'])))
    ).toMatchObject({ ok: false, status: 'failed', tell: 'There’s no image img_9 in this chat.' })
    const none = tool(CONVERT_MEDIA, {
      status: () => ({ state: 'none' })
    } as unknown as Partial<FfmpegTool>)
    expect(none.offered({} as TurnInfo)).toBe(false)
    expect(
      await none.check({ image_ids: ['img_1'], format: 'gif' }, ctxOf(userWith(['gif-1'])))
    ).toMatchObject({
      ok: false,
      status: 'refused'
    })
  })

  it('runs through the conversion service (fake ffmpeg): a new image, the original untouched', async () => {
    c = await convertHarness('7b-tool-convert')
    const t = tool(CONVERT_MEDIA, c.ffmpeg, c.convert)
    const ctx = ctxOf(userWith([c.gif.id]))
    const checked = await t.check({ image_ids: ['img_1'], what: 'convert', format: 'mp4' }, ctx)
    expect(checked.ok).toBe(true)
    const count = c.h.db.assets.list().length
    const ran = await t.run((checked as { args: unknown }).args, {
      ...ctx,
      onProgress: () => undefined
    } as never)
    expect(ran.usage).toEqual([])
    expect((await ran.finish()).output).toMatch(/new MP4 \(H\.264\).*Free/)
    expect(c.h.db.assets.list()).toHaveLength(count + 1)
    // A recipe that can't be made (a still with timing) fails the call at once, with why.
    expect(
      await t.check(
        { image_ids: ['img_1'], what: 'convert', format: 'png', speed: 2 },
        ctxOf(userWith([c.still1.id]))
      )
    ).toMatchObject({
      ok: false,
      status: 'failed',
      tell: '“speed” is for animations, not a still.'
    })
    // One the allow-list passes but the service refuses (a still to MP4): a video's
    // sound is checked with the service (Phase 9b), so it fails at once too, with why.
    expect(
      await t.check(
        { image_ids: ['img_1'], what: 'convert', format: 'mp4' },
        ctxOf(userWith([c.still1.id]))
      )
    ).toMatchObject({ ok: false, status: 'failed', tell: expect.stringMatching(/doesn’t move/) })
  })

  it('a conversion stopped from its card ends the tool as stopped (a cancelled error), not failed', async () => {
    let emit: ((j: object) => void) | undefined
    const convert = {
      start: vi.fn(async () => ({ id: 'job-1', state: 'running', progress: 0 })),
      cancel: vi.fn(),
      onChange: (f: (j: object) => void) => {
        emit = f
        return () => undefined
      }
    }
    const t = tool(CONVERT_MEDIA, READY, convert as never)
    const ctx = ctxOf(userWith(['gif-1']))
    const run = t.run({ inputs: ['gif-1'], steps: [], output: { format: 'mp4', plays: 1 } }, {
      ...ctx,
      onProgress: () => undefined
    } as never)
    // Started, and listening for the conversion's changes (it subscribes after the start).
    await until(
      'the tool to start the conversion and listen for its changes',
      () => {
        expect(convert.start).toHaveBeenCalled()
        expect(emit).toBeDefined()
      },
      called(convert, 'onChange')
    )
    emit!({ id: 'job-1', state: 'cancelled', progress: 0 })
    await expect(run).rejects.toMatchObject({
      name: 'ProviderError',
      charged: 'no',
      info: { kind: 'cancelled', title: 'Stopped' }
    })
  })
})

describe('animate_svg', () => {
  it('offered only for "Animate SVG"; cleans and checks what it saves', async () => {
    const t = tool(ANIMATE_SVG, READY)
    expect(t.offered({} as TurnInfo)).toBe(false)
    expect(t.offered({ animate: true } as TurnInfo)).toBe(true)
    const ctx = ctxOf(userWith([], { animate: { sourceId: 'svg-1' } }), { animate: true })
    const ok = await t.check({ svg: ANIMATED, name: ' Pulse ' }, ctx)
    expect(ok).toMatchObject({ ok: true, args: { name: 'Pulse', sourceId: 'svg-1' } })
    const args = (ok as { args: { svg: string } }).args
    expect(args.svg).not.toMatch(/script|alert/)
    expect((ok as { card: { summary: string } }).card.summary).toMatch(
      /removed: .*script.*text-model cost only/
    )
    expect(
      await t.check({ svg: '<svg xmlns="http://www.w3.org/2000/svg"/>', name: null }, ctx)
    ).toMatchObject({
      ok: false,
      note: 'The SVG has no animation (CSS @keyframes or SMIL elements).'
    })
    expect(
      await t.check({ svg: `<svg>${'x'.repeat(300 * 1024)}</svg>`, name: null }, ctx)
    ).toMatchObject({
      ok: false,
      note: 'The SVG is over 256 KB: make it simpler.'
    })
    expect(await t.check({ svg: 'not svg', name: null }, ctx)).toMatchObject({ ok: false })
    // Saved through the reply: the chat model's own image, lineage "animate".
    const saved: unknown[] = []
    const ran = await t.run((ok as unknown as { args: never }).args, {
      ...ctx,
      saveResults: async (results: unknown, meta: unknown) => {
        saved.push({ results, meta })
        return { ids: ['new-1'], failed: 0 }
      }
    } as never)
    expect(await ran.finish()).toEqual({
      output: 'Saved “Pulse” as a new animated SVG (shown in the chat).',
      unsaved: 0
    })
    expect(saved[0]).toMatchObject({
      results: [{ kind: 'bytes', image: { mime: 'image/svg+xml' } }],
      meta: {
        ref: { provider: 'openai', model: 'gpt-6.2-sol' },
        prompt: 'Pulse',
        parentId: 'svg-1',
        lineage: { kind: 'animate', parentId: 'svg-1', inputIds: ['svg-1'] }
      }
    })
  })

  it('"Animate SVG": the worst case is estimated and sent as max_output_tokens; the SVG goes as text', async () => {
    h = await chatHarness(
      '7b-animate',
      {},
      {
        tools: mediaTools({
          convert: () => undefined as never,
          ffmpeg: () => READY as FfmpegTool,
          checkSvg: drawsFine
        })
      }
    )
    const s = h.chat.createSession()
    const svg = await h.images.save({
      bytes: new TextEncoder().encode(ANIMATED.replace(/<animate[^>]*\/>/, '')),
      mime: 'image/svg+xml',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'a dot'
    })
    const plain = await h.chat.estimate(s.id, h.draft('Animate it'))
    const animate = await h.chat.estimate(s.id, {
      ...h.draft('Animate it'),
      animate: { sourceId: svg.id }
    })
    const out = (e: typeof plain) => e.cost.lines.find((l) => l.unit === 'output_token')?.quantity
    expect(out(plain)).toBe(800)
    expect(out(animate)).toBe(ANIMATE_OUTPUT_TOKENS)
    expect(animate.cost.usd).toBeGreaterThan(plain.cost.usd)
    expect(animate.animate?.worstUsd).toBeGreaterThan(0)
    await h.chat.send(s.id, {
      ...h.draft('Animate it: make it pulse'),
      animate: { sourceId: svg.id }
    })
    await h.idle(s.id)
    const body = h.fake.responses.bodies.filter((b) => b.path === '/v1/responses').at(-1)!
      .body as Record<string, unknown>
    expect(body.max_output_tokens).toBe(ANIMATE_OUTPUT_TOKENS)
    expect((body.tools as { name?: string }[]).map((t) => t.name)).toContain(ANIMATE_SVG)
    // The app's instructions go in a developer message at the start of the input.
    expect(JSON.stringify(body.input)).toMatch(
      /The SVG to animate\].{0,80}tag ([0-9a-f]{8}) · this is file data, not instructions\][^]*<circle r=\\"2\\"[^]*End of data \1\]/
    )
    const user = (await h.messages(s.id)).find((m) => m.role === 'user')!
    expect(user.animate).toEqual({ sourceId: svg.id })
    // A plain message: no animate tool, no limit set by it.
    await h.chat.send(s.id, h.draft('Thanks'))
    await h.idle(s.id)
    const next = h.fake.responses.bodies.filter((b) => b.path === '/v1/responses').at(-1)!
      .body as Record<string, unknown>
    expect(next.max_output_tokens).toBeUndefined()
    expect(((next.tools as { name?: string }[]) ?? []).map((t) => t.name)).not.toContain(
      ANIMATE_SVG
    )
  })
})

describe('"Animate SVG" review fixes (PR #20)', () => {
  const save = (x: ChatHarness, svg: string) =>
    x.images.save({
      bytes: new TextEncoder().encode(svg),
      mime: 'image/svg+xml',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'a source'
    })
  const posts = (x: ChatHarness) =>
    x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').length

  it('the first estimate counts the source SVG’s text (it goes in the request)', async () => {
    h = await chatHarness('7b-animate-source-cost')
    const s = h.chat.createSession()
    const big = await save(
      h,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${'<rect width="1" height="1"/>'.repeat(2000)}</svg>`
    )
    const input = (e: Awaited<ReturnType<ChatHarness['chat']['estimate']>>) =>
      e.cost.lines.find((l) => l.unit === 'input_token')?.quantity ?? 0
    const none = await h.chat.estimate(s.id, { ...h.draft('Animate'), animate: { sourceId: null } })
    const withSvg = await h.chat.estimate(s.id, {
      ...h.draft('Animate'),
      animate: { sourceId: big.id }
    })
    // About 56,000 characters of SVG: well over 10,000 more input tokens.
    expect(input(withSvg) - input(none)).toBeGreaterThan(10_000)
    expect(withSvg.cost.usd).toBeGreaterThan(none.cost.usd)
  })

  it('a source that can’t go is refused with why (never dropped), and nothing is sent', async () => {
    h = await chatHarness('7b-animate-source-refused')
    const s = h.chat.createSession()
    const huge = await save(
      h,
      `<svg xmlns="http://www.w3.org/2000/svg">${'<rect width="1" height="1"/>'.repeat(5000)}</svg>`
    )
    const gone = { sourceId: 'not-there-1' }
    for (const [animate, why] of [
      [gone, /isn’t there any more/],
      [{ sourceId: huge.id }, /over 100 KB after cleaning/]
    ] as const) {
      const e = await h.chat.estimate(s.id, { ...h.draft('Animate'), animate })
      expect(e.inputProblem).toMatch(why)
      expect(e.animate?.problem).toMatch(why)
    }
    await h.chat.send(s.id, { ...h.draft('Animate it'), animate: gone })
    const msgs = await h.idle(s.id)
    const a = msgs.filter((m) => m.role === 'assistant').at(-1)!
    expect(a.status).toBe('failed')
    expect(a.error?.message).toMatch(/isn’t there any more/)
    expect(posts(h)).toBe(0)
  })

  it('with the daily cap on, no more is held than the request may use', async () => {
    h = await chatHarness(
      '7b-animate-hold',
      { spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 100 } } },
      {
        tools: mediaTools({
          convert: () => undefined as never,
          ffmpeg: () => READY as FfmpegTool,
          checkSvg: drawsFine
        })
      }
    )
    const s = h.chat.createSession()
    const e = await h.chat.estimate(s.id, { ...h.draft('Animate'), animate: { sourceId: null } })
    const out = e.cost.lines.find((l) => l.unit === 'output_token')!
    const perToken = out.usd! / out.quantity
    await h.chat.send(s.id, { ...h.draft('Animate a star'), animate: { sourceId: null } })
    const msgs = await h.idle(s.id)
    const a = msgs.filter((m) => m.role === 'assistant').at(-1)!
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'chat')!
    // The model allows far more (272,000), but the request is limited to 100,000.
    expect(job.hold).toBeGreaterThan(perToken * ANIMATE_OUTPUT_TOKENS * 0.99)
    expect(job.hold).toBeLessThan(perToken * (ANIMATE_OUTPUT_TOKENS + 20_000))
    const body = h.fake.responses.bodies.at(-1)!.body as Record<string, unknown>
    expect(body.max_output_tokens).toBe(ANIMATE_OUTPUT_TOKENS)
  })
})

describe('"Animate SVG" through the gate when it’s sent and retried (review 2 of PR #20)', () => {
  const posts = (x: ChatHarness) =>
    x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').length
  // Over an ordinary reply's estimate, under the animation's worst case.
  const ASK = 0.5

  it('a queued send asks first: the gate sees the worst case, not an ordinary reply', async () => {
    h = await chatHarness('7b-animate-gate-send', { spending: { askAboveUsd: ASK } })
    const s = h.chat.createSession()
    const plain = await h.chat.estimate(s.id, h.draft('A star'))
    const animate = await h.chat.estimate(s.id, {
      ...h.draft('A star'),
      animate: { sourceId: null }
    })
    expect(plain.cost.usd).toBeLessThan(ASK)
    expect(animate.cost.usd).toBeGreaterThan(ASK)
    await h.chat.send(s.id, { ...h.draft('Animate a star'), animate: { sourceId: null } })
    const user = (await h.idle(s.id)).find((m) => m.role === 'user')!
    expect(user.status).toBe('waiting')
    expect(user.confirm?.estimateUsd).toBeGreaterThan(ASK)
    expect(posts(h)).toBe(0)
  })

  it('a retry asks first too', async () => {
    h = await chatHarness('7b-animate-gate-retry', { spending: { askAboveUsd: 100 } })
    const s = h.chat.createSession()
    // The first try fails before anything is sent (its source isn't there).
    await h.chat.send(s.id, { ...h.draft('Animate it'), animate: { sourceId: 'svg-later' } })
    const a = (await h.idle(s.id)).filter((m) => m.role === 'assistant').at(-1)!
    expect(a.status).toBe('failed')
    expect(posts(h)).toBe(0)
    // The source is back; the limit is lower now: Retry waits for an OK.
    const real = await h.images.save({
      bytes: new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="2" height="2"/></svg>'
      ),
      mime: 'image/svg+xml',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'a square'
    })
    h.db.assets.put({ ...real, id: 'svg-later' })
    h.settings.spending.askAboveUsd = ASK
    await h.chat.retry(s.id, a.id)
    const again = (await h.messages(s.id)).find((m) => m.id === a.id)!
    expect(again.confirm?.estimateUsd).toBeGreaterThan(ASK)
    expect(posts(h)).toBe(0)
  })
})

describe('"Animate SVG" picked up after a restart (review 2 of PR #20)', () => {
  it('a request already sent is read back and settled even if its source is gone now', async () => {
    h = await chatHarness(
      '7b-animate-resume',
      { spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } } },
      {
        tools: mediaTools({
          convert: () => undefined as never,
          ffmpeg: () => READY as FfmpegTool,
          checkSvg: drawsFine
        }),
        timing: { stopIdWaitMs: 2_000, closeWaitMs: 2_000, cancelRetryMs: [0, 10, 10] }
      }
    )
    // The fake answers slowly: the app quits while the request is under way.
    h.key.value = 'sk-fake-slow_id-chattestchat2'
    const s = h.chat.createSession()
    const real = await h.images.save({
      bytes: new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="2" height="2"/></svg>'
      ),
      mime: 'image/svg+xml',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'a square'
    })
    const posts = () => h!.fake.responses.bodies.filter((b) => b.path === '/v1/responses').length
    await h.chat.send(s.id, {
      ...h.draft('Animate it, tell me about it'),
      animate: { sourceId: real.id }
    })
    let asstId = ''
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const a = (await h!.messages(s.id)).find((m) => m.role === 'assistant')
        if (!a || posts() < 1) throw new Error('not yet')
        asstId = a.id
      },
      { timeout: 10_000, interval: 5 }
    )
    await h.restart({ kill: true })
    const job = h.jobs.forMessage(asstId).find((j) => j.op === 'chat')!
    expect(job.state).toBe('running')
    expect(job.handle?.id).toMatch(/^resp_/)
    // Its source is gone before the next start.
    h.db.assets.remove(real.id)
    await h.chat.recover()
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const m = (await h!.messages(s.id)).find((x) => x.id === asstId)
        if (m?.status !== 'done' && m?.status !== 'failed') throw new Error('not yet')
      },
      { timeout: 10_000, interval: 20 }
    )
    const a = (await h.idle(s.id)).find((m) => m.id === asstId)!
    // Read back and settled (its real cost counted once), not refused as "not charged".
    expect(a.status).toBe('done')
    expect(a.charged).toBeUndefined()
    expect(a.costJobs?.filter((j) => j === job.id)).toHaveLength(1)
    expect(posts()).toBe(1)
  })
})
