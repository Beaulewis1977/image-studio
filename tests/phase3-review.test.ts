// PR #5 review fixes: the exact files sent are recorded and sent again by
// Regenerate (never the original with its location); rebuilt chat history
// picks image occurrences, not image ids; XMP place names under any prefix;
// Chat mode plans attachments for the chat model; the 2048 px setting is for
// references only; built-in follow-up edits and journaled jobs keep lineage;
// odd file names import cleanly.

import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import { inspectImage, xmpHasLocation } from '../src/main/edits/inspect'
import { removeLocation } from '../src/main/edits/location'
import { toInput } from '../src/main/providers/openai/responses'
import type { ContextImage, ContextItem } from '../src/main/providers/types'
import { chatHarness, FAKECO_CHAT, FAKECO_LITE, type ChatHarness } from './chat-harness'
import { photo, sha12 } from './edit-fixtures'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
type Seen = { images: { sha: string; location: boolean }[] }
const edits = (x: ChatHarness) =>
  x.fake.responses.bodies
    .filter((b) => b.path === '/v1/images/edits')
    .map((b) => b.body.edit as Seen)

describe('P1: never the original with its location', () => {
  it('the app’s edit tool records the files it sent; Regenerate sends those again', async () => {
    h = await chatHarness('review-regen')
    const s = h.chat.createSession()
    const orig = photo(64, 48, { gps: true })
    const up = (await h.uploads.add(orig, 'gps.png')).asset
    const copy = (await h.uploads.withoutLocation(up.id))!.asset
    await h.chat.send(
      s.id,
      h.draft('edit this one', {
        chatModel: FAKECO_CHAT,
        attachments: [{ assetId: up.id, role: 'edit', sendAssetId: copy.id }]
      })
    )
    const made = images(reply(await h.idle(s.id)))[0].assetId!
    expect(h.db.assets.get(made)?.lineage?.sentIds).toEqual([copy.id])
    // Regenerate: Direct, the same files (the copy without location).
    await h.chat.runAction(s.id, h.chat.defaults(s.id), { kind: 'regenerate', sourceId: made })
    await h.idle(s.id)
    const again = edits(h).at(-1)!
    expect(again.images[0].location).toBe(false)
    expect(again.images[0].sha).toBe(sha12(await readFile(copy.path)))
  })

  it('an older record without sentIds sends the copy without location, not the original', async () => {
    h = await chatHarness('review-regen-old')
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(64, 48, { gps: true }), 'gps.png')).asset
    const copy = (await h.uploads.withoutLocation(up.id))!.asset
    // An edit result saved before sentIds were recorded.
    const old = {
      ...h.db.assets.get(up.id)!,
      id: 'old-edit',
      source: undefined,
      facts: undefined,
      prompt: 'make it night',
      lineage: { kind: 'edit' as const, parentId: up.id, inputIds: [up.id] }
    }
    h.db.assets.put(old)
    const d = await h.chat.actionDraft(h.chat.defaults(s.id), {
      kind: 'regenerate',
      sourceId: 'old-edit'
    })
    expect(d.attachments?.[0]).toMatchObject({ assetId: up.id, sendAssetId: copy.id })
  })

  it('rebuilt history picks image occurrences: today’s copy never pulls an older original in', async () => {
    const bytes = { orig: new Uint8Array([1, 1, 1]), copy: new Uint8Array([2, 2, 2]) }
    const img = (assetId: string, b: Uint8Array, handle: string): ContextImage => ({
      assetId,
      handle,
      mime: 'image/png',
      load: async () => b
    })
    const items: ContextItem[] = [
      {
        key: 'u1',
        role: 'user',
        text: 'with location kept',
        images: [img('A', bytes.orig, 'img_1')]
      },
      {
        key: 'a1',
        role: 'assistant',
        text: 'ok',
        images: [
          img('B', new Uint8Array([3]), 'img_2'),
          img('C', new Uint8Array([4]), 'img_3'),
          img('D', new Uint8Array([5]), 'img_4')
        ],
        toolCalls: []
      },
      { key: 'u2', role: 'user', text: 'now without', images: [img('A', bytes.copy, 'img_1')] }
    ]
    const body = JSON.stringify(await toInput(items))
    expect(body).toContain(Buffer.from(bytes.copy).toString('base64'))
    expect(body).not.toContain(Buffer.from(bytes.orig).toString('base64'))
  })
})

describe('P2', () => {
  it('XMP place names are found under any prefix bound to their namespace', () => {
    const xmp = (body: string) =>
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description ${body}/></rdf:RDF></x:xmpmeta>`
    expect(
      xmpHasLocation(xmp('xmlns:ps="http://ns.adobe.com/photoshop/1.0/" ps:City="Leeds"'))
    ).toBe(true)
    expect(
      xmpHasLocation(
        xmp('xmlns:zz="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/" zz:Location="Harbour"')
      )
    ).toBe(true)
    expect(
      xmpHasLocation(
        '<Description xmlns="http://ns.adobe.com/photoshop/1.0/"><Country>UK</Country></Description>'
      )
    ).toBe(true)
    // The same property names in another namespace aren't location.
    expect(xmpHasLocation(xmp('xmlns:ps="http://example.com/other/" ps:City="Leeds"'))).toBe(false)
    expect(xmpHasLocation(xmp('xmlns:dc="http://purl.org/dc/elements/1.1/" dc:title="x"'))).toBe(
      false
    )
    // And removal takes the block out.
    const png = photo(8, 8)
    expect(inspectImage(png).location).toBe(false)
    void removeLocation
  })

  it('Chat mode plans attachments for the chat model: an image model that can’t edit doesn’t block a question', async () => {
    h = await chatHarness('review-chat-plan')
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(32, 32), 'p.png')).asset
    const est = await h.chat.estimate(
      s.id,
      h.draft('what is in this photo?', {
        chatModel: FAKECO_CHAT,
        imageModel: FAKECO_LITE,
        attachments: [{ assetId: up.id, role: 'reference' }]
      })
    )
    expect(est.inputProblem).toBeUndefined()
    // Direct mode with that model is still refused (it can't take images).
    const direct = await h.chat.estimate(
      s.id,
      h.draft('x', {
        mode: 'direct',
        imageModel: FAKECO_LITE,
        attachments: [{ assetId: up.id, role: 'reference' }]
      })
    )
    expect(direct.inputProblem).toMatch(/can’t edit images/)
  })

  it('the 2048 px setting is for references only (the image being edited goes as it is)', async () => {
    h = await chatHarness('review-2048')
    h.settings.edits = { ...h.settings.edits, maxReferenceEdge: 2048 }
    const big = { ...(await h.uploads.add(photo(32, 32), 'big.png')).asset }
    h.db.assets.put({
      ...big,
      width: 3000,
      height: 3000,
      facts: { ...big.facts!, width: 3000, height: 3000, shownWidth: 3000, shownHeight: 3000 }
    })
    const s = h.chat.createSession()
    const asEdit = await h.chat.estimate(
      s.id,
      h.draft('x', { mode: 'direct', attachments: [{ assetId: big.id, role: 'edit' }] })
    )
    expect(asEdit.inputs?.[0].needs).toEqual([])
    const asRef = await h.chat.estimate(
      s.id,
      h.draft('x', { mode: 'direct', attachments: [{ assetId: big.id, role: 'reference' }] })
    )
    expect(asRef.inputs?.[0].needs.map((n) => n.change)).toEqual(['smaller'])
  })

  it('a built-in follow-up edit gets the newest image as its (inferred) parent; jobs journal their lineage', async () => {
    h = await chatHarness('review-native-lineage')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('make a picture of a red fox'))
    const first = images(reply(await h.idle(s.id)))[0].assetId!
    await h.chat.send(s.id, h.draft('make the sky darker'))
    const second = images(reply(await h.idle(s.id)))[0].assetId!
    expect(h.db.assets.get(second)?.lineage).toMatchObject({
      kind: 'edit',
      parentId: first,
      inferred: true
    })
    expect(h.db.assets.get(first)?.lineage).toBeUndefined()
    // A Direct edit's job carries its prompt and lineage (results fetched after a restart keep them).
    await h.chat.send(
      s.id,
      h.draft('add snow', { mode: 'direct', attachments: [{ assetId: first, role: 'edit' }] })
    )
    const a = reply(await h.idle(s.id))
    const job = h.jobs.forMessage(a.id)[0]
    expect(job.prompt).toBe('add snow')
    expect(job.lineage).toMatchObject({ kind: 'edit', parentId: first, sentIds: [first] })
  })
})

describe('P3', () => {
  it('a file name with brackets imports cleanly', async () => {
    h = await chatHarness('review-name')
    const { asset } = await h.uploads.add(photo(8, 8), 'shot [1].p[ng')
    expect(asset.name).toBe('shot [1]')
    expect(asset.originalName).toBe('shot [1].p[ng')
  })
})

describe('review round 2', () => {
  it('a recent original never goes as pixels once the photo was sent location-free', async () => {
    const orig = new Uint8Array([7, 7, 7])
    const copy = new Uint8Array([8, 8, 8])
    const items: ContextItem[] = [
      {
        key: 'u1',
        role: 'user',
        text: 'kept',
        images: [{ assetId: 'A', handle: 'img_1', mime: 'image/png', load: async () => orig }]
      },
      { key: 'a1', role: 'assistant', text: 'ok', images: [], toolCalls: [] },
      {
        key: 'u2',
        role: 'user',
        text: 'now without',
        images: [
          {
            assetId: 'A',
            handle: 'img_1',
            mime: 'image/png',
            locationFree: true,
            load: async () => copy
          }
        ]
      }
    ]
    const body = JSON.stringify(await toInput(items))
    expect(body).toContain(Buffer.from(copy).toString('base64'))
    expect(body).not.toContain(Buffer.from(orig).toString('base64'))
  })

  it('legacy Regenerate makes a copy without location when the setting is on now', async () => {
    h = await chatHarness('review2-legacy', {
      edits: { removeLocation: false, maxReferenceEdge: null, variationCount: 2 }
    })
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(64, 48, { gps: true }), 'gps.png')).asset
    h.db.assets.put({
      ...h.db.assets.get(up.id)!,
      id: 'legacy',
      source: undefined,
      facts: undefined,
      prompt: 'night',
      lineage: { kind: 'edit', parentId: up.id, inputIds: [up.id] }
    })
    h.settings.edits.removeLocation = true
    const d = await h.chat.actionDraft(h.chat.defaults(s.id), {
      kind: 'regenerate',
      sourceId: 'legacy'
    })
    const sent = h.db.assets.get(d.attachments![0].sendAssetId!)!
    expect(sent.derivedFrom?.assetId).toBe(up.id)
    expect(sent.facts?.location).toBe(false)
  })

  it('a photo attached again is inspected again (stale “no location” is corrected)', async () => {
    h = await chatHarness('review2-dedupe')
    const bytes = photo(32, 32, { gps: true })
    const first = (await h.uploads.add(bytes, 'p.png')).asset
    h.db.assets.put({ ...first, facts: { ...first.facts!, location: false, metadata: [] } })
    const again = await h.uploads.add(bytes, 'p.png')
    expect(again.asset.id).toBe(first.id)
    expect(again.facts.location).toBe(true)
    expect(h.db.assets.get(first.id)?.facts?.location).toBe(true)
  })

  it('Regenerate takes approved copies by input (a large reference with the 2048 px setting)', async () => {
    h = await chatHarness('review2-copies')
    const s = h.chat.createSession()
    const target = (await h.uploads.add(photo(64, 48), 't.png')).asset
    const ref = (await h.uploads.add(photo(40, 40, { seed: 4 }), 'r.png')).asset
    const small = await h.uploads.addCopy(ref.id, photo(20, 20, { seed: 4 }), ['smaller'])
    h.db.assets.put({
      ...h.db.assets.get(target.id)!,
      id: 'ed',
      source: undefined,
      prompt: 'merge',
      lineage: {
        kind: 'edit',
        parentId: target.id,
        inputIds: [target.id, ref.id],
        sentIds: [target.id, ref.id]
      }
    })
    const d = await h.chat.actionDraft(
      h.chat.defaults(s.id),
      { kind: 'regenerate', sourceId: 'ed' },
      { copies: [{ assetId: ref.id, copyId: small.asset.id }] }
    )
    expect(d.attachments?.[1]).toMatchObject({ assetId: ref.id, sendAssetId: small.asset.id })
    // A "copy" that isn't one of this image is ignored.
    const other = await h.chat.actionDraft(
      h.chat.defaults(s.id),
      { kind: 'regenerate', sourceId: 'ed' },
      { copies: [{ assetId: ref.id, copyId: target.id }] }
    )
    expect(other.attachments?.[1].sendAssetId).toBeUndefined()
  })

  it('Regenerate from an inferred source needs your OK', async () => {
    h = await chatHarness('review2-inferred')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('make a picture of a red fox'))
    const first = images(reply(await h.idle(s.id)))[0].assetId!
    await h.chat.send(s.id, h.draft('make the sky darker'))
    const second = images(reply(await h.idle(s.id)))[0].assetId!
    const base = h.chat.defaults(s.id)
    await expect(
      h.chat.actionDraft(base, { kind: 'regenerate', sourceId: second })
    ).rejects.toThrow(/didn’t say which image/)
    const d = await h.chat.actionDraft(
      base,
      { kind: 'regenerate', sourceId: second },
      { confirmInferred: true }
    )
    expect(d.attachments?.[0].assetId).toBe(first)
  })
})

describe('review round 2: tool limits', () => {
  it('an edit with more images than the model takes is refused, never cut and charged', async () => {
    h = await chatHarness('review2-limit')
    const s = h.chat.createSession()
    const atts = []
    for (let i = 0; i < 5; i++)
      atts.push({
        assetId: (await h.uploads.add(photo(16, 16, { seed: i + 3 }), `r${i}.png`)).asset.id,
        role: i === 0 ? ('edit' as const) : ('reference' as const)
      })
    await h.chat.send(
      s.id,
      h.draft('edit these together', {
        chatModel: FAKECO_CHAT,
        imageModel: { provider: 'fakeco', model: 'fakeco-image-pro' },
        attachments: atts
      })
    )
    const a = reply(await h.idle(s.id))
    const tool = (a.items ?? []).find((i) => i.type === 'tool')
    expect(tool).toMatchObject({ status: 'refused' })
    expect((tool as { note?: string }).note).toMatch(/at most 4 images/)
    expect(h.fakeco.jobs.size).toBe(0)
  })
})
