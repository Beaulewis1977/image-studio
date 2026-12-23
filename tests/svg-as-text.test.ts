// SVGs in a chat go to chat models as their text line, never as a picture
// (1.14.0): no provider's docs list image/svg+xml. And a reply that wrote an
// SVG leaves no provider note, so its whole code isn't sent (and billed)
// again with every later message. Fake servers only.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import type { ContextImage, ContextItem } from '../src/main/providers/types'
import { toMessages } from '../src/main/providers/compat/chat'
import { toInput } from '../src/main/providers/openai/responses'
import { mediaTools } from '../src/main/tools/media-tools'
import {
  chatHarness,
  CLAUDE_CHAT,
  GEMINI_CHAT,
  OPENAI_CHAT,
  type ChatHarness
} from './chat-harness'
import { drawsFine } from './helpers'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><circle id="sun-marker" r="9"/></svg>'

const svgImage: ContextImage = {
  assetId: 'a',
  handle: 'img_1',
  mime: 'image/svg+xml',
  facts: 'still SVG, 40×30',
  load: async () => new TextEncoder().encode(SVG)
}

const tools = mediaTools({
  convert: () => undefined as never,
  ffmpeg: () => ({ status: () => ({ state: 'none' }) }) as never,
  checkSvg: drawsFine
})
const MOVING = SVG.replace(
  '/></svg>',
  '><animate attributeName="r" to="1" dur="1s"/></circle></svg>'
)

describe('an SVG a reply made', () => {
  it.each([
    ['OpenAI', OPENAI_CHAT],
    ['Gemini', GEMINI_CHAT],
    ['Claude', CLAUDE_CHAT]
  ])(
    '%s gets its description with the next message, never a picture or its code',
    async (_n, chatModel) => {
      h = await chatHarness('svg-text', {}, { anthropic: true, tools })
      const x = h
      const sent = (): unknown[] => [
        ...x.fake.responses.bodies.map((b) => b.body),
        ...x.gemini.bodies,
        ...x.anthropic.calls.map((c) => c.body).filter(Boolean)
      ]
      const s = h.chat.createSession()
      await h.chat.send(s.id, {
        ...h.draft(`fcall@0 animate_svg ${JSON.stringify({ svg: MOVING, name: 'Sun' })}`, {
          chatModel
        }),
        animate: { sourceId: null }
      })
      expect(reply(await h.idle(s.id)).status).toBe('done')
      expect(h.db.assets.list()).toHaveLength(1)
      const before = sent().length
      await h.chat.send(s.id, h.draft('Thanks', { chatModel, mode: 'general' }))
      const a = reply(await h.idle(s.id))
      expect(a.status).toBe('done')
      // Claude's "over its limits" note isn't about an SVG.
      expect(a.notices ?? []).toEqual([])
      const next = sent().slice(before)
      expect(next).toHaveLength(1)
      const text = JSON.stringify(next[0])
      expect(text).toMatch(/Image img_1 that you made \(animated SVG, 1 s, 40×30\)/)
      expect(text).not.toMatch(/image\/svg|input_image|"type":"image"/)
      // Its code was in your first message (the script); nowhere else (Gemini's note is dropped).
      expect(text.match(/sun-marker/g)).toHaveLength(1)
      expect(text).not.toMatch(/"function_call"|"tool_use"/)
    }
  )

  it('in a tool’s result too (OpenAI), and with a custom endpoint that sees images', async () => {
    const items: ContextItem[] = [
      { key: 'u', role: 'user', text: 'draw', images: [] },
      {
        key: 'a',
        role: 'assistant',
        text: '',
        images: [],
        toolCalls: [{ id: 'c', name: 'create_image', args: {} }]
      },
      {
        key: 't',
        role: 'tool',
        callId: 'c',
        name: 'create_image',
        output: 'ok',
        images: [svgImage]
      }
    ]
    for (const body of [await toInput(items, {}), await toMessages('', items, true, true)]) {
      expect(JSON.stringify(body)).toMatch(/still SVG/)
      expect(JSON.stringify(body)).not.toMatch(/image\/svg|input_image|image_url/)
    }
  })

  it('doesn’t take one of the places of the pictures that are sent', async () => {
    const png = (n: number): ContextImage => ({
      ...svgImage,
      assetId: `p${n}`,
      handle: `img_${n}`,
      mime: 'image/png'
    })
    const items: ContextItem[] = [
      { key: 'u1', role: 'user', text: 'a', images: [png(2), svgImage, svgImage, svgImage] },
      { key: 'u2', role: 'user', text: 'b', images: [] }
    ]
    expect(JSON.stringify(await toInput(items, {})).match(/input_image/g)).toHaveLength(1)
  })
})
