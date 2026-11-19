// PR #5 final review: what's known about the file that goes wins over its
// copy history; JPEG Extended XMP is checked and removed; the edit tool
// never picks a file from a message still in the queue.

import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import type { MessageAttachment } from '../src/shared/edits'
import { buildContext } from '../src/main/chat/context'
import { extendedXmp, inspectImage } from '../src/main/edits/inspect'
import { removeLocation } from '../src/main/edits/location'
import { toInput } from '../src/main/providers/openai/responses'
import { chatHarness, FAKECO_CHAT, type ChatHarness } from './chat-harness'
import { photo, sha12 } from './edit-fixtures'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

// ─── JPEG with Extended XMP ─────────────────────────────────────────────

function seg(marker: number, data: Buffer): Buffer {
  const head = Buffer.alloc(4)
  head[0] = 0xff
  head[1] = marker
  head.writeUInt16BE(data.length + 2, 2)
  return Buffer.concat([head, data])
}

const GUID = '0123456789ABCDEF0123456789ABCDEF'

/** Extended XMP segments for this text, split at `cut`; `skip` leaves a part out. */
function extended(text: string, cut: number, skip?: 0 | 1): Buffer[] {
  const full = Buffer.from(text, 'utf8')
  const parts = [
    { off: 0, data: full.subarray(0, cut) },
    { off: cut, data: full.subarray(cut) }
  ]
  return parts
    .filter((_, i) => i !== skip)
    .map((p) => {
      const n = Buffer.alloc(8)
      n.writeUInt32BE(full.length, 0)
      n.writeUInt32BE(p.off, 4)
      return seg(
        0xe1,
        Buffer.concat([
          Buffer.from('http://ns.adobe.com/xmp/extension/\0', 'latin1'),
          Buffer.from(GUID, 'latin1'),
          n,
          p.data
        ])
      )
    })
}

function jpegWith(ext: Buffer[]): Buffer {
  const sof = Buffer.from([8, 0, 30, 0, 40, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]) // 40×30
  const main = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmpNote="http://ns.adobe.com/xmp/note/" xmpNote:HasExtendedXMP="${GUID}"/></rdf:RDF></x:xmpmeta>`
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${main}`, 'utf8')),
    ...ext,
    seg(0xc0, sof),
    seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0xd9])
  ])
}

const EXT_GPS =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="51,30.5N" exif:GPSLongitude="0,7.6W"/></rdf:RDF></x:xmpmeta>'
const EXT_PLAIN =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:format="image/jpeg"/></rdf:RDF></x:xmpmeta>'

describe('JPEG Extended XMP', () => {
  it('location split over Extended XMP parts is found, and removed with all its parts', () => {
    const src = jpegWith(extended(EXT_GPS, 60))
    expect(extendedXmp([]).length).toBe(0)
    const f = inspectImage(src)
    expect(f.location).toBe(true)
    expect(f.metadata.some((m) => /extended XMP/i.test(m.label) && m.location)).toBe(true)
    const r = removeLocation(src)
    expect(r.removed.join(' ')).toMatch(/Extended XMP/)
    expect(r.bytes.includes(Buffer.from('xmp/extension', 'latin1'))).toBe(false)
    const after = inspectImage(r.bytes)
    expect(after.location).toBe(false)
    // The rest is untouched: the main XMP block and the image data.
    expect(r.bytes.includes(Buffer.from('HasExtendedXMP', 'latin1'))).toBe(true)
    expect(r.bytes.subarray(-4).equals(Buffer.from([0x12, 0x34, 0xff, 0xd9]))).toBe(true)
  })

  it('Extended XMP without location stays; one with a part missing counts as location and is removed', () => {
    const plain = jpegWith(extended(EXT_PLAIN, 50))
    expect(inspectImage(plain).location).toBe(false)
    expect(removeLocation(plain).removed).toEqual([])
    const broken = jpegWith(extended(EXT_PLAIN, 50, 1))
    expect(inspectImage(broken).location).toBe(true)
    const r = removeLocation(broken)
    expect(r.removed.join(' ')).toMatch(/couldn’t be checked/)
    expect(inspectImage(r.bytes).location).toBe(false)
  })
})

// ─── The file's own findings win over its copy history ─────────────────

const msg = (id: string, role: 'user' | 'assistant', text: string, extra: Partial<Message> = {}) =>
  ({
    id,
    sessionId: 's',
    role,
    createdAt: 0,
    updatedAt: 0,
    status: 'done',
    text,
    ...extra
  }) as Message
const b64 = async (path: string) => Buffer.from(await readFile(path)).toString('base64')

/** A "no-location" copy an older check made that still holds the location (its record may say so, or not). */
async function badCopy(x: ChatHarness, stale: boolean) {
  const up = (await x.uploads.add(photo(64, 48, { gps: true }), 'gps.png')).asset
  x.db.assets.put({
    ...up,
    id: 'bad-copy',
    facts: { ...up.facts!, location: !stale, ...(stale ? { metadata: [] } : {}) },
    derivedFrom: { assetId: up.id, changes: ['no-location'], removed: [] }
  })
  return up
}

describe('a copy meant to have no location that has some', () => {
  it('rebuilt history never sends it as pixels, even with its marker', async () => {
    h = await chatHarness('review3b-history')
    const x = h
    const up = await badCopy(x, false)
    const att: MessageAttachment = {
      assetId: up.id,
      role: 'edit',
      sendAssetId: 'bad-copy',
      changes: ['no-location']
    }
    const messages = [
      msg('u1', 'user', 'first', { attachments: [att] }),
      msg('a1', 'assistant', 'ok'),
      msg('u2', 'user', 'and now?')
    ]
    const get = (id: string) => x.db.assets.get(id)
    const items = buildContext(
      messages,
      'u2',
      {
        bytesOf: async (id) => {
          const a = get(id)
          return a ? { bytes: new Uint8Array(await readFile(a.path)), mime: 'image/png' } : null
        },
        mimeOf: () => 'image/png'
      },
      get
    )
    expect(items[0].images[0]).toMatchObject({ withheld: true })
    expect(items[0].images[0].locationFree).toBeUndefined()
    expect(JSON.stringify(await toInput(items))).not.toContain(await b64(up.path))
  })

  it('a chat message attaching it is checked first: a clean copy goes instead', async () => {
    h = await chatHarness('review3b-chat')
    const s = h.chat.createSession()
    const up = await badCopy(h, true)
    await h.chat.send(
      s.id,
      h.draft('hello there', {
        attachments: [
          { assetId: up.id, role: 'reference', sendAssetId: 'bad-copy', changes: ['no-location'] }
        ]
      })
    )
    const ms = await h.idle(s.id)
    const user = ms.find((m) => m.role === 'user')!
    const sent = user.attachments![0].sendAssetId!
    expect(sent).not.toBe('bad-copy')
    expect(inspectImage(await readFile(h.db.assets.get(sent)!.path)).location).toBe(false)
    const bodies = JSON.stringify(h.fake.responses.bodies.filter((b) => b.path === '/v1/responses'))
    expect(bodies).not.toContain(await b64(up.path))
    expect(bodies).toContain(await b64(h.db.assets.get(sent)!.path))
  })
})

// ─── The edit tool picks files from this turn and earlier ones only ────

describe('edit tool input lookup', () => {
  it('a message queued meanwhile, with another copy of the photo, never changes what goes', async () => {
    h = await chatHarness('review3b-queued')
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(64, 48, { gps: true }), 'gps.png')).asset
    const c1 = (await h.uploads.withoutLocation(up.id))!.asset
    const c2 = (await h.uploads.addCopy(c1.id, photo(32, 24), ['smaller'])).asset
    await h.chat.send(
      s.id,
      h.draft('edit this one', {
        chatModel: FAKECO_CHAT,
        attachments: [{ assetId: up.id, role: 'edit', sendAssetId: c1.id }]
      })
    )
    // Queued while the reply runs: the same photo, as another copy.
    await h.chat.send(
      s.id,
      h.draft('and this one later', {
        chatModel: FAKECO_CHAT,
        attachments: [{ assetId: up.id, role: 'edit', sendAssetId: c2.id, changes: ['smaller'] }]
      })
    )
    await h.idle(s.id)
    const first = h.fake.responses.bodies.find((b) => b.path === '/v1/images/edits')
    const seen = (first?.body.edit as { images: { sha: string }[] } | undefined)?.images
    expect(seen?.[0].sha).toBe(sha12(await readFile(c1.path)))
  })
})
