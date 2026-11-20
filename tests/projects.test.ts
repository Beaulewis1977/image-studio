// Projects (Phase 5): making and changing them, the sidebar order, their
// defaults between the global ones and a chat's own, their instructions in
// Chat-mode requests (never in Direct), reference images that must exist,
// and the Trash: a project goes with its chats, its images are never touched.
// The fake OpenAI server only; no real API.

import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { layerOptions, mergeOverrides, sendOptionsFrom } from '../src/shared/chat'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { checkProjectPatch } from '../src/main/chat/validate'
import { TrashService } from '../src/main/services/trash'
import { chatHarness, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const bodies = (x: ChatHarness): Record<string, unknown>[] =>
  x.fake.responses.bodies
    .filter((b) => b.path.endsWith('/responses'))
    .map((b) => b.body as Record<string, unknown>)

/** Everything the model was told before the conversation (the developer message). */
const developerText = (body: Record<string, unknown>): string => {
  const input = body.input as { role?: string; content?: unknown }[]
  const dev = input.find((m) => m.role === 'developer')
  return JSON.stringify(dev?.content ?? '') + String(body.instructions ?? '')
}

describe('option layers', () => {
  const base = sendOptionsFrom(DEFAULT_SETTINGS)
  it('global, then the project (image options in part), then the chat; tools never leak', () => {
    const out = layerOptions(
      base,
      {
        mode: 'direct',
        image: { quality: 'low', count: 3 },
        tools: { web_search: { enabled: true } }
      } as never,
      { image: { ...base.image, size: '1024x1024', quality: 'high', count: 3 } }
    )
    expect(out.mode).toBe('direct') // from the project
    expect(out.image).toMatchObject({ size: '1024x1024', quality: 'high' }) // the chat wins
    expect(out.image.format).toBe(base.image.format) // global
    expect('tools' in out).toBe(false)
    expect(layerOptions(base, { image: { quality: 'low' } }).image).toEqual({
      ...base.image,
      quality: 'low'
    })
  })
  it('extras merge key by key (a chat changing one extra keeps the project’s and global ones)', () => {
    const out = layerOptions(
      base,
      { image: { extras: { compression: 50 } } },
      mergeOverrides({ image: { extras: { moderation: 'low' } } }, { image: { size: '1024x1024' } })
    )
    expect(out.image.extras).toEqual({ ...base.image.extras, compression: 50, moderation: 'low' })
    expect(
      mergeOverrides({ image: { extras: { a: 1 } } }, { image: { extras: { b: 2 } } }).image?.extras
    ).toEqual({ a: 1, b: 2 })
  })
  it('a project patch is checked (unknown fields, bad colors and too many images refused)', () => {
    expect(() => checkProjectPatch({ name: 'x', path: 'C:\\' })).toThrow()
    expect(() => checkProjectPatch({ color: 'neon' })).toThrow()
    expect(() =>
      checkProjectPatch({
        references: Array.from({ length: 17 }, (_, i) => ({ assetId: `a${i}`, use: 'always' }))
      })
    ).toThrow()
    expect(checkProjectPatch({ defaults: { image: { quality: 'low' } } })).toEqual({
      defaults: { image: { quality: 'low' } }
    })
  })
})

describe('projects in the chat service', () => {
  it('create (first in the order), change, reorder; blank names refused; missing images dropped', async () => {
    h = await chatHarness('projects-crud')
    const a = h.chat.createProject('Brand kit')
    const b = h.chat.createProject('  Picture   book ')
    expect(b.name).toBe('Picture book')
    expect(b.order).toBeLessThan(a.order)
    expect(() => h!.chat.createProject('   ')).toThrow(/name/)
    h.db.assets.put({
      id: 'img1',
      path: join(h.library, 'x.png'),
      name: 'x',
      format: 'png',
      createdAt: 1
    })
    const c = h.chat.updateProject(a.id, {
      description: ' Logo and mascot ',
      instructions: 'Deep green and cream.',
      color: 'emerald',
      icon: 'palette',
      references: [
        { assetId: 'img1', use: 'always' },
        { assetId: 'img1', use: 'available' },
        { assetId: 'gone', use: 'always' }
      ]
    })
    expect(c).toMatchObject({
      description: 'Logo and mascot',
      instructions: 'Deep green and cream.',
      color: 'emerald',
      icon: 'palette',
      references: [{ assetId: 'img1', use: 'always' }]
    })
    expect(h.chat.updateProject(a.id, { instructions: '' }).instructions).toBeUndefined()
    h.chat.reorderProjects([a.id, b.id])
    const order = h.db.projects.list().sort((x, y) => x.order - y.order)
    expect(order.map((p) => p.id)).toEqual([a.id, b.id])
  })

  it('a chat in a project starts from its defaults; the chat’s own choices win', async () => {
    h = await chatHarness('projects-defaults')
    const p = h.chat.createProject('Shots', {
      defaults: { mode: 'direct', image: { quality: 'low' } }
    })
    const s = h.chat.createSession(p.id)
    expect(h.chat.defaults(s.id)).toMatchObject({ mode: 'direct', image: { quality: 'low' } })
    h.chat.setOverrides(s.id, { mode: 'chat' })
    expect(h.chat.defaults(s.id)).toMatchObject({ mode: 'chat', image: { quality: 'low' } })
    // Only what changed is saved: a size picked in the chat leaves the project's quality in force.
    h.chat.setOverrides(s.id, { image: { size: '1024x1024' } })
    expect(h.db.sessions.get(s.id)?.overrides).toEqual({
      mode: 'chat',
      image: { size: '1024x1024' }
    })
    h.chat.updateProject(p.id, { defaults: { mode: 'direct', image: { quality: 'high' } } })
    expect(h.chat.defaults(s.id)).toMatchObject({
      mode: 'chat',
      image: { size: '1024x1024', quality: 'high' }
    })
    // Moved out of the project: the global defaults again (with the chat's own choices).
    h.chat.moveSession(s.id, null)
    expect(h.chat.defaults(s.id).image.quality).toBe(DEFAULT_SETTINGS.generation.quality)
  })

  it('project instructions go with Chat-mode requests, after your own; never in Direct mode', async () => {
    h = await chatHarness('projects-instructions', {
      chat: { ...DEFAULT_SETTINGS.chat, systemInstructions: 'MY-OWN-RULES' }
    })
    const p = h.chat.createProject('Brand', { instructions: 'PROJECT-RULES: the fox wears green.' })
    const s = h.chat.createSession(p.id)
    await h.chat.send(s.id, h.draft('Draw the mascot'))
    await h.idle(s.id)
    const sent = developerText(bodies(h)[0])
    expect(sent).toContain('PROJECT-RULES')
    expect(sent.indexOf('MY-OWN-RULES')).toBeLessThan(sent.indexOf('PROJECT-RULES'))
    // Another chat with no project: no project instructions.
    const other = h.chat.createSession()
    await h.chat.send(other.id, h.draft('Draw a cat'))
    await h.idle(other.id)
    expect(developerText(bodies(h)[1])).not.toContain('PROJECT-RULES')
    // Direct mode: your exact words only.
    const before = h.fake.responses.bodies.length
    await h.chat.send(s.id, h.draft('A lighthouse at dawn', { mode: 'direct' }))
    await h.idle(s.id)
    const direct = h.fake.responses.bodies.slice(before)
    expect(JSON.stringify(direct)).not.toContain('PROJECT-RULES')
    const imageCall = h.fake.calls.filter((c) => c.path.includes('/images/')).at(-1)
    expect(imageCall).toBeTruthy()
  })
})

describe('a project in the Trash', () => {
  it('takes its chats (and its presets) along; its images and their files are never touched; restore brings all back', async () => {
    h = await chatHarness('projects-trash')
    const p = h.chat.createProject('Brand')
    const s1 = h.chat.createSession(p.id)
    const s2 = h.chat.createSession(p.id)
    const loose = h.chat.createSession()
    await h.chat.send(s1.id, h.draft('Draw the mascot'))
    const ms = await h.idle(s1.id)
    const asset = ms.flatMap((m) => m.items ?? []).find((i) => i.type === 'image' && i.assetId) as
      { assetId: string } | undefined
    expect(asset).toBeTruthy()
    const file = h.db.assets.get(asset!.assetId)!.path
    const bytes = await readFile(file)
    h.db.presets.put({
      id: 'pr1',
      name: 'Brand style',
      projectId: p.id,
      text: 'flat, green',
      position: 'after',
      order: 0,
      createdAt: 1,
      updatedAt: 1
    })
    h.db.presets.put({
      id: 'pr2',
      name: 'Global',
      projectId: null,
      text: 'x',
      position: 'after',
      order: 1,
      createdAt: 1,
      updatedAt: 1
    })
    const trash = new TrashService({
      path: join(h.dataDir, 'trash.json'),
      roots: () => [h!.dataDir, h!.library],
      db: h.db,
      libraryDir: () => h!.library
    })
    await trash.load()
    const item = await trash.trash('project', p.id)
    expect(item.label).toMatch(/Brand.*2 chats/)
    expect(h.db.projects.get(p.id)).toBeUndefined()
    expect(h.db.sessions.get(s1.id)).toBeUndefined()
    expect(h.db.sessions.get(s2.id)).toBeUndefined()
    expect(h.db.sessions.get(loose.id)).toBeTruthy()
    expect(h.db.presets.get('pr1')).toBeUndefined()
    expect(h.db.presets.get('pr2')).toBeTruthy()
    // The image stays where it was, unchanged, and in the gallery.
    expect(h.db.assets.get(asset!.assetId)?.path).toBe(file)
    expect(await readFile(file)).toEqual(bytes)
    expect(item.files).toEqual([])
    await trash.restore([item.id])
    expect(h.db.projects.get(p.id)?.name).toBe('Brand')
    expect(h.db.sessions.get(s1.id)?.projectId).toBe(p.id)
    expect(h.db.presets.get('pr1')?.projectId).toBe(p.id)
    expect((await stat(file)).size).toBe(bytes.length)
  })
})
