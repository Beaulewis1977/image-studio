// The code drawing tools (1.14.0), through a whole chat with each provider:
// what the chat model writes is cleaned, refused when it's too large or too
// heavy to draw, and saved as a new image. The hidden window's test draw is a
// fake; the limits are the app's own. Fake servers only.

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Asset } from '../src/shared/entities'
import type { Draft, Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { DRAW_MAX_SVG_BYTES } from '../src/shared/chat'
import type { JobRecord } from '../src/main/chat/jobs'
import { messagesPath } from '../src/main/chat/session-log'
import { SvgShow } from '../src/main/media/svg-show'
import type { TestDraw } from '../src/main/media/svg-tiles'
import { drawTools } from '../src/main/tools/draw-tools'
import { mediaTools } from '../src/main/tools/media-tools'
import { strictProblem } from '../src/main/tools/registry'
import type { TurnInfo } from '../src/main/tools/types'
import { FREEZE_SVG } from '../tools/fake-openai/freeze-svg'
import {
  chatHarness,
  CLAUDE_CHAT,
  GEMINI_CHAT,
  OPENAI_CHAT,
  type ChatHarness
} from './chat-harness'
import { untilJob } from './until'

let h: ChatHarness
let testDraw: () => Promise<TestDraw> = async () => ({ state: 'ok', png: new Uint8Array([1]) })
afterEach(async () => {
  testDraw = async () => ({ state: 'ok', png: new Uint8Array([1]) })
  await h?.close()
})

type Json = Record<string, unknown>
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const toolsOf = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const imagesOf = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')

const start = async (name: string): Promise<void> => {
  const show = new SvgShow({
    testDraw: () => testDraw(),
    asset: (id) => h.db.assets.get(id),
    record: () => undefined
  })
  const checkSvg = (svg: string) => show.check(svg)
  h = await chatHarness(
    name,
    {},
    {
      anthropic: true,
      tools: [
        ...mediaTools({
          convert: () => undefined as never,
          ffmpeg: () => ({ status: () => ({ state: 'none' }) }) as never,
          checkSvg
        }),
        ...drawTools({ checkSvg })
      ]
    }
  )
}
const drawing = (text: string, o: Partial<Draft> = {}): Draft =>
  h.draft(text, { codeDrawing: true, ...o })
const call = (step: number, name: string, args: Json): string =>
  `fcall@${step} ${name} ${JSON.stringify(args)}`
const posts = (): Json[] => [
  ...h.fake.responses.bodies.map((b) => b.body as Json),
  ...(h.gemini.bodies as Json[]),
  ...h.anthropic.calls.flatMap((c) => (c.body ? [c.body as Json] : []))
]
const saved = (): Asset[] => h.db.assets.list()

const BEACH =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect id="sky" width="400" height="300" fill="#8cf"/><circle id="sun" cx="320" cy="60" r="30" fill="#fd3"/></svg>'

describe.each([
  ['OpenAI', OPENAI_CHAT],
  ['Gemini', GEMINI_CHAT],
  ['Claude', CLAUDE_CHAT]
] as const)('%s draws', (_name, chatModel) => {
  it('a hostile drawing is cleaned and saved as a new image, from your words, with its name', async () => {
    await start('draw-one')
    const hostile = BEACH.replace(
      '<rect',
      '<script>alert(1)</script><image href="https://evil.example/x.png"/><style>@import "https://evil.example/a.css";</style><rect onclick="alert(1)"'
    ).replace('fill="#fd3"', 'fill="#fd3" style="background:url(https://evil.example/b)"')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      drawing(`Draw a sunny beach\n${call(0, 'draw_svg', { name: 'Sunny beach', svg: hostile })}`, {
        chatModel
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(imagesOf(a)).toHaveLength(1)
    const [asset] = saved()
    expect(asset).toMatchObject({
      name: 'Sunny beach',
      format: 'svg',
      mime: 'image/svg+xml',
      width: 400,
      height: 300,
      imageRef: chatModel,
      parentId: null,
      tool: { name: 'draw_svg' }
    })
    expect(asset.prompt).toMatch(/^Draw a sunny beach/)
    const file = await readFile(asset.path, 'utf8')
    expect(file).toMatch(/<circle id="sun"/)
    expect(file).not.toMatch(/script|onclick|evil|@import|<image/)
    // The card says what was taken out.
    expect(toolsOf(a)[0]).toMatchObject({ status: 'done', label: 'Code drawing' })
    expect(toolsOf(a)[0].summary).toMatch(/Sunny beach .*removed: .*<script>.*text-model cost only/)
    // It costs the chat model's tokens only.
    expect(a.cost!.lines.every((l) => l.category === 'chat')).toBe(true)
  })

  it('the freeze file and one over 100 KB are refused, with why; nothing is saved', async () => {
    await start('draw-refused')
    const s = h.chat.createSession()
    const big = BEACH.replace('</svg>', `<desc>${'é'.repeat(DRAW_MAX_SVG_BYTES / 2)}</desc></svg>`)
    await h.chat.send(
      s.id,
      drawing(
        [
          call(0, 'draw_svg', { name: 'a', svg: FREEZE_SVG }),
          call(1, 'draw_svg', { name: 'b', svg: big })
        ].join('\n'),
        { chatModel }
      )
    )
    const a = reply(await h.idle(s.id))
    expect(toolsOf(a).map((t) => [t.status, t.note])).toEqual([
      ['failed', expect.stringMatching(/too complex to show: it draws more than 50,000 shapes/)],
      ['failed', expect.stringMatching(/over 100 KB/)]
    ])
    // The chat model was told why, to try again.
    expect(JSON.stringify(posts()[1])).toMatch(/too complex to show/)
    expect(saved()).toHaveLength(0)
  })

  it('arguments that aren’t the tool’s are refused, never run', async () => {
    await start('draw-args')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      drawing(
        [
          call(0, 'draw_svg', { name: 5, svg: ['<svg/>'] }),
          call(1, 'draw_svg', { svg: '<html><svg/></html>' })
        ].join('\n'),
        { chatModel }
      )
    )
    const a = reply(await h.idle(s.id))
    expect(toolsOf(a).map((t) => t.status)).toEqual(['failed', 'failed'])
    expect(saved()).toHaveLength(0)
  })
})

describe('the drawing tools', () => {
  it('are strict, and offered for a code drawing only (never with Animate SVG)', () => {
    const [draw] = drawTools({ checkSvg: async () => ({ state: 'ok' }) })
    const turn = (t: Partial<TurnInfo>): TurnInfo => t as TurnInfo
    expect(strictProblem(draw.parameters(turn({})))).toBeNull()
    expect(draw.offered(turn({ draw: true }))).toBe(true)
    expect(draw.offered(turn({ animate: true }))).toBe(false)
    expect(draw.offered(turn({}))).toBe(false)
  })

  it('a drawing that takes too long to draw is refused; one that couldn’t be tried is kept', async () => {
    await start('draw-slow')
    const s = h.chat.createSession()
    testDraw = async () => ({ state: 'heavy' })
    await h.chat.send(s.id, drawing(call(0, 'draw_svg', { name: 'a', svg: BEACH })))
    expect(toolsOf(reply(await h.idle(s.id)))[0].note).toMatch(/takes too long to draw/)
    testDraw = async () => {
      throw new Error('The app is closing.')
    }
    await h.chat.send(s.id, drawing(call(0, 'draw_svg', { name: 'b', svg: BEACH })))
    await h.idle(s.id)
    expect(saved().map((a) => a.name)).toEqual(['b'])
  })

  it('Claude is asked to stream the long argument (so minutes of writing aren’t silence); other tools as before', async () => {
    await start('draw-eager')
    const s = h.chat.createSession()
    const eager = (b: Json) => (b.tools as Json[]).map((t) => [t.name, t.eager_input_streaming])
    await h.chat.send(
      s.id,
      drawing(call(0, 'draw_svg', { name: 'a', svg: BEACH }), { chatModel: CLAUDE_CHAT })
    )
    await h.idle(s.id)
    expect(eager(posts()[0])).toEqual([['draw_svg', true]])
    await h.chat.send(s.id, h.draft('Hello, just talk', { chatModel: CLAUDE_CHAT }))
    await h.idle(s.id)
    expect(eager(posts()[1]).length).toBeGreaterThan(0)
    expect(eager(posts()[1]).filter(([, e]) => e !== undefined)).toEqual([])
  })

  it('a drawing request picked up after a restart isn’t saved (or asked for) again', async () => {
    await start('draw-restart')
    const s = h.chat.createSession()
    await h.chat.send(s.id, drawing(call(0, 'draw_svg', { name: 'a', svg: BEACH })))
    const a = reply(await h.idle(s.id))
    const jobs = h.jobs.forMessage(a.id).sort((x, y) => x.createdAt - y.createdAt)
    expect(jobs.map((j) => j.op)).toEqual(['chat', 'tool'])
    // As if the app closed right after the drawing was saved: its request is
    // still open (with its id at OpenAI), and the reply isn't finished.
    await h.chat.flush()
    await h.restart()
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      [{ ...jobs[0], state: 'running', settle: undefined } as JobRecord, jobs[1]]
        .map((j) => JSON.stringify({ t: 'job', j }))
        .join('\n') + '\n'
    )
    const user = (await h.messages(s.id)).find((m) => m.id === a.replyTo)!
    const onDisk = { ...a, status: 'streaming', costJobs: undefined, cost: undefined }
    await writeFile(
      messagesPath(h.dataDir, s.id),
      [user, onDisk].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
    )
    await h.restart()
    const sent = posts().length
    await h.chat.recover()
    await untilJob(h.jobs, jobs[0].id, (j) => j?.state === 'done')
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(saved()).toHaveLength(1)
    expect(posts()).toHaveLength(sent)
  })
})
