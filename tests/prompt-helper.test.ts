// Phase 14b: the prompt helper ("Write the prompt" in Direct mode), with the
// fake servers only (never a real API):
//  - a General-mode message with the helper's instructions (system →
//    project → helper → skills in use; no list, no tools), through the gate;
//  - a helper message never carries a mask or markup (General mode doesn't):
//    only a flag says Image 1 has one, for its words; the phone can't skip a
//    check with it;
//  - nothing goes to an image model from the helper;
//  - its estimate counts its images and every image in the chat;
//  - "Use in Direct": the Direct prompt is exactly your text, and the image
//    records that the helper wrote it (and whether you changed it);
//  - it works with OpenAI, Gemini and a custom endpoint.

import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { DEFAULT_PROVIDER_SPENDING } from '../src/shared/types'
import { helperInstructions, splitHelperReply } from '../src/shared/prompt-helper'
import { NO_LIST_LINE, SKILLS_LIST_HEAD } from '../src/main/skills/instructions'
import { SkillStore } from '../src/main/skills/store'
import { guardFetch } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { CompatClient } from '../src/main/providers/compat/client'
import { CompatProvider } from '../src/main/providers/compat/provider'
import { EndpointStore } from '../src/main/services/endpoints'
import { fixtureEndpoint, FIXTURE_ENDPOINT_ID } from '../src/main/fixtures/endpoint'
import { startFakeCompat, type FakeCompat } from '../tools/fake-compat/server'
import { chatHarness, GEMINI_CHAT, GEMINI_IMAGE, type ChatHarness } from './chat-harness'
import { maskPng, photo } from './edit-fixtures'
import { harnessChanged, until } from './until'

type Json = Record<string, unknown>

let h: ChatHarness | undefined
let fc: FakeCompat | undefined
const temps: string[] = []
afterEach(async () => {
  await h?.close()
  await fc?.close()
  h = undefined
  fc = undefined
  for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true })
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const imageCalls = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images'))
const instructionsOf = (body: Json): string => {
  const first = (body.input as Json[])[0]
  return first?.role === 'developer' ? String(first.content) : String(body.instructions ?? '')
}

async function withSkills(name: string, patch = {}): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), `${name}-skills-`))
  temps.push(dir)
  const off: string[] = []
  const s = new SkillStore({
    dataDir: dir,
    off: () => off,
    setOff: (next) => void off.splice(0, off.length, ...next)
  })
  await s.load()
  h = await chatHarness(name, patch, { skills: s })
}

const helper = (x: ChatHarness, text: string, patch: Parameters<ChatHarness['draft']>[1] = {}) =>
  x.draft(text, {
    mode: 'general',
    helper: true,
    imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' },
    image: { ...x.draft('x').image, quality: 'low', background: 'transparent', format: 'png' },
    ...patch
  })

describe('the helper’s texts', () => {
  it('says the settings and the images, and leaves out lines that don’t apply', () => {
    const t = helperInstructions({
      imageLabel: 'GPT-Image 2.6 Flare',
      size: '1024x1024',
      quality: 'low',
      background: 'transparent',
      format: 'png',
      extras: { complexity: 'high' },
      images: [{ role: 'reference', purpose: 'item', note: 'only the hat' }, { role: 'edit' }],
      layer: 'mask',
      skills: true
    })
    expect(t).toContain('to GPT-Image 2.6 Flare as its prompt')
    expect(t).toContain('- Operation: edit of Image 1, only inside the mask the user painted')
    expect(t).toContain(
      '- Size: 1024x1024 · Quality: low · Complexity: high · Background: transparent · Format: png'
    )
    expect(t).toContain('  Image 1: the image to edit')
    expect(t).toContain('  Image 2: a reference for an item to copy — note: only the hat')
    expect(t).toContain('- Follow the skills in use below.')
    expect(t).toContain('- For an edit:')
    expect(t).toContain('- With several images:')
    expect(t).not.toContain('load_skill')
    expect(t).not.toContain('For a GIF')
    const plain = helperInstructions({ imageLabel: 'X', size: 'auto', images: [], skills: false })
    expect(plain).toContain('- Operation: new image')
    expect(plain).not.toContain('Follow the skills')
    expect(plain).not.toContain('Images attached')
  })

  it('splits off only a last "Settings:" line; nothing else is read', () => {
    expect(
      splitHelperReply('A frog sticker.\nSettings: Background → Transparent, Format → PNG')
    ).toEqual({
      prompt: 'A frog sticker.',
      settings: 'Background → Transparent, Format → PNG'
    })
    expect(splitHelperReply('  A frog.\n\nSettings: none of this\nmore text  ')).toEqual({
      prompt: 'A frog.\n\nSettings: none of this\nmore text'
    })
    expect(splitHelperReply('Just a prompt\r\n')).toEqual({ prompt: 'Just a prompt' })
  })
})

describe('Write the prompt', () => {
  it('is a General-mode message: system → project → helper → skills in use; no list, no tools, no image', async () => {
    await withSkills('helper-request', {
      chat: { ...DEFAULT_SETTINGS.chat, systemInstructions: 'SYSTEM RULES' }
    })
    const p = h!.chat.createProject('Cards')
    h!.chat.updateProject(p.id, { instructions: 'PROJECT RULES' })
    const s = h!.chat.createSession(p.id)
    await h!.chat.send(s.id, helper(h!, 'a frog sticker', { skills: ['exact-text'] }))
    const ms = await h!.idle(s.id)
    const a = reply(ms)
    expect(a.status).toBe('done')
    expect(a.helper).toBe(true)
    expect(ms.find((m) => m.role === 'user')!.helper).toBe(true)
    const body = posts(h!)[0]
    const ins = instructionsOf(body)
    const at = (x: string) => ins.indexOf(x)
    expect(at('SYSTEM RULES')).toBe(0)
    expect(at('PROJECT RULES')).toBeGreaterThan(0)
    expect(at('You write one image prompt')).toBeGreaterThan(at('PROJECT RULES'))
    // Auto-included (Background → Transparent) first, then pinned.
    expect(at('Skill: transparent-cutouts')).toBeGreaterThan(at('You write one image prompt'))
    expect(at('Skill: exact-text')).toBeGreaterThan(at('Skill: transparent-cutouts'))
    expect(ins).not.toContain(SKILLS_LIST_HEAD)
    expect(ins).toContain(NO_LIST_LINE)
    expect(body.tools ?? []).toEqual([])
    expect(imageCalls(h!)).toEqual([])
    // What was sent for the reply records the skills in use.
    expect(a.sent?.skills.map((k) => `${k.how}:${k.name}`)).toEqual([
      'auto:transparent-cutouts',
      'pinned:exact-text'
    ])
  })

  it('goes through the gate (asks over your limit; from the phone only the PC can OK it)', async () => {
    h = await chatHarness('helper-gate', { spending: { askAboveUsd: 0 } })
    const s = h.chat.createSession()
    await h.chat.send(s.id, helper(h, 'a frog'), 'phone')
    await until(
      "(await h!.messages(s.id)).find((m) => m.status === 'waiting').toBeTruthy()",
      async () =>
        expect((await h!.messages(s.id)).find((m) => m.status === 'waiting')).toBeTruthy(),
      harnessChanged(h!)
    )
    const waiting = (await h.messages(s.id)).find((m) => m.status === 'waiting')!
    expect(waiting.confirm?.pcOnly).toBe(true)
    expect(posts(h)).toEqual([])
  })

  it('never carries a mask (General mode doesn’t): only its words say Image 1 has one', async () => {
    h = await chatHarness('helper-mask')
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(64, 48), 'p.png')).asset
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    const att = [{ assetId: up.id, role: 'edit' as const, maskId: mask.id }]
    // A General message with a mask or markup is refused, the helper's too (from the phone too).
    for (const origin of [undefined, 'phone'] as const) {
      await expect(
        h.chat.send(s.id, h.draft('hi', { mode: 'general', attachments: att }), origin)
      ).rejects.toThrow(/needs Chat or Direct mode/)
      await expect(
        h.chat.send(s.id, helper(h, 'hi', { attachments: att }), origin)
      ).rejects.toThrow(/needs Chat or Direct mode/)
    }
    // The flag alone is only the helper's.
    await expect(
      h.chat.send(s.id, h.draft('hi', { mode: 'general', helperLayer: 'mask' }))
    ).rejects.toThrow(/prompt helper/)
    // The helper flag can't turn another mode into a helper message.
    await expect(
      h.chat.send(s.id, h.draft('hi', { mode: 'chat', helper: true, attachments: att }), 'phone')
    ).rejects.toThrow(/General-mode/)
    await expect(
      h.chat.send(s.id, h.draft('hi', { mode: 'direct', helper: true }), 'phone')
    ).rejects.toThrow(/General-mode/)
    await expect(h.chat.send(s.id, helper(h, 'hi', { files: [up.id] }), 'phone')).rejects.toThrow(
      /words and images only/
    )
    // The helper: the image, and a flag saying it has a mask (its words only).
    const plain = [{ assetId: up.id, role: 'edit' as const }]
    await h.chat.send(
      s.id,
      helper(h, 'put a boat in the masked area', { attachments: plain, helperLayer: 'mask' })
    )
    const ms = await h.idle(s.id)
    expect(reply(ms).status).toBe('done')
    const user = ms.find((m) => m.role === 'user')!
    expect(user.attachments).toEqual(plain)
    expect(user.helperLayer).toBe('mask')
    const body = posts(h)[0]
    const json = JSON.stringify(body)
    const images = (body.input as Json[]).flatMap((i) =>
      Array.isArray(i.content)
        ? (i.content as Json[]).filter((c) => typeof c === 'object' && c.type === 'input_image')
        : []
    )
    expect(images).toHaveLength(1)
    expect(json).toContain('only inside the mask the user painted')
    expect(imageCalls(h)).toEqual([])
    expect(body.tools ?? []).toEqual([])
    // The mask's own file was never sent anywhere.
    const maskBytes = (await h.images.bytesOf(mask.id))!.bytes
    expect(json).not.toContain(Buffer.from(maskBytes).toString('base64').slice(0, 200))
  })

  it('the estimate counts its instructions, its images and every image in the chat', async () => {
    h = await chatHarness('helper-estimate')
    const s = h.chat.createSession()
    const tokens = (e: Awaited<ReturnType<ChatHarness['chat']['estimate']>>) =>
      e.cost.lines.filter((l) => /input/.test(l.unit)).reduce((n, l) => n + l.quantity, 0)
    const both = async () => ({
      general: tokens(await h!.chat.estimate(s.id, h!.draft('a frog', { mode: 'general' }))),
      helper: tokens(await h!.chat.estimate(s.id, helper(h!, 'a frog')))
    })
    const sendImage = async (i: number) => {
      const up = (await h!.uploads.add(photo(32, 32, { seed: 20 + i }), `${i}.png`)).asset
      await h!.chat.send(
        s.id,
        h!.draft('look', { mode: 'general', attachments: [{ assetId: up.id, role: 'reference' }] })
      )
      await h!.idle(s.id)
    }
    for (let i = 0; i < 3; i++) await sendImage(i)
    const three = await both()
    // The helper's instructions are counted.
    expect(three.helper).toBeGreaterThan(three.general + 300)
    for (let i = 3; i < 6; i++) await sendImage(i)
    const six = await both()
    // An ordinary estimate counts at most three images in the chat; the
    // helper's counts every one (its whole chat goes with it).
    const generalGrew = six.general - three.general
    const helperGrew = six.helper - three.helper
    expect(helperGrew).toBeGreaterThan(generalGrew + 100)
    // And this message's own images.
    const up = (await h.uploads.add(photo(32, 32, { seed: 99 }), 'x.png')).asset
    const withImage = tokens(
      await h.chat.estimate(
        s.id,
        helper(h, 'a frog', { attachments: [{ assetId: up.id, role: 'reference' }] })
      )
    )
    expect(withImage).toBeGreaterThan(six.helper + 50)
  })

  it('Use in Direct: exactly your text goes, and the image records the helper (edited or not)', async () => {
    h = await chatHarness('helper-use')
    const s = h.chat.createSession()
    await h.chat.send(s.id, helper(h, 'a frog sticker'))
    let ms = await h.idle(s.id)
    const a = reply(ms)
    const prompt = splitHelperReply(a.text).prompt
    const direct = (text: string) =>
      h!.draft(text, {
        mode: 'direct',
        imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' },
        promptBy: a.id
      })
    await h.chat.send(s.id, direct(prompt))
    ms = await h.idle(s.id)
    const gens = () => h!.fake.responses.bodies.filter((b) => b.path === '/v1/images/generations')
    expect(gens()[0].body.prompt).toBe(prompt)
    const img = (m: Message) =>
      h!.db.assets.get((m.items!.find((i) => i.type === 'image') as { assetId: string }).assetId)!
    expect(img(reply(ms)).sent?.helper).toEqual({
      messageId: a.id,
      chatModel: a.replyTo && ms.find((m) => m.id === a.replyTo)!.send!.chatModel,
      edited: false
    })
    // Changed before Send: recorded as edited; still exactly your words.
    await h.chat.send(s.id, direct(`  ${prompt} at night  `))
    ms = await h.idle(s.id)
    expect(gens()[1].body.prompt).toBe(`${prompt} at night`)
    expect(img(reply(ms)).sent?.helper?.edited).toBe(true)
    // Not a helper reply (or not Direct): nothing is recorded, or it's refused.
    const user = ms.find((m) => m.role === 'user' && !m.helper)!
    await h.chat.send(s.id, h.draft('a cat', { mode: 'direct', promptBy: user.id }))
    ms = await h.idle(s.id)
    expect(ms.filter((m) => m.role === 'user').at(-1)!.promptBy).toBeUndefined()
    await expect(
      h.chat.send(s.id, h.draft('a cat', { mode: 'chat', promptBy: a.id }))
    ).rejects.toThrow(/Direct mode/)
  })

  it('works with a Gemini chat model (nothing goes to the image model)', async () => {
    h = await chatHarness('helper-gemini')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      helper(h, 'a frog sticker', { chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE })
    )
    const ms = await h.idle(s.id)
    expect(reply(ms).status).toBe('done')
    expect(reply(ms).helper).toBe(true)
    const bodies = h.gemini.bodies
    expect(bodies).toHaveLength(1)
    expect(bodies[0].model).toBe(GEMINI_CHAT.model)
    expect(bodies[0].tools ?? []).toEqual([])
    expect(JSON.stringify(bodies[0])).toContain('You write one image prompt')
  })

  it('works with a custom endpoint’s chat model (no tools, nothing to its image model)', async () => {
    h = await chatHarness('helper-compat', {
      spending: {
        providers: {
          [FIXTURE_ENDPOINT_ID]: {
            ...DEFAULT_PROVIDER_SPENDING,
            credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, monthlyUsd: 1_000_000 }
          }
        }
      }
    })
    fc = await startFakeCompat()
    const store = new EndpointStore(join(h.dataDir, 'endpoints.json'), [h.dataDir], true)
    await store.load()
    await store.seedFixture(fixtureEndpoint(fc.base))
    const guarded = guardFetch(fetch, () => h!.policy)
    h.policy.userBases = () => store.bases()
    const e = store.get(FIXTURE_ENDPOINT_ID)!
    h.registry.add(
      new CompatProvider({
        endpoint: () => store.get(FIXTURE_ENDPOINT_ID)!,
        client: new CompatClient({
          base: e.base,
          name: () => e.name,
          fetcher: createFetcher(guarded),
          streamFetcher: createStreamFetcher(guarded),
          getKey: async () => 'fake-compat-ok-0123456789',
          keyOptional: true
        }),
        keySaved: () => true,
        live: () => store.live(FIXTURE_ENDPOINT_ID),
        grants: h.grants
      })
    )
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      helper(h, 'a frog sticker', {
        chatModel: { provider: FIXTURE_ENDPOINT_ID, model: 'fake-chat-mini' },
        imageModel: { provider: FIXTURE_ENDPOINT_ID, model: 'fake-image-1' }
      })
    )
    const ms = await h.idle(s.id)
    expect(reply(ms).status).toBe('done')
    const calls = fc.calls.filter((c) => c.method === 'POST')
    expect(calls.map((c) => c.path)).toEqual(['/v1/chat/completions'])
    expect(calls[0].body?.tools).toBeUndefined()
    expect(JSON.stringify(calls[0].body)).toContain('You write one image prompt')
  })
})
