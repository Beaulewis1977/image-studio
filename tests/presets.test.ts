// Style presets (Phase 5): where the text goes, what a preset must have,
// the message recording the preset it was sent with, and the Trash (a preset
// alone, or with its project). The fake OpenAI server only.

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { withPreset } from '../src/shared/chat'
import { checkDraft, checkPresetInput } from '../src/main/chat/validate'
import { TrashService } from '../src/main/services/trash'
import { chatHarness, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

describe('a preset’s text', () => {
  it('goes before or after your words, on its own paragraph; empty parts are left out', () => {
    expect(withPreset('a red fox', { text: 'pixel art', position: 'after' })).toBe(
      'a red fox\n\npixel art'
    )
    expect(withPreset('a red fox', { text: ' pixel art ', position: 'before' })).toBe(
      'pixel art\n\na red fox'
    )
    expect(withPreset('a red fox', { text: '  ', position: 'before' })).toBe('a red fox')
    expect(withPreset('', { text: 'pixel art', position: 'after' })).toBe('pixel art')
    expect(withPreset(' x ', null)).toBe('x')
  })
  it('the window’s input is checked (unknown fields refused; a draft carries the preset’s id and name)', () => {
    expect(() =>
      checkPresetInput({ name: 'x', projectId: null, text: 't', position: 'middle' })
    ).toThrow()
    expect(() =>
      checkPresetInput({ name: 'x', projectId: null, text: 't', position: 'after', path: 'x' })
    ).toThrow()
    const d = checkDraft({
      mode: 'chat',
      chatModel: { provider: 'openai', model: 'gpt-6.2-sol' },
      imageModel: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
      videoModel: null,
      image: {
        size: 'auto',
        quality: 'auto',
        count: 1,
        format: 'png',
        background: 'auto',
        partialImages: 0,
        extras: {}
      },
      reasoningEffort: 'default',
      stream: false,
      text: 'hi',
      preset: { id: 'pr1', name: 'Product photo' }
    })
    expect(d.preset).toEqual({ id: 'pr1', name: 'Product photo' })
  })
})

describe('presets in the chat service', () => {
  it('make, change; a name and a text or options needed; a project’s preset needs its project', async () => {
    h = await chatHarness('presets-crud')
    const p = h.chat.savePreset({
      name: ' Product   photo ',
      projectId: null,
      text: 'studio light',
      position: 'after'
    })
    expect(p).toMatchObject({ name: 'Product photo', projectId: null, text: 'studio light' })
    const q = h.chat.savePreset({
      id: p.id,
      name: 'Product',
      projectId: null,
      text: 'white bg',
      position: 'before'
    })
    expect(q).toMatchObject({
      id: p.id,
      order: p.order,
      createdAt: p.createdAt,
      position: 'before'
    })
    expect(() =>
      h!.chat.savePreset({ name: ' ', projectId: null, text: 'x', position: 'after' })
    ).toThrow(/name/)
    expect(() =>
      h!.chat.savePreset({ name: 'x', projectId: null, text: ' ', position: 'after' })
    ).toThrow(/text, options or images/)
    expect(
      h.chat.savePreset({
        name: 'Low',
        projectId: null,
        text: '',
        position: 'after',
        options: { mode: 'direct' }
      }).options
    ).toEqual({ mode: 'direct' })
    expect(() =>
      h!.chat.savePreset({ name: 'x', projectId: 'nope', text: 'x', position: 'after' })
    ).toThrow(/project/)
    expect(() =>
      h!.chat.savePreset({ id: 'nope', name: 'x', projectId: null, text: 'x', position: 'after' })
    ).toThrow(/no longer/)
  })

  it('a message records the preset it was sent with; its text is in the message (what was sent)', async () => {
    h = await chatHarness('presets-message')
    const s = h.chat.createSession()
    const text = withPreset('a red fox', { text: 'pixel art', position: 'after' })
    await h.chat.send(s.id, h.draft(text, { preset: { id: 'pr1', name: 'Pixel art' } }))
    const ms = await h.idle(s.id)
    const user = ms.find((m) => m.role === 'user')!
    expect(user.text).toBe('a red fox\n\npixel art')
    expect(user.preset).toEqual({ id: 'pr1', name: 'Pixel art' })
    const sent = JSON.stringify(h.fake.responses.bodies[0].body)
    expect(sent).toContain('pixel art')
  })

  it('a preset in the Trash comes back; one whose project is gone comes back for every chat', async () => {
    h = await chatHarness('presets-trash')
    const proj = h.chat.createProject('Brand')
    const p = h.chat.savePreset({
      name: 'Brand style',
      projectId: proj.id,
      text: 'green',
      position: 'after'
    })
    const trash = new TrashService({
      path: join(h.dataDir, 'trash.json'),
      roots: () => [h!.dataDir, h!.library],
      db: h.db,
      libraryDir: () => h!.library
    })
    await trash.load()
    const item = await trash.trash('preset', p.id)
    expect(item.label).toBe('Preset “Brand style”')
    expect(h.db.presets.get(p.id)).toBeUndefined()
    await trash.trash('project', proj.id)
    await trash.restore([item.id])
    expect(h.db.presets.get(p.id)).toMatchObject({ name: 'Brand style', projectId: null })
  })
})
