// Painted edits with Claude chat models (1.13.0): the edit tool is asked for
// by name only where the model takes that, and a reply that made no edit says
// so. And Animate SVG with a Claude model.

import { drawsFine } from './helpers'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ANIMATE_OUTPUT_TOKENS,
  type Draft,
  type Message,
  type ReplyImage
} from '../src/shared/chat'
import { SkillStore } from '../src/main/skills/store'
import { mediaTools, type MediaToolDeps } from '../src/main/tools/media-tools'
import { NO_EDIT } from '../src/main/chat/service'
import { maskPng, photo } from './edit-fixtures'
import { harnessChanged, until } from './until'
import {
  chatHarness,
  CLAUDE_CHAT,
  CLAUDE_HAIKU,
  OPENAI_CHAT,
  type ChatHarness
} from './chat-harness'

type Json = Record<string, unknown>

let h: ChatHarness | null = null
afterEach(async () => {
  await h?.close()
  h = null
})

const posts = (): Json[] =>
  h!.anthropic.calls.filter((c) => c.path === '/v1/messages').map((c) => c.body!)
const reply = (ms: Message[]): Message => ms.findLast((m) => m.role === 'assistant')!
const made = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image' && i.status === 'done')

async function painted(
  text: string,
  chatModel: Draft['chatModel'],
  /** Done before it's sent, and before its reply is waited for. */
  o: { before?: () => void; after?: (sid: string) => Promise<void> } = {}
): Promise<Message> {
  // The built-in skills, so load_skill is offered.
  const skills = new SkillStore({ dataDir: tmpdir(), off: () => [], setOff: () => undefined })
  h = await chatHarness('claude-mask', {}, { anthropic: true, skills })
  const s = h.chat.createSession()
  const up = (await h.uploads.add(photo(64, 48), 'photo.png')).asset
  const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
  o.before?.()
  await h.chat.send(
    s.id,
    h.draft(text, { chatModel, attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }] })
  )
  await o.after?.(s.id)
  return reply(await h.idle(s.id))
}

describe('a painted edit', () => {
  it('Sonnet 5.6 refuses a forced tool: it’s asked in the instructions, and the mask goes with the edit', async () => {
    const a = await painted('Put a boat here', CLAUDE_CHAT)
    expect(a.status).toBe('done')
    expect(posts()[0]).not.toHaveProperty('tool_choice')
    expect(String(posts()[0].system)).toMatch(/painted a mask/)
    expect(made(a)).toHaveLength(1)
    expect(h!.fake.responses.bodies.filter((b) => b.path === '/v1/images/edits')).toHaveLength(1)
    expect(a.notices ?? []).not.toContain(NO_EDIT)
  })

  it('it only talks: the reply says no edit was made', async () => {
    const a = await painted('Just talk about it', CLAUDE_CHAT)
    expect(made(a)).toHaveLength(0)
    expect(a.notices).toContain(NO_EDIT)
  })

  const SKILL = 'load_skill {"name":"logos-and-icons"}'
  const EDIT = 'edit_image {"prompt":"A boat","image_ids":["img_1"]}'

  it('a skill read first, then the edit: no word that nothing was edited (review 1, 7)', async () => {
    const a = await painted(`Put a boat here\nfcall@0 ${SKILL}\nfcall@1 ${EDIT}`, CLAUDE_CHAT)
    expect(posts()).toHaveLength(3)
    expect(made(a)).toHaveLength(1)
    expect(a.notices ?? []).not.toContain(NO_EDIT)
  })

  it('an edit that waited for a skill and was never made: the reply says so, once', async () => {
    const a = await painted(`Put a boat here\nfcall@0 ${SKILL}\nfcall@0 ${EDIT}`, CLAUDE_CHAT)
    expect(posts()).toHaveLength(2)
    expect(made(a)).toHaveLength(0)
    expect(a.notices!.filter((n) => n === NO_EDIT)).toHaveLength(1)
  })

  it.each(['skip', 'cap'] as const)(
    'it read a skill, then its next step didn’t go (%s): the reply says so, once (review 2, 5)',
    async (how) => {
      const a = await painted(`Put a boat here\nfcall@0 ${SKILL}`, CLAUDE_CHAT, {
        // Right before the second step's gate: a limit that asks, or stops it.
        before: () => {
          const svc = h!.chat as unknown as { nextStep: (...x: unknown[]) => Promise<unknown> }
          const real = svc.nextStep.bind(h!.chat)
          svc.nextStep = (...x) => {
            if (how === 'cap') h!.settings.spending.dailyCap = { enabled: true, usd: 0.000_001 }
            else h!.settings.spending.askAboveUsd = 0.000_001
            return real(...x)
          }
        },
        after: async (sid) => {
          if (how === 'cap') return
          const card = async () => {
            const m = reply(await h!.messages(sid))
            const t = (m?.items ?? []).find((i) => i.type === 'tool' && i.name === 'next_step')
            return t?.status === 'waiting' ? { id: m.id, key: t.key } : undefined
          }
          await until('its Next step card', async () => !!(await card()), harnessChanged(h!))
          const { id, key } = (await card())!
          await h!.chat.confirm(sid, id, key, false)
        }
      })
      expect(posts()).toHaveLength(1)
      expect(a.status).toBe('done')
      expect(made(a)).toHaveLength(0)
      expect(a.notices!.filter((n) => n === NO_EDIT)).toHaveLength(1)
    }
  )

  it('Haiku 5.5 takes a forced tool, once', async () => {
    const a = await painted('Put a boat here', CLAUDE_HAIKU)
    expect(made(a)).toHaveLength(1)
    expect(posts()[0].tool_choice).toEqual({ type: 'tool', name: 'edit_image' })
    expect(posts()[1]).not.toHaveProperty('tool_choice')
  })
})

describe('Animate SVG', () => {
  it('Claude writes it: its worst case is in the estimate, one new SVG, counted once', async () => {
    h = await chatHarness(
      'claude-animate',
      { spending: { askAboveUsd: 100 } },
      {
        anthropic: true,
        tools: mediaTools({
          ffmpeg: () => ({ status: () => ({ state: 'none' }) }),
          checkSvg: drawsFine
        } as unknown as MediaToolDeps)
      }
    )
    const s = h.chat.createSession()
    const d = h.draft('Make it spin', { chatModel: CLAUDE_CHAT, animate: { sourceId: null } })
    const est = await h.chat.estimate(s.id, d)
    // 100,000 output tokens at Sonnet 5.6's $10 a million, and its input.
    expect(est.animate?.worstUsd).toBeGreaterThanOrEqual(1)
    await h.chat.send(s.id, d)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(posts()[0].max_tokens).toBe(ANIMATE_OUTPUT_TOKENS)
    expect((posts()[0].tools as { name: string }[]).map((t) => t.name)).toContain('animate_svg')
    const svgs = h.db.assets.list().filter((x) => x.mime === 'image/svg+xml')
    expect(svgs).toHaveLength(1)
    expect(svgs[0].imageRef).toMatchObject(CLAUDE_CHAT)
    expect(posts()).toHaveLength(2)
  })

  it('the gate asks on that worst case; a cheaper model is offered only when you have its key', async () => {
    h = await chatHarness(
      'claude-animate-ask',
      { spending: { askAboveUsd: 0.5 } },
      {
        anthropic: true,
        tools: mediaTools({
          ffmpeg: () => ({ status: () => ({ state: 'none' }) }),
          checkSvg: drawsFine
        } as unknown as MediaToolDeps)
      }
    )
    const s = h.chat.createSession()
    const d = h.draft('Spin', { chatModel: CLAUDE_CHAT, animate: { sourceId: null } })
    const est = await h.chat.estimate(s.id, d)
    expect(est.confirm?.reason).toBe('over-limit')
    // Among the Claude models only (others here are cheaper still): Haiku 5.5.
    const all = h.registry.catalog.bind(h.registry)
    h.registry.catalog = () => {
      const c = all()
      return { ...c, models: c.models.filter((m) => m.ref.provider === 'anthropic') }
    }
    const openai = { ...d, chatModel: OPENAI_CHAT }
    const withKey = await h.chat.estimate(s.id, openai)
    expect(withKey.animate?.cheaper?.ref).toEqual(CLAUDE_HAIKU)
    // One you hid, or one that's shut down, is never suggested (review 1, 9).
    h.settings.models.hidden = ['anthropic:claude-haiku-5-5']
    const hid = await h.chat.estimate(s.id, openai)
    expect(hid.animate?.cheaper?.ref).not.toEqual(CLAUDE_HAIKU)
    h.settings.models.hidden = []
    const listed = h.registry.catalog
    h.registry.catalog = () => {
      const c = listed()
      const gone = (m: (typeof c.models)[number]) =>
        m.ref.model === CLAUDE_HAIKU.model ? { ...m, shutdownDate: '2020-01-01' } : m
      return { ...c, models: c.models.map(gone) }
    }
    const shut = await h.chat.estimate(s.id, openai)
    expect(shut.animate?.cheaper?.ref).not.toEqual(CLAUDE_HAIKU)
    h.registry.catalog = listed
    h.anthropicKey.value = ''
    const without = await h.chat.estimate(s.id, openai)
    expect(without.animate).toBeDefined()
    expect(without.animate!.cheaper).toBeUndefined()
  })
})
