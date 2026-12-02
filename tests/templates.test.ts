// Phase 14b: template presets (a fixed image as "Edit this one" with a saved
// mask), with the fake servers only (never a real API). Everything goes
// through the existing masked-edit path; a mask that doesn't fit is never
// sent; never two images to edit.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { BACKUP_ITEMS } from '../src/main/services/backup'
import { chatHarness, type ChatHarness } from './chat-harness'
import { maskPng, photo } from './edit-fixtures'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const edits = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/images/edits')

describe('template presets', () => {
  it('keeps one template, first, with a mask painted on that image only', async () => {
    h = await chatHarness('templates-save')
    const frame = (await h.uploads.add(photo(64, 48, { seed: 1 }), 'frame.png')).asset
    const other = (await h.uploads.add(photo(64, 48, { seed: 2 }), 'other.png')).asset
    const mask = await h.uploads.saveLayer('mask', frame.id, maskPng(64, 48))
    const otherMask = await h.uploads.saveLayer('mask', other.id, maskPng(64, 48))
    const p = h.chat.savePreset({
      name: 'Base front',
      projectId: null,
      text: 'Paint only the masked art window.',
      position: 'after',
      references: [
        { assetId: other.id, role: 'edit', maskId: frame.id, purpose: 'style' },
        { assetId: frame.id, role: 'edit', maskId: mask.id }
      ]
    })
    // The first "edit" one is the template; its "mask" isn't a mask of it, so it's dropped.
    expect(p.references).toEqual([{ assetId: other.id, role: 'edit' }, { assetId: frame.id }])
    const q = h.chat.savePreset({
      name: 'Base front 2',
      projectId: null,
      text: 'x',
      position: 'after',
      references: [
        { assetId: other.id, maskId: otherMask.id, purpose: 'layout' },
        { assetId: frame.id, role: 'edit', maskId: mask.id, note: ' window ' }
      ]
    })
    // The template goes first with its mask; a reference never keeps a mask.
    expect(q.references).toEqual([
      { assetId: frame.id, role: 'edit', maskId: mask.id, note: 'window' },
      { assetId: other.id, purpose: 'layout' }
    ])
  })

  it('a template is sent through the masked-edit path; a mask that doesn’t fit is never sent', async () => {
    h = await chatHarness('templates-send')
    const s = h.chat.createSession()
    const frame = (await h.uploads.add(photo(64, 48, { seed: 3 }), 'frame.png')).asset
    const mask = await h.uploads.saveLayer('mask', frame.id, maskPng(64, 48))
    // A replaced, different-sized template with the old mask: refused, nothing sent.
    const bigger = (await h.uploads.add(photo(96, 64, { seed: 4 }), 'bigger.png')).asset
    await expect(
      h.chat.send(
        s.id,
        h.draft('a gecko in the window', {
          mode: 'direct',
          attachments: [{ assetId: bigger.id, role: 'edit', maskId: mask.id }]
        })
      )
    ).rejects.toThrow(/paint it again/)
    expect(edits(h)).toEqual([])
    // As a preset puts it in the tray: the template first, as the image to edit, with its mask.
    await h.chat.send(
      s.id,
      h.draft('a gecko in the window', {
        mode: 'direct',
        attachments: [
          { assetId: frame.id, role: 'edit', maskId: mask.id },
          { assetId: bigger.id, role: 'reference', purpose: 'subject' }
        ]
      })
    )
    const ms = await h.idle(s.id)
    expect(reply(ms).status).toBe('done')
    const body = edits(h)[0].body as { prompt: string; edit: { mask?: unknown; images: unknown[] } }
    expect(body.prompt).toBe('a gecko in the window')
    expect(body.edit.mask).toBeTruthy()
    expect(body.edit.images).toHaveLength(2)
    const img = reply(ms).items!.find((i) => i.type === 'image') as { assetId: string }
    expect(h.db.assets.get(img.assetId)!.lineage).toMatchObject({
      kind: 'mask',
      parentId: frame.id,
      maskId: mask.id
    })
  })

  it('backups hold presets (db), uploads and mask layers', () => {
    for (const part of ['db', 'uploads', 'layers'])
      expect(BACKUP_ITEMS as readonly string[]).toContain(part)
  })
})
