// Phase 14b: image uses and notes ("roles"), with the fake servers only
// (never a real API): kept safely, numbered in the order sent, given to the
// chat model in Chat mode, and in Direct mode reaching the prompt only
// through the block you add to your text yourself.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import {
  cleanNote,
  imageNotesBlock,
  inputOrder,
  NOTE_MAX,
  withRole,
  type MessageAttachment
} from '../src/shared/edits'
import { sentRefs } from '../src/shared/sent'
import { checkDraft, checkProjectPatch } from '../src/main/chat/validate'
import { chatHarness, type ChatHarness } from './chat-harness'
import { photo } from './edit-fixtures'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!

describe('uses and notes: the rules', () => {
  it('a note is one line, without control characters, at most 200 characters', () => {
    expect(cleanNote('  copy\u0000 only\n\tthe   hat  ')).toBe('copy only the hat')
    expect(cleanNote('   ')).toBeUndefined()
    expect(cleanNote(undefined)).toBeUndefined()
    expect([...cleanNote('é'.repeat(300))!]).toHaveLength(NOTE_MAX)
  })

  it('a use is kept only on a reference; unknown uses are dropped', () => {
    expect(withRole({ role: 'edit', purpose: 'style', note: ' x ' })).toEqual({
      role: 'edit',
      note: 'x'
    })
    expect(withRole({ role: 'reference', purpose: 'style' })).toEqual({
      role: 'reference',
      purpose: 'style'
    })
    expect(withRole({ role: 'reference', purpose: 'nope' as never, note: '' })).toEqual({
      role: 'reference'
    })
  })

  it('numbers images in the order they are sent: the image to edit first', () => {
    const list: MessageAttachment[] = [
      { assetId: 'r1', role: 'reference', purpose: 'style' },
      { assetId: 'e1', role: 'edit' },
      { assetId: 'e2', role: 'edit' }
    ]
    expect(inputOrder(list).map((a) => `${a.assetId}:${a.role}`)).toEqual([
      'e1:edit',
      'e2:reference',
      'r1:reference'
    ])
  })

  it('the notes block says exactly what the tray shows, in order', () => {
    expect(
      imageNotesBlock([
        { role: 'reference', purpose: 'item', note: 'copy only the necklace and star' },
        { role: 'edit' },
        { role: 'reference' },
        { role: 'reference', purpose: 'style', note: 'Soft light!' }
      ])
    ).toBe(
      [
        'Image 1 is the image to edit.',
        'Image 2 is a reference for an item to copy: copy only the necklace and star.',
        'Image 3 is a reference.',
        'Image 4 is a reference for its style: Soft light!'
      ].join('\n')
    )
  })

  it('records only the images with a use or a note, with their numbers', () => {
    expect(
      sentRefs([
        { assetId: 'b', role: 'reference', purpose: 'colours' },
        { assetId: 'a', role: 'edit', purpose: 'style' },
        { assetId: 'c', role: 'reference' }
      ])
    ).toEqual([{ assetId: 'b', n: 2, purpose: 'colours' }])
  })

  it('checks what the window (or the phone) sends', () => {
    const base = {
      mode: 'direct',
      chatModel: { provider: 'openai', model: 'gpt-6.2-sol' },
      imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' },
      videoModel: null,
      image: {
        size: '1024x1024',
        quality: 'low',
        count: 1,
        format: 'png',
        background: 'auto',
        partialImages: 0,
        extras: {}
      },
      reasoningEffort: 'default',
      stream: false,
      text: 'hi'
    }
    expect(() =>
      checkDraft({
        ...base,
        attachments: [{ assetId: 'a1', role: 'reference', purpose: 'style', note: 'x' }]
      })
    ).not.toThrow()
    expect(() =>
      checkDraft({
        ...base,
        attachments: [{ assetId: 'a1', role: 'reference', purpose: 'rm -rf' }]
      })
    ).toThrow(/Invalid message/)
    expect(() =>
      checkProjectPatch({
        references: [{ assetId: 'a1', use: 'always', purpose: 'layout', note: 'pose' }]
      })
    ).not.toThrow()
    expect(() =>
      checkProjectPatch({ references: [{ assetId: 'a1', use: 'always', note: 'x'.repeat(2000) }] })
    ).toThrow(/Invalid project/)
  })
})

describe('uses and notes in requests', () => {
  it('Chat mode: the chat model is told each image’s number, use and note, in order', async () => {
    h = await chatHarness('roles-chat')
    const s = h.chat.createSession()
    const a = (await h.uploads.add(photo(64, 48), 'a.png')).asset
    const b = (await h.uploads.add(photo(48, 64), 'b.png')).asset
    await h.chat.send(
      s.id,
      h.draft('put the hat from Image 2 on the dog', {
        attachments: [
          { assetId: b.id, role: 'reference', purpose: 'item', note: 'only the\u0007 hat' },
          { assetId: a.id, role: 'edit' }
        ]
      })
    )
    const ms = await h.idle(s.id)
    expect(reply(ms).status).toBe('done')
    // Kept cleaned, in send order.
    const user = ms.find((m) => m.role === 'user')!
    expect(user.attachments).toEqual([
      { assetId: a.id, role: 'edit' },
      { assetId: b.id, role: 'reference', purpose: 'item', note: 'only the hat' }
    ])
    const body = h.fake.responses.bodies.filter((x) => x.path === '/v1/responses')[0].body
    const input = body.input as { role?: string; content?: { type: string; text?: string }[] }[]
    const text = [...input]
      .reverse()
      .find((i) => i.role === 'user')!
      .content!.find((c) => c.type === 'input_text')!.text
    expect(text).toContain(
      '[Attached: Image 1 = img_1 (the image to edit), Image 2 = img_2 (a reference for an item to copy; note: "only the hat")]'
    )
  })

  it('Direct mode: uses and notes never reach the prompt unless they are in your text', async () => {
    h = await chatHarness('roles-direct')
    const s = h.chat.createSession()
    const a = (await h.uploads.add(photo(64, 48), 'a.png')).asset
    const b = (await h.uploads.add(photo(64, 48, { seed: 7 }), 'b.png')).asset
    const attachments: MessageAttachment[] = [
      { assetId: a.id, role: 'edit' },
      { assetId: b.id, role: 'reference', purpose: 'style', note: 'soft light' }
    ]
    await h.chat.send(s.id, h.draft('  make it night  ', { mode: 'direct', attachments }))
    const ms = await h.idle(s.id)
    expect(reply(ms).status).toBe('done')
    const edits = () => h!.fake.responses.bodies.filter((x) => x.path === '/v1/images/edits')
    expect(edits()[0].body.prompt).toBe('make it night')
    // What was sent records the uses and notes you gave.
    const img = reply(ms).items!.find((i) => i.type === 'image')!
    const asset = h.db.assets.get((img as { assetId: string }).assetId)!
    expect(asset.sent?.refs).toEqual([
      { assetId: b.id, n: 2, purpose: 'style', note: 'soft light' }
    ])
    // With the block you added, exactly your text (block included) goes.
    const typed = `make it night\n\n${imageNotesBlock(attachments)}`
    await h.chat.send(s.id, h.draft(typed, { mode: 'direct', attachments }))
    await h.idle(s.id)
    expect(edits()[1].body.prompt).toBe(typed)
  })

  it('a project’s reference keeps its use and a cleaned note; old ones still load', async () => {
    h = await chatHarness('roles-project')
    const a = (await h.uploads.add(photo(64, 48), 'a.png')).asset
    const b = (await h.uploads.add(photo(64, 48, { seed: 7 }), 'b.png')).asset
    const p = h.chat.createProject('Cards')
    const next = h.chat.updateProject(p.id, {
      references: [
        { assetId: a.id, use: 'always', purpose: 'layout', note: ' frame\u0000 pose ' },
        { assetId: b.id, use: 'available' }
      ]
    })
    expect(next.references).toEqual([
      { assetId: a.id, use: 'always', purpose: 'layout', note: 'frame pose' },
      { assetId: b.id, use: 'available' }
    ])
  })
})
