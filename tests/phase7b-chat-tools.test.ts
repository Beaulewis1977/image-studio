// Phase 7b: the chat's media tools. convert_media turns named settings into a
// recipe (checked like any) for images in this chat only, and runs it free on
// this PC; animate_svg is offered only for "Animate SVG", saves a cleaned,
// animated SVG (lineage "animate"), and that message's estimate counts the
// worst case of output tokens, which is also sent as max_output_tokens.

import { afterEach, describe, expect, it } from 'vitest'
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
import { chatHarness, type ChatHarness } from './chat-harness'
import { convertHarness, type ConvertHarness } from './convert-harness'

let h: ChatHarness | undefined
let c: ConvertHarness | undefined
afterEach(async () => {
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
    ffmpeg: () => ffmpeg as FfmpegTool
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
    // A recipe the service refuses (a still with timing) fails the call, with why.
    const bad = await t.check(
      { image_ids: ['img_1'], what: 'convert', format: 'png', speed: 2 },
      ctxOf(userWith([c.still1.id]))
    )
    await expect(
      t.run((bad as { args: unknown }).args, { ...ctx, onProgress: () => undefined } as never)
    ).rejects.toThrow(/for animations/)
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
        tools: mediaTools({ convert: () => undefined as never, ffmpeg: () => READY as FfmpegTool })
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
    expect(JSON.stringify(body.input)).toMatch(/The SVG to animate[\s\S]*<circle r=\\"2\\"/)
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
        tools: mediaTools({ convert: () => undefined as never, ffmpeg: () => READY as FfmpegTool })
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
