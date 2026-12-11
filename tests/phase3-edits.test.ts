// Phase 3, step 3: edits and references through every route, with the fake
// servers only (never a real API):
//  - Direct mode: inputs (the copy without location, never the original),
//    masks, markup, lineage, input-image costs and what the app learns from them;
//  - refusals before anything is sent (a mask on a JPEG, GIF output with a
//    mask, too many images, a model that can't take a mask);
//  - Chat mode: attachments as pixels for the built-in tool; a masked edit
//    forced through the app's edit tool, with the mask on the right image;
//  - mix and match with Fakeco both ways;
//  - card actions: Variations, Regenerate (the same edit again), Remove background;
//  - a queued edit kept after a restart and never sent by itself.

import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import type { MessageAttachment } from '../src/shared/edits'
import { GPT_IMAGE_INPUT_TOKENS } from '../src/main/providers/openai/prices'
import { chatHarness, FAKECO_CHAT, FAKECO_IMAGE, type ChatHarness } from './chat-harness'
import { jpegHeader, markupPng, maskPng, photo, sha12 } from './edit-fixtures'
import { harnessChanged, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const edits = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/images/edits').map((b) => b.body)
const responses = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
type Seen = {
  images: { sha: string; location: boolean; width: number; height: number }[]
  mask?: { width: number; height: number }
  markup?: { width: number; height: number }
  imageTokens: number
}
const seen = (b: Record<string, unknown>): Seen => b.edit as Seen

async function upload(x: ChatHarness, bytes: Buffer, name = 'photo.png') {
  return (await x.uploads.add(bytes, name)).asset
}

describe('Direct mode edits', () => {
  it('sends the copy without location (never the original), records lineage and input costs', async () => {
    h = await chatHarness('edit-direct')
    const s = h.chat.createSession()
    const orig = photo(64, 48, { gps: true })
    const up = await upload(h, orig)
    const copy = (await h.uploads.withoutLocation(up.id))!.asset
    const att: MessageAttachment = { assetId: up.id, role: 'edit', sendAssetId: copy.id }
    // The estimate counts the input image (GPT Image 2.x: a fixed figure, whatever its size).
    const est = await h.chat.estimate(
      s.id,
      h.draft('make it night', { mode: 'direct', attachments: [att] })
    )
    expect(est.inputs?.[0]).toMatchObject({ location: 'removed', needs: [] })
    expect(est.inputProblem).toBeUndefined()
    const inLine = est.cost.lines.find((l) => l.unit === 'image_input_token')
    expect(inLine?.quantity).toBe(GPT_IMAGE_INPUT_TOKENS)
    await h.chat.send(s.id, h.draft('make it night', { mode: 'direct', attachments: [att] }))
    const ms = await h.idle(s.id)
    const a = reply(ms)
    expect(a.status).toBe('done')
    const body = edits(h)[0]
    const sent = seen(body)
    expect(sent.images).toHaveLength(1)
    expect(sent.images[0].location).toBe(false)
    expect(sent.images[0].sha).toBe(sha12(await readFile(copy.path)))
    expect(sent.images[0].sha).not.toBe(sha12(orig))
    // Your copy in the app's data folder is unchanged.
    expect((await readFile(up.path)).equals(orig)).toBe(true)
    const result = h.db.assets.get(images(a)[0].assetId!)!
    expect(result.parentId).toBe(up.id)
    expect(result.lineage).toEqual({
      kind: 'edit',
      parentId: up.id,
      inputIds: [up.id],
      sentIds: [copy.id]
    })
    // The cost has the input image's tokens as the fake server reported them.
    expect(a.cost?.lines.find((l) => l.unit === 'image_input_token')?.quantity).toBe(4)
    // The next estimate isn't lowered by it (a small image can cost more per pixel than a large one).
    const est2 = await h.chat.estimate(
      s.id,
      h.draft('again', { mode: 'direct', attachments: [att] })
    )
    expect(est2.cost.lines.find((l) => l.unit === 'image_input_token')?.quantity).toBe(
      GPT_IMAGE_INPUT_TOKENS
    )
  })

  it('a masked edit sends the mask with the first image; lineage says so', async () => {
    h = await chatHarness('edit-mask')
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    const ref = await upload(h, photo(32, 32, { seed: 9 }), 'ref.png')
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    await h.chat.send(
      s.id,
      h.draft('replace the left half with sea', {
        mode: 'direct',
        // The reference first: the one being edited still goes first.
        attachments: [
          { assetId: ref.id, role: 'reference' },
          { assetId: up.id, role: 'edit', maskId: mask.id }
        ]
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const sent = seen(edits(h)[0])
    expect(sent.images.map((i) => i.width)).toEqual([64, 32])
    expect(sent.mask).toEqual({ width: 64, height: 48 })
    // Mask tokens are counted too (the bound counts it as an input image).
    expect(sent.imageTokens).toBe(2 * 2 + 1 * 1 + 2 * 2)
    const result = h.db.assets.get(images(a)[0].assetId!)!
    expect(result.lineage).toMatchObject({
      kind: 'mask',
      parentId: up.id,
      inputIds: [up.id, ref.id],
      maskId: mask.id
    })
  })

  it('markup goes as its own layer, never with a mask', async () => {
    h = await chatHarness('edit-markup')
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    const mk = await h.uploads.saveLayer('markup', up.id, markupPng(64, 48))
    await h.chat.send(
      s.id,
      h.draft('make the circled thing blue', {
        mode: 'direct',
        attachments: [{ assetId: up.id, role: 'edit', markupId: mk.id }]
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const body = edits(h)[0]
    expect(seen(body).markup).toEqual({ width: 64, height: 48 })
    expect(body.mask).toBeUndefined()
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    await expect(
      h.chat.send(
        s.id,
        h.draft('both', {
          mode: 'direct',
          attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id, markupId: mk.id }]
        })
      )
    ).rejects.toThrow(/mask or markup, not both/)
  })

  it('refuses before sending: a mask on a JPEG, GIF output with a mask, too many images, no mask support', async () => {
    h = await chatHarness('edit-refuse')
    const s = h.chat.createSession()
    const jpg = await upload(h, jpegHeader(), 'p.jpg')
    const jmask = await h.uploads.saveLayer('mask', jpg.id, maskPng(40, 30))
    await expect(
      h.chat.send(
        s.id,
        h.draft('x', {
          mode: 'direct',
          attachments: [{ assetId: jpg.id, role: 'edit', maskId: jmask.id }]
        })
      )
    ).rejects.toThrow(/PNG copy/)
    const up = await upload(h, photo(64, 48))
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    const gif = h.draft('x', {
      mode: 'direct',
      attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
    })
    gif.image.format = 'gif'
    await expect(h.chat.send(s.id, gif)).rejects.toThrow(/GIF output can’t be used with a mask/)
    const many: MessageAttachment[] = []
    for (let i = 0; i < 5; i++)
      many.push({
        assetId: (await upload(h, photo(16, 16, { seed: i + 2 }), `r${i}.png`)).id,
        role: 'reference'
      })
    await expect(
      h.chat.send(
        s.id,
        h.draft('x', { mode: 'direct', imageModel: FAKECO_IMAGE, attachments: many })
      )
    ).rejects.toThrow(/at most 4 images/)
    await expect(
      h.chat.send(
        s.id,
        h.draft('x', {
          mode: 'direct',
          imageModel: FAKECO_IMAGE,
          attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
        })
      )
    ).rejects.toThrow(/can’t use a mask/)
    // Nothing reached a provider.
    expect(edits(h)).toHaveLength(0)
    expect(h.fakeco.jobs.size).toBe(0)
  })
})

describe('Chat mode edits', () => {
  it('the built-in tool gets the attached image as pixels, named for the chat model', async () => {
    h = await chatHarness('edit-chat-native')
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    await h.chat.send(
      s.id,
      h.draft('make the sky darker', { attachments: [{ assetId: up.id, role: 'edit' }] })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const body = responses(h)[0]
    const input = body.input as { role?: string; content?: { type: string; text?: string }[] }[]
    const lastUser = [...input].reverse().find((i) => i.role === 'user')!
    expect(lastUser.content?.some((c) => c.type === 'input_image')).toBe(true)
    expect(lastUser.content?.find((c) => c.type === 'input_text')?.text).toContain(
      '[Attached: Image 1 = img_1 (the image to edit)]'
    )
    expect((body.tools as { type: string }[]).some((t) => t.type === 'image_generation')).toBe(true)
    const result = h.db.assets.get(images(a)[0].assetId!)!
    expect(result.lineage).toMatchObject({ kind: 'edit', parentId: up.id })
  })

  it('a masked edit is forced through the app’s edit tool, with the mask on the image it was painted on', async () => {
    h = await chatHarness('edit-chat-mask')
    const s = h.chat.createSession()
    // An earlier image in the chat, so the masked one isn't the first image.
    const other = await upload(h, photo(32, 32, { seed: 5 }), 'other.png')
    await h.chat.send(
      s.id,
      h.draft('hello', { attachments: [{ assetId: other.id, role: 'reference' }] })
    )
    await h.idle(s.id)
    const up = await upload(h, photo(64, 48))
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    await h.chat.send(
      s.id,
      h.draft('put a boat here', {
        attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const rs = responses(h)
    const forced = rs[rs.length - 2]
    expect(forced.tool_choice).toEqual({ type: 'function', name: 'edit_image' })
    // No built-in image tool for this turn: the mask can't be sent with it reliably.
    expect((forced.tools as { type: string }[]).some((t) => t.type === 'image_generation')).toBe(
      false
    )
    expect(
      String((forced.input as { role?: string }[])[0] && JSON.stringify(forced.input))
    ).toContain('img_2 (the image to edit, with a mask')
    // The follow-up isn't forced again.
    expect(rs[rs.length - 1].tool_choice).toBe('auto')
    const sent = seen(edits(h)[0])
    expect(sent.images[0].sha).toBe(sha12(photo(64, 48)))
    expect(sent.mask).toEqual({ width: 64, height: 48 })
    const result = h.db.assets.get(images(a)[0].assetId!)!
    expect(result.lineage).toMatchObject({ kind: 'mask', parentId: up.id, maskId: mask.id })
  })
})

describe('mix and match edits', () => {
  it('Fakeco chat edits an attached image with OpenAI’s image model (the copy that goes)', async () => {
    h = await chatHarness('edit-mix-1')
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48, { gps: true }))
    const copy = (await h.uploads.withoutLocation(up.id))!.asset
    await h.chat.send(
      s.id,
      h.draft('edit this one', {
        chatModel: FAKECO_CHAT,
        attachments: [{ assetId: up.id, role: 'edit', sendAssetId: copy.id }]
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const sent = seen(edits(h)[0])
    expect(sent.images[0].sha).toBe(sha12(await readFile(copy.path)))
    expect(sent.images[0].location).toBe(false)
  })

  it('OpenAI chat with Fakeco Inpaint: the mask goes to Fakeco with the right image first', async () => {
    h = await chatHarness('edit-mix-2')
    const s = h.chat.createSession()
    const first = await upload(h, photo(32, 32, { seed: 3 }), 'first.png')
    const up = await upload(h, photo(64, 48))
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    await h.chat.send(
      s.id,
      h.draft('fix the left side', {
        imageModel: { provider: 'fakeco', model: 'fakeco-inpaint' },
        attachments: [
          { assetId: first.id, role: 'reference' },
          { assetId: up.id, role: 'edit', maskId: mask.id }
        ]
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const job = [...h.fakeco.jobs.values()][0]
    expect(job.mask).toBe(true)
    expect(job.refHashes[0]).toBe(sha12(photo(64, 48)))
  })

  it('a model that can’t take a mask is never sent one (refused before sending)', async () => {
    h = await chatHarness('edit-mix-3')
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    await expect(
      h.chat.send(
        s.id,
        h.draft('fix it', {
          chatModel: FAKECO_CHAT,
          imageModel: FAKECO_IMAGE,
          attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
        })
      )
    ).rejects.toThrow(/can’t use a mask/)
    expect(h.fakeco.jobs.size).toBe(0)
  })
})

describe('image card actions', () => {
  async function made(x: ChatHarness, sid: string): Promise<string> {
    await x.chat.send(sid, x.draft('a red fox', { mode: 'direct' }))
    return images(reply(await x.idle(sid)))[0].assetId!
  }

  it('Variations: a Direct edit with the image, the chosen count, and its estimate first', async () => {
    h = await chatHarness('edit-variations')
    const s = h.chat.createSession()
    const id = await made(h, s.id)
    const base = await h.chat.defaults(s.id)
    const est = await h.chat.estimateAction(
      s.id,
      base,
      { kind: 'variation', sourceId: id },
      { count: 3 }
    )
    expect(est.cost.lines.find((l) => l.unit === 'image_input_token')?.quantity).toBeGreaterThan(0)
    await h.chat.runAction(
      s.id,
      base,
      { kind: 'variation', sourceId: id },
      { count: 3, note: 'in winter' }
    )
    const ms = await h.idle(s.id)
    const body = edits(h)[0]
    expect(body.n).toBe(3)
    expect(String(body.prompt)).toMatch(/variation of this image.*in winter/)
    const a = reply(ms)
    expect(images(a)).toHaveLength(3)
    expect(h.db.assets.get(images(a)[0].assetId!)?.lineage).toMatchObject({
      kind: 'variation',
      parentId: id
    })
    // The default count is Settings → Edits & references (2).
    const d = await h.chat.actionDraft(base, { kind: 'variation', sourceId: id })
    expect(d.image.count).toBe(2)
  })

  it('Regenerate repeats an edit with the same inputs and mask; a new image repeats only its prompt', async () => {
    h = await chatHarness('edit-regenerate')
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    await h.chat.send(
      s.id,
      h.draft('add a moon', {
        mode: 'direct',
        attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
      })
    )
    const edited = images(reply(await h.idle(s.id)))[0].assetId!
    const base = await h.chat.defaults(s.id)
    await h.chat.runAction(s.id, base, { kind: 'regenerate', sourceId: edited })
    await h.idle(s.id)
    const [first, again] = edits(h)
    expect(again.prompt).toBe(first.prompt)
    expect(seen(again).images[0].sha).toBe(seen(first).images[0].sha)
    expect(seen(again).mask).toEqual(seen(first).mask)
    // A plain generation: prompt only, no inputs.
    const plain = await made(h, s.id)
    const gens = () => h!.fake.responses.bodies.filter((b) => b.path === '/v1/images/generations')
    const before = gens().length
    await h.chat.runAction(s.id, base, { kind: 'regenerate', sourceId: plain })
    await h.idle(s.id)
    expect(gens().length).toBe(before + 1)
    expect(gens().at(-1)!.body.prompt).toBe('a red fox')
    expect(edits(h)).toHaveLength(2)
  })

  it('Remove background is an AI edit (transparent PNG), gated like any other', async () => {
    h = await chatHarness('edit-background', {
      spending: { askAboveUsd: 0.000001, dailyCap: { enabled: false, usd: 5 } }
    })
    const s = h.chat.createSession()
    h.settings.spending.askAboveUsd = 100
    const id = await made(h, s.id)
    h.settings.spending.askAboveUsd = 0.000001
    const base = await h.chat.defaults(s.id)
    const est = await h.chat.estimateAction(s.id, base, { kind: 'background', sourceId: id })
    expect(est.confirm?.reason).toBe('over-limit')
    const m = await h.chat.runAction(s.id, base, { kind: 'background', sourceId: id })
    await h.chat.flush()
    // It waits for your OK (over the per-request limit): nothing sent yet. The
    // gate's answer is the end of what runs before your OK.
    await until(
      'the action to wait for an OK, with nothing running',
      async () => {
        const v = await h!.chat.view(s.id)
        return !v.busy && v.messages.find((x) => x.id === m.id)?.status === 'waiting'
      },
      harnessChanged(h)
    )
    expect((await h.messages(s.id)).find((x) => x.id === m.id)?.status).toBe('waiting')
    expect(edits(h)).toHaveLength(0)
    await h.chat.confirm(s.id, m.id, null, true)
    await h.idle(s.id)
    const body = edits(h)[0]
    expect(body.background).toBe('transparent')
    expect(body.output_format).toBe('png')
    // A model that can't make transparent backgrounds: refused up front.
    await expect(
      h!.chat.actionDraft(
        { ...base, imageModel: FAKECO_IMAGE },
        { kind: 'background', sourceId: id }
      )
    ).rejects.toThrow(/transparent/)
  })
})

describe('nothing gets lost', () => {
  it('a queued edit is kept after a restart with its attachments, and never sent by itself', async () => {
    h = await chatHarness('edit-queue-restart')
    h.key.value = 'sk-fake-slow_stream-chattestchat2'
    const s = h.chat.createSession()
    const up = await upload(h, photo(64, 48))
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    await h.chat.send(s.id, h.draft('first'))
    await h.chat.send(
      s.id,
      h.draft('the edit', {
        mode: 'direct',
        attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
      })
    )
    await h.chat.stop(s.id)
    await h.chat.flush()
    await h.restart()
    const v = await h.chat.view(s.id)
    expect(v.queuePaused).toBe(true)
    const q = v.messages.find((m) => m.text === 'the edit')!
    expect(q.status).toBe('queued')
    expect(q.attachments).toEqual([{ assetId: up.id, role: 'edit', maskId: mask.id }])
    // The restart is over (the chat loaded): nothing started by itself, so nothing can be sent.
    expect(v.busy).toBe(false)
    expect(edits(h)).toHaveLength(0)
    await h.chat.resumeQueue(s.id)
    await h.idle(s.id, 30_000)
    expect(seen(edits(h)[0]).mask).toEqual({ width: 64, height: 48 })
  })
})
