// Fix release 1.6.1, fix 4: a mask or markup layer loads only as the layer of
// an edit. Its own file, so the fix can be dropped on its own. Fake servers
// only: no test here calls a real API.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import type { ImageLoader } from '../src/main/chat/context'
import { chatHarness, FAKECO_CHAT, FAKECO_IMAGE, type ChatHarness } from './chat-harness'
import { markupPng, maskPng, photo } from './edit-fixtures'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
/** The day's allowance as the daily cap counts it: spent, and held for requests. */
const allowance = (x: ChatHarness): { spent: number; reserved: number } => x.spend.today()
const CAP = { spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 100 } } }

describe('fix 4: a mask or markup layer loads only as the layer of an edit', () => {
  const upload = async (x: ChatHarness, bytes: Buffer, name = 'photo.png') =>
    (await x.uploads.add(bytes, name)).asset
  const posted = (x: ChatHarness, path: string) =>
    x.fake.responses.bodies.filter((b) => b.path === path)

  it('a mask attached as an ordinary image (Direct): nothing is sent, not charged', async () => {
    h = await chatHarness('f161-layer-direct', CAP)
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    await h.chat.send(
      s.id,
      h.draft('use both', {
        mode: 'direct',
        attachments: [
          { assetId: up.id, role: 'edit' },
          { assetId: mask.id, role: 'reference' }
        ]
      })
    )
    const r = reply(await h.idle(s.id))
    expect(posted(h, '/v1/images/edits')).toHaveLength(0)
    expect(r.status).toBe('failed')
    expect(r.charged).toBe('no')
    expect(allowance(h).reserved).toBe(0)
  })

  it('markup attached as an ordinary image, in the chat’s history too: never sent', async () => {
    h = await chatHarness('f161-layer-history', CAP)
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    const mk = await h.uploads.saveLayer('markup', up.id, markupPng(64, 48))
    await h.chat.send(
      s.id,
      h.draft('what is this?', {
        mode: 'general',
        attachments: [{ assetId: mk.id, role: 'reference' }]
      })
    )
    expect(reply(await h.idle(s.id))).toMatchObject({ status: 'failed', charged: 'no' })
    // An older message holding it (older data): the next request is refused too.
    await h.chat.send(s.id, h.draft('and now?', { mode: 'general' }))
    expect(reply(await h.idle(s.id))).toMatchObject({ status: 'failed', charged: 'no' })
    expect(posted(h, '/v1/responses')).toHaveLength(0)
    expect(allowance(h).reserved).toBe(0)
  })

  it('an edit_image call naming a mask: never sent', async () => {
    h = await chatHarness('f161-layer-tool', CAP)
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    const jobs = h.fakeco.jobs.size
    await h.chat.send(
      s.id,
      h.draft('Change it: make it darker', {
        chatModel: FAKECO_CHAT,
        imageModel: FAKECO_IMAGE,
        attachments: [{ assetId: mask.id, role: 'edit' }]
      })
    )
    const [t] = tools(reply(await h.idle(s.id)))
    expect(h.fakeco.jobs.size).toBe(jobs)
    expect(t).toMatchObject({ name: 'edit_image', status: 'failed', charged: 'no' })
  })

  it('the loader: a layer never loads as an image, and an image never as a layer', async () => {
    h = await chatHarness('f161-layer-loader')
    const up = await upload(h, photo(64, 48))
    const other = await upload(h, maskPng(64, 48), 'looks-like-a-mask.png')
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    const loader = (h.chat as unknown as { loader: ImageLoader }).loader
    expect(await loader.bytesOf(mask.id)).toBeNull()
    expect(await loader.bytesOf(up.id)).not.toBeNull()
    expect(await loader.layerBytesOf?.(mask.id, 'mask')).not.toBeNull()
    expect(await loader.layerBytesOf?.(mask.id, 'markup')).toBeNull()
    expect(await loader.layerBytesOf?.(other.id, 'mask')).toBeNull()
  })

  it('a masked edit still sends its mask; a layer can’t be copied as an image', async () => {
    h = await chatHarness('f161-layer-ok')
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    await h.chat.send(
      s.id,
      h.draft('sea on the left', {
        mode: 'direct',
        attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
      })
    )
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(posted(h, '/v1/images/edits')[0].body.edit).toMatchObject({
      mask: { width: 64, height: 48 }
    })
    await expect(h.uploads.addCopy(mask.id, maskPng(64, 48), ['png'])).rejects.toThrow(
      /A mask can’t be copied as an image/
    )
  })
})
