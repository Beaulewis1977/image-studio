// Phase 14c: keep everything outside the mask exactly. The composite and its
// check (pure JS), then the chat service with the fake servers only (never a
// real API): the model's result is saved first and stays whatever happens;
// the kept version is a second image (lineage keep); a failed or cut-short
// keep says why and is never retried.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import type { Message, ReplyImage } from '../src/shared/chat'
import { changedOutside, keepOutsideMask, KEEP_SOFT_EDGE } from '../src/main/edits/keep'
import { encodePng, pngChunk, pngPixels, PNG_SIGNATURE } from '../src/main/edits/png'
import { messagesPath, SessionLog } from '../src/main/chat/session-log'
import { chatHarness, type ChatHarness, type HarnessExtras } from './chat-harness'
import { maskPng, photo } from './edit-fixtures'

type Px = [number, number, number, number]
const px = (data: Uint8Array, w: number, x: number, y: number): Px =>
  [...data.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)] as Px

describe('the composite and its check', () => {
  // A 32 × 16 original: opaque, fully transparent (with colour) and half transparent stripes.
  const orig = encodePng(32, 16, (x, y) =>
    y < 6 ? [x * 7, y * 9, 33, 255] : y < 11 ? [200, x, 7, 0] : [x, 250, y, 128]
  )
  const result = encodePng(32, 16, () => [1, 2, 3, 255])
  // Painted (change here) where x < 16.
  const mask = maskPng(32, 16, 0.5)

  it('outside the mask: every pixel identical in all four channels; the soft edge stays inside', async () => {
    const k = await keepOutsideMask(orig, mask, result)
    if (!k.ok) throw new Error(k.why)
    expect(k.checked).toBe(16 * 16)
    const a = await pngPixels(orig)
    const b = await pngPixels(k.bytes)
    for (let y = 0; y < 16; y++)
      for (let x = 16; x < 32; x++) expect(px(b.data, 32, x, y)).toEqual(px(a.data, 32, x, y))
    // Deep inside: the result. Next to the edge (inside): blended, never the original's.
    expect(px(b.data, 32, 0, 3)).toEqual([1, 2, 3, 255])
    expect(px(b.data, 32, 16 - KEEP_SOFT_EDGE, 3)).toEqual([1, 2, 3, 255])
    expect(px(b.data, 32, 15, 3)).not.toEqual(px(a.data, 32, 15, 3))
    expect(px(b.data, 32, 15, 3)).not.toEqual([1, 2, 3, 255])
  })

  it('a result of another size is resized (inside the mask only); still exact outside', async () => {
    const big = encodePng(64, 64, () => [9, 9, 9, 255])
    const k = await keepOutsideMask(orig, mask, big)
    if (!k.ok) throw new Error(k.why)
    expect(k.resized).toBe(true)
    expect([k.width, k.height]).toEqual([32, 16])
    const a = await pngPixels(orig)
    const b = await pngPixels(k.bytes)
    for (let y = 0; y < 16; y++)
      for (let x = 16; x < 32; x++) expect(px(b.data, 32, x, y)).toEqual(px(a.data, 32, x, y))
  })

  it('the check counts any difference outside the mask (a forced one fails)', async () => {
    const a = await pngPixels(orig)
    const painted = new Uint8Array(32 * 16).map((_, i) => (i % 32 < 16 ? 1 : 0))
    const tampered = new Uint8Array(a.data)
    expect(await changedOutside(a.data, tampered, painted)).toBe(0)
    tampered[(3 * 32 + 20) * 4 + 3] ^= 1 // one alpha bit, outside
    expect(await changedOutside(a.data, tampered, painted)).toBe(1)
    tampered[(3 * 32 + 2) * 4] ^= 1 // inside: not counted
    expect(await changedOutside(a.data, tampered, painted)).toBe(1)
  })

  it('refuses what it can’t keep exactly, with a reason', async () => {
    const jpegish = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
    expect(await keepOutsideMask(orig, mask, jpegish)).toMatchObject({
      ok: false,
      why: /wasn’t PNG/
    })
    expect(await keepOutsideMask(orig, maskPng(16, 16), result)).toMatchObject({
      ok: false,
      why: /size/
    })
    // An EXIF orientation (6: rotated) on the image that was sent: never guessed.
    const tiff = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01,
      0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
    ])
    const rotated = Buffer.concat([
      PNG_SIGNATURE,
      orig.subarray(8, 33),
      pngChunk('eXIf', tiff),
      orig.subarray(33)
    ])
    expect(await keepOutsideMask(rotated, mask, result)).toMatchObject({
      ok: false,
      why: /orientation/
    })
  })
})

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const imageItems = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')

/** A masked Direct edit of a 64 × 48 photo (the fake answers 64 × 64), with keep as asked. */
async function maskedEdit(
  name: string,
  o: { keep?: boolean; format?: string; mode?: 'direct' | 'chat'; extras?: HarnessExtras } = {}
) {
  h = await chatHarness(name, {}, o.extras ?? {})
  const s = h.chat.createSession()
  const bytes = photo(64, 48)
  const up = (await h.uploads.add(bytes, 'photo.png')).asset
  const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
  const d = h.draft('put a boat here', {
    mode: o.mode ?? 'direct',
    attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }],
    ...(o.keep === false ? {} : { keep: true })
  })
  await h.chat.send(s.id, { ...d, image: { ...d.image, format: o.format ?? 'png' } })
  const ms = await h.idle(s.id)
  return { s, up, bytes, mask, ms }
}

/** Wait until the image's keep has finished (it runs after the reply is done). */
async function kept(x: ChatHarness, sid: string): Promise<ReplyImage> {
  for (let i = 0; i < 200; i++) {
    const it = imageItems(reply(await x.messages(sid)))[0]
    if (it?.keep) return it
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('keep never finished')
}

describe('in a chat', () => {
  it('Direct: the result first, then the kept version (lineage keep), checked against the file sent', async () => {
    const { s, up, bytes, mask, ms } = await maskedEdit('keep-direct')
    expect(reply(ms).status).toBe('done')
    const it = await kept(h!, s.id)
    expect(it.keep).toMatchObject({ state: 'kept', checked: 32 * 48 })
    const result = h!.db.assets.get(it.assetId!)!
    const keptAsset = h!.db.assets.get(it.keep!.keptId!)!
    expect(result.lineage?.kind).toBe('mask')
    expect(keptAsset.lineage).toMatchObject({
      kind: 'keep',
      parentId: result.id,
      inputIds: [result.id, up.id],
      maskId: mask.id
    })
    // The fake answers 64 × 64: resized inside the mask, kept at the size that was sent.
    expect(keptAsset.kept).toEqual({ checked: 32 * 48, comparedWith: 'sent', resized: true })
    expect([keptAsset.width, keptAsset.height]).toEqual([64, 48])
    expect(keptAsset.cost).toBeUndefined()
    const a = await pngPixels(bytes)
    const b = await pngPixels(await readFile(keptAsset.path))
    for (let y = 0; y < 48; y++)
      for (let x = 32; x < 64; x++) expect(px(b.data, 64, x, y)).toEqual(px(a.data, 64, x, y))
    // The model's result is untouched.
    expect((await pngPixels(await readFile(result.path))).width).toBe(64)
  })

  it('Chat mode: a masked edit always uses the app’s edit tool, so it’s kept too', async () => {
    const { s } = await maskedEdit('keep-chat', { mode: 'chat' })
    const rs = h!.fake.responses.bodies.filter((b) => b.path === '/v1/responses')
    const forced = rs.find((b) => (b.body as { tool_choice?: unknown }).tool_choice)!
    expect((forced.body as { tool_choice: unknown }).tool_choice).toEqual({
      type: 'function',
      name: 'edit_image'
    })
    const it = await kept(h!, s.id)
    expect(it.keep?.state).toBe('kept')
    expect(h!.db.assets.get(it.keep!.keptId!)!.lineage?.kind).toBe('keep')
  })

  it('off: nothing more is made; the card’s button keeps it, and again says so (never a second copy)', async () => {
    const { s, ms } = await maskedEdit('keep-off', { keep: false })
    const it = imageItems(reply(ms))[0]
    expect(it.keep).toBeUndefined()
    expect(it.masked).toBe(true)
    expect(h!.db.assets.list().filter((a) => a.lineage?.kind === 'keep')).toEqual([])
    const first = await h!.chat.keepNow(s.id, reply(ms).id, it.key)
    expect(first).toMatchObject({ keep: { state: 'kept', checked: 32 * 48 } })
    expect(first?.already).toBeUndefined()
    const again = await h!.chat.keepNow(s.id, reply(ms).id, it.key)
    expect(again).toEqual({ keep: first!.keep, already: true })
    expect(h!.db.assets.list().filter((a) => a.lineage?.kind === 'keep')).toHaveLength(1)
  })

  it('one keep at a time across the app: two presses run one after the other, one copy', async () => {
    let active = 0
    let most = 0
    const { s, ms } = await maskedEdit('keep-queue', {
      keep: false,
      extras: {
        keepOutside: async (a, b, c) => {
          most = Math.max(most, ++active)
          await new Promise((r) => setTimeout(r, 50))
          active--
          return keepOutsideMask(a, b, c)
        }
      }
    })
    const key = imageItems(reply(ms))[0].key
    const [x, y] = await Promise.all([
      h!.chat.keepNow(s.id, reply(ms).id, key),
      h!.chat.keepNow(s.id, reply(ms).id, key)
    ])
    expect(most).toBe(1)
    expect(x?.already).toBeUndefined()
    expect(y?.already).toBe(true)
    expect(h!.db.assets.list().filter((a) => a.lineage?.kind === 'keep')).toHaveLength(1)
  })

  it('nothing recorded when it was sent: "Not recorded"', async () => {
    const { s, ms } = await maskedEdit('keep-unrecorded', { keep: false })
    const it = imageItems(reply(ms))[0]
    const a = h!.db.assets.get(it.assetId!)!
    const { sentSha256: _s, maskSha256: _m, ...lineage } = a.lineage!
    h!.db.assets.put({ ...a, lineage })
    expect(await h!.chat.keepNow(s.id, reply(ms).id, it.key)).toEqual({
      keep: { state: 'skipped', why: 'Not recorded' }
    })
  })

  it('a result that isn’t PNG: sent as asked, not kept, and the card says so', async () => {
    const { s } = await maskedEdit('keep-jpeg', { format: 'jpeg' })
    const it = await kept(h!, s.id)
    expect(it.keep).toEqual({ state: 'skipped', why: 'Not kept: the result wasn’t PNG.' })
    expect(h!.db.assets.list().filter((a) => a.lineage?.kind === 'keep')).toEqual([])
  })

  it('a keep step that throws: the result stays saved, the message finished, the card says why', async () => {
    const { s, ms } = await maskedEdit('keep-throws', {
      extras: {
        keepOutside: async () => {
          throw new Error('out of memory')
        }
      }
    })
    expect(reply(ms).status).toBe('done')
    const it = await kept(h!, s.id)
    expect(it.status).toBe('done')
    expect(h!.db.assets.get(it.assetId!)).toBeTruthy()
    expect(it.keep).toEqual({
      state: 'failed',
      why: 'Not kept: out of memory. The model’s result is saved.'
    })
    expect(h!.db.assets.list().filter((a) => a.lineage?.kind === 'keep')).toEqual([])
  })

  it('a failed check saves nothing extra', async () => {
    const { s } = await maskedEdit('keep-check', {
      extras: {
        keepOutside: async () => ({
          ok: false,
          why: 'The check failed: 3 pixels outside the mask changed.'
        })
      }
    })
    const it = await kept(h!, s.id)
    expect(it.keep?.state).toBe('failed')
    expect(it.keep?.why).toContain('3 pixels outside the mask changed')
    expect(h!.db.assets.list().filter((a) => a.lineage?.kind === 'keep')).toEqual([])
  })

  it('the image or mask changed after sending: not kept (only the exact bytes sent are used)', async () => {
    h = await chatHarness('keep-changed')
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(64, 48), 'photo.png')).asset
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    h.fake.setScenario('slow')
    const d = h.draft('put a boat here', {
      mode: 'direct',
      attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }],
      keep: true
    })
    await h.chat.send(s.id, { ...d, image: { ...d.image, format: 'png' } })
    // The request is at the provider (held there): the file changes on disk meanwhile.
    for (let i = 0; i < 200 && !h.fake.calls.some((c) => c.path.endsWith('/images/edits')); i++)
      await new Promise((r) => setTimeout(r, 10))
    await writeFile(h.db.assets.get(up.id)!.path, photo(64, 48, { seed: 9 }))
    await h.idle(s.id, 15_000)
    const it = await kept(h, s.id)
    expect(it.keep).toEqual({
      state: 'skipped',
      why: 'The original changed after sending: not kept'
    })
    expect(h.db.assets.list().filter((a) => a.lineage?.kind === 'keep')).toEqual([])
    // What was sent is recorded with the result.
    expect(h.db.assets.get(it.assetId!)!.lineage).toMatchObject({
      sentSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      maskSha256: expect.stringMatching(/^[0-9a-f]{64}$/)
    })
  })

  it('starts only once the reply is finished and on disk (Direct and Chat)', async () => {
    for (const mode of ['direct', 'chat'] as const) {
      const seen: (string | undefined)[] = []
      const { s } = await maskedEdit(`keep-order-${mode}`, {
        mode,
        extras: {
          keepOutside: async () => {
            // The reply as it is on disk when the keep starts.
            const sid = h!.db.sessions.list()[0].id
            const rows = (await readFile(messagesPath(h!.dataDir, sid), 'utf8'))
              .split(/\r?\n/)
              .filter(Boolean)
              .map((l) => JSON.parse(l) as { t: string; m?: Message })
            const last = rows.filter((r) => r.m?.role === 'assistant').at(-1)
            seen.push(last?.m?.status)
            return { ok: false, why: 'x' }
          }
        }
      })
      await kept(h!, s.id)
      expect(seen).toEqual(['done'])
      await h!.close()
      h = undefined
    }
  })

  it('the reply’s last write failing: nothing starts (the card’s button does it)', async () => {
    let runs = 0
    const flush = SessionLog.prototype.flush
    // Every write fails once the turn has ended (the reply is done in memory, none is live):
    // the last write of the reply.
    const live = (): boolean =>
      [...(h!.chat as unknown as { rts: Map<string, { live?: unknown }> }).rts.values()].some(
        (r) => r.live
      )
    const spy = vi.spyOn(SessionLog.prototype, 'flush').mockImplementation(function (
      this: SessionLog
    ) {
      return !live() && this.list().some((m) => m.role === 'assistant' && m.status === 'done')
        ? Promise.reject(new Error('disk full'))
        : flush.call(this)
    })
    try {
      const { s } = await maskedEdit('keep-flush', {
        extras: {
          keepOutside: async (a, b, c) => {
            runs++
            return keepOutsideMask(a, b, c)
          }
        }
      })
      await new Promise((r) => setTimeout(r, 200))
      const m = reply(await h!.messages(s.id))
      expect(m.status).toBe('done')
      expect(runs).toBe(0)
      expect(imageItems(m)[0].keep).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  })

  it('the app closing mid-keep: the reply stays finished, nothing is written, nothing runs again', async () => {
    let runs = 0
    let started!: () => void
    const running = new Promise<void>((r) => (started = r))
    const { s } = await maskedEdit('keep-close', {
      extras: {
        keepOutside: async (a, b, c) => {
          runs++
          started()
          await new Promise((r) => setTimeout(r, 200))
          return keepOutsideMask(a, b, c)
        }
      }
    })
    await running
    await h!.restart()
    const m = reply(await h!.messages(s.id))
    expect(m.status).toBe('done')
    // The card shows the button (no keep written); nothing starts after the restart.
    expect(imageItems(m)[0].keep).toBeUndefined()
    expect(imageItems(m)[0].masked).toBe(true)
    await new Promise((r) => setTimeout(r, 200))
    expect(runs).toBe(1)
  })
})
