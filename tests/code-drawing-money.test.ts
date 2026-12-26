// A code drawing's money (1.14.0): its worst case is what's estimated, held
// and sent as the request's limit; nothing that makes a paid image or video is
// offered; and the reply ends with its drawing call, saved or refused: one
// request, never another. The drawing tool is a stand-in here; fake servers
// only.

import { writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { Draft, Message, ReplyTool } from '../src/shared/chat'
import { ANIMATE_OUTPUT_TOKENS, DRAW_OUTPUT_TOKENS } from '../src/shared/chat'
import type { Cost } from '../src/shared/providers/types'
import type { AttachedDoc } from '../src/main/edits/uploads'
import type { AnyTool } from '../src/main/tools/registry'
import { encodePng } from '../src/main/fixtures/png'
import { messagesPath } from '../src/main/chat/session-log'
import {
  chatHarness,
  CLAUDE_CHAT,
  FAKECO_VIDEO,
  GEMINI_CHAT,
  OPENAI_CHAT,
  type ChatHarness,
  type HarnessSettings
} from './chat-harness'
import { pdf } from './doc-fixtures'
import { fakeTool } from './fake-tool'

let h: ChatHarness
afterEach(() => h?.close())

type Json = Record<string, unknown>
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const toolsOf = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')

/** A drawing tool that saves nothing: an empty text is a drawing it refuses. */
const pencil = (): { tool: AnyTool; runs: string[] } => {
  const f = fakeTool()
  return {
    runs: f.runs,
    tool: { ...f.tool, name: 'draw_svg', source: { kind: 'app' }, draws: true }
  }
}
const start = async (name: string, spending: HarnessSettings['spending'] = {}) => {
  const p = pencil()
  const other = fakeTool()
  h = await chatHarness(name, { spending }, { anthropic: true, tools: [p.tool, other.tool] })
  return p
}
const drawing = (text: string, o: Partial<Draft> = {}): Draft =>
  h.draft(text, { codeDrawing: true, ...o })
const call = (step: number, text: string): string =>
  `fcall@${step} draw_svg ${JSON.stringify({ text })}`

/** Every chat request sent, whichever provider's. */
const posts = (): Json[] => [
  ...h.fake.responses.bodies.map((b) => b.body as Json),
  ...(h.gemini.bodies as Json[]),
  ...h.anthropic.calls.flatMap((c) => (c.body ? [c.body as Json] : []))
]
const names = (b: Json): string[] =>
  ((b.tools as Json[] | undefined) ?? []).map((t) => String(t.name ?? t.type))
/** The output limit a request was sent with. */
const limitOf = (b: Json): unknown =>
  b.max_output_tokens ??
  b.max_tokens ??
  (b.generation_config as Json | undefined)?.max_output_tokens

const PROVIDERS = [
  ['OpenAI', OPENAI_CHAT],
  ['Gemini', GEMINI_CHAT],
  ['Claude', CLAUDE_CHAT]
] as const

describe.each(PROVIDERS)('%s', (_name, chatModel) => {
  it('the worst case is estimated, held and sent as the limit; one request, only the drawing tool', async () => {
    const p = await start('draw-money')
    const s = h.chat.createSession()
    // Pictures asked for in words, a video model picked: neither is offered.
    const d = drawing(`Draw a picture of a cat\n${call(0, 'cat')}`, {
      chatModel,
      videoModel: FAKECO_VIDEO
    })
    const est = await h.chat.estimate(s.id, d)
    expect(est.includesImage).toBeUndefined()
    expect(est.models).toMatch(/Create: Code drawing \(SVG\)$/)
    const out = est.cost.lines.filter((l) => l.unit === 'output_token')
    expect(out.map((l) => l.quantity)).toEqual([DRAW_OUTPUT_TOKENS])
    expect(est.cost.lines.every((l) => l.category === 'chat')).toBe(true)
    await h.chat.send(s.id, d)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices ?? []).toEqual([])
    expect(p.runs).toEqual(['cat'])
    // Saved: no second request just to say so.
    expect(posts()).toHaveLength(1)
    expect(names(posts()[0])).toEqual(['draw_svg'])
    expect(limitOf(posts()[0])).toBe(DRAW_OUTPUT_TOKENS)
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'chat')!
    // At least the drawing's own worst case was held.
    expect(job.hold!).toBeGreaterThanOrEqual(out[0].usd!)
    expect(job.hold!).toBeCloseTo(est.cost.usd, 2)
    expect(h.db.assets.list()).toHaveLength(0)
  })

  it('a drawing that couldn’t be made ends the reply, with why; never another request for it', async () => {
    const p = await start('draw-refused')
    const s = h.chat.createSession()
    await h.chat.send(s.id, drawing([call(0, ''), call(1, 'again')].join('\n'), { chatModel }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(posts()).toHaveLength(1)
    expect(toolsOf(a)).toEqual([
      expect.objectContaining({ status: 'failed', note: expect.stringMatching(/\w/) })
    ])
    expect(p.runs).toEqual([])
    // The chat goes on after it (the call was answered).
    await h.chat.send(s.id, h.draft('Thanks', { chatModel, mode: 'general' }))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(posts()).toHaveLength(2)
  })
})

describe('the gate', () => {
  it('asks on the worst case, and the daily cap stops it: nothing sent', async () => {
    await start('draw-gate', { askAboveUsd: 0.1 })
    const s = h.chat.createSession()
    const d = drawing(call(0, 'cat'))
    expect((await h.chat.estimate(s.id, d)).confirm?.reason).toBe('over-limit')
    // The same words with an image model picked don't ask for the drawing's worst case.
    const plain = await h.chat.estimate(s.id, { ...d, codeDrawing: false })
    expect(
      plain.cost.lines.find((l) => l.unit === 'output_token' && l.category === 'chat')!.quantity
    ).toBeLessThan(DRAW_OUTPUT_TOKENS)
    h.settings.spending = {
      ...h.settings.spending,
      askAboveUsd: 100,
      dailyCap: { enabled: true, usd: 0.05 }
    }
    expect((await h.chat.estimate(s.id, d)).confirm).toMatchObject({ blocked: true })
    await h.chat.send(s.id, d)
    await h.idle(s.id)
    expect(posts()).toHaveLength(0)
  })
})

describe('with a PDF in the chat', () => {
  it.each(PROVIDERS)(
    'the estimate and the hold count the limit that’s sent, not the model’s longest reply (%s)',
    async (_name, chatModel) => {
      await start('draw-pdf')
      const s = h.chat.createSession()
      const file = (await h.uploads.add(pdf(2), 'notes.pdf')) as AttachedDoc
      const own = h.registry.model(chatModel)!.chat!.maxOutputTokens!
      expect(own).toBeGreaterThan(DRAW_OUTPUT_TOKENS)
      const out = (e: { cost: Cost }): number =>
        e.cost.lines.find((l) => l.unit === 'output_token')!.quantity
      const plain = h.draft('What does it say?', { chatModel, files: [file.asset.id] })
      expect(out(await h.chat.estimate(s.id, { ...plain, mode: 'general' }))).toBe(own)
      const animate = await h.chat.estimate(s.id, { ...plain, animate: { sourceId: null } })
      expect(out(animate)).toBe(Math.min(ANIMATE_OUTPUT_TOKENS, own))
      const d = drawing(call(0, 'cat'), { chatModel, files: [file.asset.id] })
      const est = await h.chat.estimate(s.id, d)
      expect(est.atMost).toBe(true)
      expect(out(est)).toBe(DRAW_OUTPUT_TOKENS)
      await h.chat.send(s.id, d)
      const a = reply(await h.idle(s.id))
      expect(posts().map(limitOf)).toEqual([DRAW_OUTPUT_TOKENS])
      const hold = h.jobs.forMessage(a.id).find((j) => j.op === 'chat')!.hold!
      expect(hold / est.cost.usd).toBeGreaterThan(0.99)
      expect(hold / est.cost.usd).toBeLessThan(1.01)
    }
  )
})

describe('what a code drawing uses', () => {
  it('a hidden image model doesn’t stop it (it isn’t used); with it off, it does', async () => {
    await start('draw-hidden')
    const s = h.chat.createSession()
    const d = drawing(call(0, 'cat'))
    h.settings.models = {
      ...h.settings.models,
      hidden: [`${d.imageModel.provider}:${d.imageModel.model}`]
    }
    expect((await h.chat.estimate(s.id, d)).confirm).toBeUndefined()
    expect((await h.chat.estimate(s.id, { ...d, codeDrawing: false })).confirm?.reason).toBe(
      'model-unavailable'
    )
  })

  it('Direct and General ignore it', async () => {
    await start('draw-modes')
    const s = h.chat.createSession()
    await h.chat.send(s.id, drawing(call(0, 'cat'), { mode: 'general' }))
    await h.idle(s.id)
    expect(names(posts()[0])).toEqual([])
    const e = await h.chat.estimate(s.id, drawing('a cat', { mode: 'direct' }))
    expect(e.models).toMatch(/^Direct: GPT/)
  })

  it('a painted mask is refused before anything is sent', async () => {
    await start('draw-mask')
    const s = h.chat.createSession()
    const a = await h.images.save({
      bytes: encodePng(64, 64, () => [1, 2, 3, 255]),
      mime: 'image/png',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'p'
    })
    const mask = await h.uploads.saveLayer(
      'mask',
      a.id,
      encodePng(64, 64, (x) => [0, 0, 0, x < 9 ? 0 : 255])
    )
    const d = drawing('x', {
      attachments: [{ assetId: a.id, role: 'edit', maskId: mask.id }]
    })
    expect((await h.chat.estimate(s.id, d)).inputProblem).toMatch(
      /mask or markup needs an image model/
    )
    await expect(h.chat.send(s.id, d)).rejects.toThrow(/mask or markup needs an image model/)
  })

  it('never goes with “Animate SVG”: refused in the estimate, on Send, and one already waiting', async () => {
    await start('draw-animate')
    const s = h.chat.createSession()
    const d = drawing(call(0, 'cat'), { animate: { sourceId: null } })
    const est = await h.chat.estimate(s.id, d)
    expect(est.inputProblem).toMatch(/Animate isn’t available while Create is Code drawing/)
    // Counted as a code drawing meanwhile: no image model, its own limit.
    expect(est.includesImage).toBeUndefined()
    expect(est.cost.lines.find((l) => l.unit === 'output_token')!.quantity).toBe(DRAW_OUTPUT_TOKENS)
    await expect(h.chat.send(s.id, d)).rejects.toThrow(/Animate isn’t available/)
    // A message with both that's in the chat all the same (Retry): nothing is sent.
    await h.chat.send(s.id, drawing(call(0, '')))
    const a = reply(await h.idle(s.id))
    const sent = posts().length
    await h.chat.flush()
    const user = (await h.messages(s.id)).find((m) => m.id === a.replyTo)!
    await writeFile(
      messagesPath(h.dataDir, s.id),
      [
        { ...user, animate: { sourceId: null } },
        { ...a, status: 'failed' }
      ]
        .map((m) => JSON.stringify({ t: 'put', m }))
        .join('\n') + '\n'
    )
    await h.restart()
    await h.chat.retry(s.id, a.id)
    const again = reply(await h.idle(s.id))
    expect(again.status).toBe('failed')
    expect(again.error?.message).toMatch(/Animate isn’t available/)
    expect(posts()).toHaveLength(sent)
  })

  it('a chat model without tools is refused', async () => {
    await start('draw-notools')
    const info = h.registry.model.bind(h.registry)
    h.registry.model = (ref) => {
      const m = info(ref)
      return m?.chat ? { ...m, chat: { ...m.chat, functionTools: false } } : m
    }
    const s = h.chat.createSession()
    await expect(h.chat.send(s.id, drawing('x'))).rejects.toThrow(/can’t draw with code/)
  })
})
