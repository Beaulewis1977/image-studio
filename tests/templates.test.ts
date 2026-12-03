// Phase 14c: template presets (a fixed image as "Edit this one" with a saved
// mask), with the fake servers only (never a real API). From commit ab1a0fd,
// redesigned after the 14b review: the template is its own field, a save
// never drops it (or the mask, references or skills), the mask must be one
// painted on the template or the copy that goes, and everything is sent
// through the existing masked-edit path (a mask that doesn't fit the file
// that goes is never sent; the template's file is only read).

import { afterEach, describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import type { Message } from '../src/shared/chat'
import { BACKUP_ITEMS } from '../src/main/services/backup'
import { checkPresetInput } from '../src/main/chat/validate'
import { chatHarness, type ChatHarness } from './chat-harness'
import { jpegHeader, maskPng, photo } from './edit-fixtures'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const edits = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/images/edits')
const base = { projectId: null, text: 'Paint only the art window.', position: 'after' as const }

describe('saving a template', () => {
  it('keeps the template, its mask and a clean note; a stored reference of it stays, with its use and note', async () => {
    h = await chatHarness('templates-save')
    const frame = (await h.uploads.add(photo(64, 48, { seed: 1 }), 'frame.png')).asset
    const mask = await h.uploads.saveLayer('mask', frame.id, maskPng(64, 48))
    const p = h.chat.savePreset({
      ...base,
      name: 'Base front',
      references: [{ assetId: frame.id, purpose: 'layout', note: 'the frame' }],
      template: { assetId: frame.id, maskId: mask.id, note: ' window ' }
    })
    expect(p.template).toEqual({ assetId: frame.id, maskId: mask.id, note: 'window' })
    // Never deleted by being the template (the tray leaves it out while the template is used).
    expect(p.references).toEqual([{ assetId: frame.id, purpose: 'layout', note: 'the frame' }])
    // Taking the template away later: the reference is still there, as it was.
    const q = h.chat.savePreset({ ...base, id: p.id, name: 'Base front', template: null })
    expect(q.references).toEqual([{ assetId: frame.id, purpose: 'layout', note: 'the frame' }])
  })

  it('refuses a mask painted on another image, a layer as the template, and a copy of something else', async () => {
    h = await chatHarness('templates-refuse')
    const frame = (await h.uploads.add(photo(64, 48, { seed: 1 }), 'frame.png')).asset
    const other = (await h.uploads.add(photo(64, 48, { seed: 2 }), 'other.png')).asset
    const otherMask = await h.uploads.saveLayer('mask', other.id, maskPng(64, 48))
    const otherCopy = (await h.uploads.addCopy(other.id, photo(64, 48, { seed: 2 }), ['png'])).asset
    const save = (template: Record<string, string>) =>
      h!.chat.savePreset({ ...base, name: 'x', template: template as never })
    expect(() => save({ assetId: frame.id, maskId: otherMask.id })).toThrow(/paint it again/)
    expect(() => save({ assetId: otherMask.id })).toThrow(/isn’t in the app/)
    expect(() => save({ assetId: frame.id, sendAssetId: otherCopy.id })).toThrow(/copy/)
    expect(() => save({ assetId: 'no-such-image' })).toThrow(/isn’t in the app/)
  })

  it('a save never drops the template, mask, references or skills it didn’t change', async () => {
    h = await chatHarness('templates-keep')
    const frame = (await h.uploads.add(photo(64, 48, { seed: 1 }), 'frame.png')).asset
    const ref = (await h.uploads.add(photo(64, 48, { seed: 2 }), 'ref.png')).asset
    const mask = await h.uploads.saveLayer('mask', frame.id, maskPng(64, 48))
    const p = h.chat.savePreset({
      ...base,
      name: 'Card',
      options: { skills: ['precise-edits'] },
      references: [{ assetId: ref.id, purpose: 'style' }],
      template: { assetId: frame.id, maskId: mask.id }
    })
    // An older caller's save (no template field), a rename, the skills only, the references only.
    const again = (patch: Record<string, unknown>) =>
      h!.chat.savePreset(checkPresetInput({ id: p.id, ...base, name: 'Card', ...patch }))
    for (const patch of [
      {},
      { name: 'Card 2' },
      { options: { skills: ['print-and-merch'] } },
      { references: [{ assetId: ref.id, purpose: 'layout' }] }
    ]) {
      const q = again(patch)
      expect(q.template).toEqual({ assetId: frame.id, maskId: mask.id })
      expect(q.references?.length).toBe(1)
      expect(q.options?.skills?.length).toBe(1)
    }
    // The template's image in the Trash: a save keeps it (the preset says "image missing").
    h.db.assets.remove(frame.id)
    expect(again({}).template).toEqual({ assetId: frame.id, maskId: mask.id })
    // Only null removes it.
    expect(again({ template: null }).template).toBeUndefined()
    expect(h.db.presets.get(p.id)!.template).toBeUndefined()
  })
})

describe('sending a template', () => {
  it('goes through the masked-edit path; a mask that doesn’t fit is never sent', async () => {
    h = await chatHarness('templates-send')
    const s = h.chat.createSession()
    const frameBytes = photo(64, 48, { seed: 3 })
    const frame = (await h.uploads.add(frameBytes, 'frame.png')).asset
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
      sentIds: [frame.id, bigger.id],
      maskId: mask.id
    })
    // The template's file is only read.
    expect((await readFile(frame.path)).equals(frameBytes)).toBe(true)
  })

  it('a JPEG template goes as its PNG copy, and its mask matches that exact file', async () => {
    h = await chatHarness('templates-copy')
    const s = h.chat.createSession()
    const jpeg = (await h.uploads.add(jpegHeader(), 'frame.jpg')).asset
    const mask = await h.uploads.saveLayer('mask', jpeg.id, maskPng(40, 30))
    const copy = (await h.uploads.addCopy(jpeg.id, photo(40, 30, { seed: 5 }), ['png'])).asset
    const p = h.chat.savePreset({
      ...base,
      name: 'JPEG card',
      template: { assetId: jpeg.id, sendAssetId: copy.id, maskId: mask.id }
    })
    expect(p.template).toEqual({ assetId: jpeg.id, sendAssetId: copy.id, maskId: mask.id })
    await h.chat.send(
      s.id,
      h.draft('a gecko in the window', {
        mode: 'direct',
        attachments: [{ assetId: jpeg.id, role: 'edit', sendAssetId: copy.id, maskId: mask.id }]
      })
    )
    const ms = await h.idle(s.id)
    expect(reply(ms).status).toBe('done')
    const img = reply(ms).items!.find((i) => i.type === 'image') as { assetId: string }
    expect(h.db.assets.get(img.assetId)!.lineage).toMatchObject({
      kind: 'mask',
      sentIds: [copy.id],
      maskId: mask.id
    })
  })

  it('backups hold presets (db), uploads and mask layers', () => {
    for (const part of ['db', 'uploads', 'layers'])
      expect(BACKUP_ITEMS as readonly string[]).toContain(part)
  })
})
