// Phase 14b: style presets that attach reference images (with their use and
// note) and pin skills, with the fake servers only (never a real API).

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { checkPresetInput } from '../src/main/chat/validate'
import { chatHarness, type ChatHarness } from './chat-harness'
import { photo } from './edit-fixtures'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!

describe('presets with images and skills', () => {
  it('keeps each image once, only ones in the app, with a cleaned use and note', async () => {
    h = await chatHarness('preset-images')
    const a = (await h.uploads.add(photo(32, 32, { seed: 1 }), 'a.png')).asset
    const b = (await h.uploads.add(photo(32, 32, { seed: 2 }), 'b.png')).asset
    const p = h.chat.savePreset({
      name: 'Kit',
      projectId: null,
      text: '',
      position: 'after',
      options: { skills: ['exact-text'] },
      references: [
        { assetId: a.id, purpose: 'item', note: ' only\u0000 the hat ' },
        { assetId: a.id, purpose: 'style' },
        { assetId: 'not-in-the-app' },
        { assetId: b.id }
      ]
    })
    expect(p.references).toEqual([
      { assetId: a.id, purpose: 'item', note: 'only the hat' },
      { assetId: b.id }
    ])
    expect(p.options?.skills).toEqual(['exact-text'])
    // Images alone make a preset; nothing at all doesn't.
    expect(
      h.chat.savePreset({
        name: 'Images only',
        projectId: null,
        text: '',
        position: 'after',
        references: [{ assetId: b.id }]
      }).references
    ).toEqual([{ assetId: b.id }])
    expect(() =>
      h!.chat.savePreset({ name: 'Empty', projectId: null, text: '', position: 'after' })
    ).toThrow(/text, options or images/)
    // An old preset (no images, no skills) is unchanged.
    const old = h.chat.savePreset({ name: 'Old', projectId: null, text: 'x', position: 'after' })
    expect(old.references).toBeUndefined()
    expect(old.options).toBeUndefined()
  })

  it('checks what the window sends: at most 16 images, known uses only', () => {
    const base = { name: 'P', projectId: null, text: 'x', position: 'after' }
    expect(() =>
      checkPresetInput({
        ...base,
        references: Array.from({ length: 17 }, (_, i) => ({ assetId: `a${i}` }))
      })
    ).toThrow(/Invalid preset/)
    expect(() =>
      checkPresetInput({ ...base, references: [{ assetId: 'a', purpose: 'evil' }] })
    ).toThrow(/Invalid preset/)
    expect(() =>
      checkPresetInput({ ...base, references: [{ assetId: 'a', purpose: 'layout', note: 'n' }] })
    ).not.toThrow()
  })

  it('What was sent records the preset a message was sent with', async () => {
    h = await chatHarness('preset-sent')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a red fox', { mode: 'direct', preset: { id: 'pr-1', name: 'Kit' } })
    )
    const ms = await h.idle(s.id)
    const img = reply(ms).items!.find((i) => i.type === 'image') as { assetId: string }
    expect(h.db.assets.get(img.assetId)!.sent?.preset).toEqual({ id: 'pr-1', name: 'Kit' })
  })
})
