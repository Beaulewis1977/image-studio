// Phase 14c: keep everything outside the mask exactly. The composite and its
// check (pure JS), then the chat service with the fake servers only (never a
// real API). Keep runs only from a masked edit's card button, once its reply
// is finished and saved; the kept version is a second image (lineage keep),
// found again by that lineage (never a duplicate); it never runs by itself.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import * as zlib from 'node:zlib'
import { keptCheckLine, type KeepOutcome, type Message, type ReplyImage } from '../src/shared/chat'
import { changedOutside, keepOutsideMask, KEEP_SOFT_EDGE } from '../src/main/edits/keep'
import { encodePng, pngChunk, pngPixels, PNG_SIGNATURE } from '../src/main/edits/png'
import { SessionLog } from '../src/main/chat/session-log'
import { KEEP_IN_TRASH } from '../src/main/chat/service'
import type { Asset } from '../src/shared/entities'
import { chatHarness, type ChatHarness, type HarnessExtras } from './chat-harness'
import { jpegHeader, maskPng, photo } from './edit-fixtures'
import { called, pushed, until } from './until'

// zlib's synchronous inflate, counted (it works as usual): Keep never inflates text chunks.
vi.mock('node:zlib', async (importOriginal) => {
  const m = await importOriginal<typeof import('node:zlib')>()
  return { ...m, inflateSync: vi.fn(m.inflateSync) }
})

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

  it('reads only IHDR and eXIf: a compressed text chunk is never inflated', async () => {
    const ztxt = pngChunk(
      'zTXt',
      Buffer.concat([Buffer.from('Comment\0\0', 'latin1'), zlib.deflateSync(Buffer.alloc(1000))])
    )
    const withText = Buffer.concat([PNG_SIGNATURE, orig.subarray(8, 33), ztxt, orig.subarray(33)])
    vi.mocked(zlib.inflateSync).mockClear()
    expect((await keepOutsideMask(withText, mask, result)).ok).toBe(true)
    expect(zlib.inflateSync).not.toHaveBeenCalled()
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

describe('the check line (the card and the gallery’s details)', () => {
  it('names the copy that was sent; nothing extra for the file itself', () => {
    expect(keptCheckLine(1536, 'sent')).toBe(
      'Checked: 0 pixels changed outside the mask (1,536 compared).'
    )
    expect(keptCheckLine(1536, undefined)).toBe(
      'Checked: 0 pixels changed outside the mask (1,536 compared).'
    )
    expect(keptCheckLine(1536, 'png-copy')).toBe(
      'Checked: 0 pixels changed outside the mask (1,536 compared with the PNG copy that was sent).'
    )
    expect(keptCheckLine(1536, 'smaller-copy')).toBe(
      'Checked: 0 pixels changed outside the mask (1,536 compared with the smaller copy that was sent).'
    )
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
const keeps = () => h!.db.assets.list().filter((a) => a.lineage?.kind === 'keep')

/** Every keep started so far has ended (the app runs them one after another on this chain). */
const keepsEnded = (): Promise<unknown> =>
  (h!.chat as unknown as { keepChain: Promise<unknown> }).keepChain

/** A masked edit of a 64 × 48 photo (the fake answers 64 × 64). */
async function maskedEdit(
  name: string,
  o: { format?: string; mode?: 'direct' | 'chat'; extras?: HarnessExtras } = {}
) {
  h = await chatHarness(name, {}, o.extras ?? {})
  const s = h.chat.createSession()
  const bytes = photo(64, 48)
  const up = (await h.uploads.add(bytes, 'photo.png')).asset
  const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
  const d = h.draft('put a boat here', {
    mode: o.mode ?? 'direct',
    attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
  })
  await h.chat.send(s.id, { ...d, image: { ...d.image, format: o.format ?? 'png' } })
  const ms = await h.idle(s.id)
  const it = imageItems(reply(ms))[0]
  const press = (): Promise<KeepOutcome | null> => h!.chat.keepNow(it.assetId!)
  return { s, up, bytes, mask, ms, it, press }
}

describe('in a chat', () => {
  it('never runs by itself: the card’s button keeps it (lineage keep), checked against the file sent', async () => {
    const { up, bytes, mask, it, press } = await maskedEdit('keep-direct')
    // The reply is over (maskedEdit waits for it) and every keep started has
    // ended: nothing ran by itself.
    await keepsEnded()
    expect(keeps()).toEqual([])
    expect(h!.chat.keepInfo(it.assetId!)).toEqual({ masked: true })
    const r = await press()
    expect(r).toMatchObject({ checked: 32 * 48, comparedWith: 'sent' })
    const keptId = (r as { keptId: string }).keptId
    const result = h!.db.assets.get(it.assetId!)!
    const keptAsset = h!.db.assets.get(keptId)!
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
    // The model's result is untouched; the card finds the kept version by its lineage.
    expect((await pngPixels(await readFile(result.path))).width).toBe(64)
    expect(h!.chat.keepInfo(it.assetId!)).toEqual({
      masked: true,
      keptId,
      checked: 32 * 48,
      comparedWith: 'sent'
    })
  })

  it('a JPEG that went as its PNG copy: the card is told it was compared with that copy', async () => {
    h = await chatHarness('keep-png-copy')
    const s = h.chat.createSession()
    const jpeg = (await h.uploads.add(jpegHeader(), 'frame.jpg')).asset
    const mask = await h.uploads.saveLayer('mask', jpeg.id, maskPng(40, 30))
    const copy = (await h.uploads.addCopy(jpeg.id, photo(40, 30, { seed: 5 }), ['png'])).asset
    const d = h.draft('a gecko in the window', {
      mode: 'direct',
      attachments: [{ assetId: jpeg.id, role: 'edit', sendAssetId: copy.id, maskId: mask.id }]
    })
    await h.chat.send(s.id, { ...d, image: { ...d.image, format: 'png' } })
    const it = imageItems(reply(await h.idle(s.id)))[0]
    expect(h.db.assets.get(it.assetId!)!.lineage).toMatchObject({ sentIds: [copy.id] })
    const r = (await h.chat.keepNow(it.assetId!)) as { keptId: string; comparedWith: string }
    expect(r).toMatchObject({ checked: 20 * 30, comparedWith: 'png-copy' })
    expect(h.db.assets.get(r.keptId)!.kept?.comparedWith).toBe('png-copy')
    expect(h.chat.keepInfo(it.assetId!)).toMatchObject({
      keptId: r.keptId,
      comparedWith: 'png-copy'
    })
    // Pressed again: the same words for the kept version that's there.
    expect(await h.chat.keepNow(it.assetId!)).toMatchObject({
      keptId: r.keptId,
      comparedWith: 'png-copy',
      already: true
    })
  })

  it('Chat mode: a masked edit always uses the app’s edit tool, so the button works there too', async () => {
    const { press, it: item } = await maskedEdit('keep-chat', { mode: 'chat' })
    const rs = h!.fake.responses.bodies.filter((b) => b.path === '/v1/responses')
    const forced = rs.find((b) => (b.body as { tool_choice?: unknown }).tool_choice)!
    expect((forced.body as { tool_choice: unknown }).tool_choice).toEqual({
      type: 'function',
      name: 'edit_image'
    })
    // The reply is over (maskedEdit waits for it) and every keep started has
    // ended: nothing ran by itself.
    await keepsEnded()
    expect(h!.chat.keepInfo(item.assetId!)).toEqual({ masked: true })
    expect(keeps()).toEqual([])
    expect(await press()).toMatchObject({ checked: 32 * 48 })
    expect(keeps()).toHaveLength(1)
  })

  it('pressed again: the kept version that’s there, never a second copy', async () => {
    const { press } = await maskedEdit('keep-again')
    const first = (await press()) as { keptId: string; checked: number }
    expect(await press()).toEqual({ ...first, already: true })
    expect(keeps()).toHaveLength(1)
  })

  it('one keep at a time across the app: two presses run one after the other, one copy', async () => {
    let active = 0
    let most = 0
    const { press } = await maskedEdit('keep-queue', {
      extras: {
        keepOutside: async (a, b, c) => {
          most = Math.max(most, ++active)
          // eslint-disable-next-line no-restricted-syntax -- a slow keep (50 ms) makes an overlap visible; one at a time passes however slow
          await new Promise((r) => setTimeout(r, 50))
          active--
          return keepOutsideMask(a, b, c)
        }
      }
    })
    const [x, y] = await Promise.all([press(), press()])
    expect(most).toBe(1)
    expect(x).not.toHaveProperty('already')
    expect(y).toHaveProperty('already', true)
    expect(keeps()).toHaveLength(1)
  })

  it('any image with mask lineage gets the button; without recorded hashes: "Not recorded"', async () => {
    const { it: item, press } = await maskedEdit('keep-unrecorded')
    const a = h!.db.assets.get(item.assetId!)!
    const { sentSha256: _s, maskSha256: _m, ...lineage } = a.lineage!
    h!.db.assets.put({ ...a, lineage })
    expect(h!.chat.keepInfo(a.id)).toEqual({ masked: true })
    expect(await press()).toEqual({ why: 'Not recorded' })
  })

  it('the image or mask changed after sending: not kept (only the exact bytes sent are used)', async () => {
    h = await chatHarness('keep-changed')
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(64, 48), 'photo.png')).asset
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    h.fake.setScenario('slow')
    const d = h.draft('put a boat here', {
      mode: 'direct',
      attachments: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
    })
    await h.chat.send(s.id, { ...d, image: { ...d.image, format: 'png' } })
    // The request is at the provider (held there): the file changes on disk meanwhile.
    await until(
      'the edit request at OpenAI',
      () => h!.fake.calls.some((c) => c.path.endsWith('/images/edits')),
      pushed(h.fake.calls)
    )
    await writeFile(h.db.assets.get(up.id)!.path, photo(64, 48, { seed: 9 }))
    const ms = await h.idle(s.id, 15_000)
    const it = imageItems(reply(ms))[0]
    expect(h.db.assets.get(it.assetId!)!.lineage).toMatchObject({
      sentSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      maskSha256: expect.stringMatching(/^[0-9a-f]{64}$/)
    })
    expect(await h.chat.keepNow(it.assetId!)).toEqual({
      why: 'The original changed after sending: not kept'
    })
    expect(keeps()).toEqual([])
  })

  it('a result that isn’t PNG, a keep step that throws, a failed check: why, nothing extra saved', async () => {
    const jpeg = await maskedEdit('keep-jpeg', { format: 'jpeg' })
    expect(await jpeg.press()).toEqual({ why: 'Not kept: the result wasn’t PNG.' })
    await h!.close()
    const thrown = await maskedEdit('keep-throws', {
      extras: {
        keepOutside: async () => {
          throw new Error('out of memory')
        }
      }
    })
    expect(await thrown.press()).toEqual({
      why: 'Not kept: out of memory. The model’s result is saved.'
    })
    expect(h!.db.assets.get(thrown.it.assetId!)).toBeTruthy()
    await h!.close()
    const check = await maskedEdit('keep-check', {
      extras: {
        keepOutside: async () => ({
          ok: false,
          why: 'The check failed: 3 pixels outside the mask changed.'
        })
      }
    })
    expect(await check.press()).toEqual({
      why: 'Not kept: The check failed: 3 pixels outside the mask changed. Only the model’s result is saved.'
    })
    expect(keeps()).toEqual([])
  })

  it('a kept version in the Trash: says so, never a second copy', async () => {
    const trashed: Asset[] = []
    const { press } = await maskedEdit('keep-trash', { extras: { trashedAssets: () => trashed } })
    const r = (await press()) as { keptId: string }
    // As if moved to the Trash: out of the gallery, into the Trash's records.
    trashed.push(h!.db.assets.get(r.keptId)!)
    h!.db.assets.remove(r.keptId)
    expect(await press()).toEqual({ why: KEEP_IN_TRASH })
    expect(keeps()).toEqual([])
  })

  it('Regenerate on a masked edit records what it sent too, so its card can keep', async () => {
    const { s } = await maskedEdit('keep-regen')
    const edited = imageItems(reply(await h!.messages(s.id)))[0].assetId!
    await h!.chat.runAction(s.id, h!.chat.defaults(s.id), { kind: 'regenerate', sourceId: edited })
    const m = reply(await h!.idle(s.id))
    const it = imageItems(m)[0]
    expect(it.assetId).not.toBe(edited)
    expect(h!.db.assets.get(it.assetId!)!.lineage).toMatchObject({
      kind: 'regenerate',
      sentSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      maskSha256: expect.stringMatching(/^[0-9a-f]{64}$/)
    })
    expect(h!.chat.keepInfo(it.assetId!)).toEqual({ masked: true })
    expect(await h!.chat.keepNow(it.assetId!)).toMatchObject({ checked: 32 * 48 })
  })

  /**
   * Its reply running again (as a Retry would). The row is written and saved
   * before the spies go in, so no save of the test's own is still waiting (a
   * delayed save landing inside press() under load was the race): anything
   * the spies see is Keep's.
   */
  async function replyRunningAgain(s: { id: string }, ms: Message[]): Promise<void> {
    const rt = (h!.chat as unknown as { rts: Map<string, { log: SessionLog }> }).rts.get(s.id)!
    rt.log.put({ ...reply(ms), status: 'streaming' })
    await rt.log.flush()
  }

  function spyLog(): { touched: string[]; restore: () => void } {
    const touched: string[] = []
    const spies = (['get', 'list', 'put', 'flush', 'appendText'] as const).map((k) => {
      const orig = SessionLog.prototype[k] as (...a: unknown[]) => unknown
      return vi.spyOn(SessionLog.prototype, k).mockImplementation(function (
        this: SessionLog,
        ...a: unknown[]
      ) {
        touched.push(k)
        return orig.apply(this, a)
      } as never)
    })
    return { touched, restore: () => spies.forEach((x) => x.mockRestore()) }
  }

  it('independent of the reply: never reads or writes the chat log, even while the reply runs again', async () => {
    const { s, ms, press } = await maskedEdit('keep-no-log')
    await replyRunningAgain(s, ms)
    const { touched, restore } = spyLog()
    try {
      expect(await press()).toMatchObject({ checked: 32 * 48 })
    } finally {
      restore()
    }
    expect(touched).toEqual([])
    expect(keeps()).toHaveLength(1)
  })

  it('never touches the chat log however long Keep takes (a slow PC)', async () => {
    const { s, ms, press } = await maskedEdit('keep-no-log-slow', {
      extras: {
        // Longer than the chat log's delayed save (250 ms).
        keepOutside: async (a, b, c) => {
          // eslint-disable-next-line no-restricted-syntax -- the clock is what's tested: a Keep slower than the chat log's 250 ms text-save timer
          await new Promise((r) => setTimeout(r, 400))
          return keepOutsideMask(a, b, c)
        }
      }
    })
    await replyRunningAgain(s, ms)
    const { touched, restore } = spyLog()
    try {
      expect(await press()).toMatchObject({ checked: 32 * 48 })
    } finally {
      restore()
    }
    expect(touched).toEqual([])
    expect(keeps()).toHaveLength(1)
  })

  it('the app closing mid-keep: the reply stays finished, nothing runs on restart', async () => {
    let runs = 0
    let started!: () => void
    const running = new Promise<void>((r) => (started = r))
    // The keep is held until the app has started closing (not for a time).
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const { s, it, press } = await maskedEdit('keep-close', {
      extras: {
        keepOutside: async (a, b, c) => {
          runs++
          started()
          await held
          return keepOutsideMask(a, b, c)
        }
      }
    })
    const pressed = press()
    await running
    const old = h!.chat
    const closing = until(
      'the app to start closing',
      () => (old as unknown as { closing: boolean }).closing,
      called(old, 'close')
    ).then(release)
    await h!.restart()
    await closing
    expect(await pressed).toBeNull()
    expect(reply(await h!.messages(s.id)).status).toBe('done')
    // Nothing landed (it was closing before the save); the card shows the button again.
    expect(h!.chat.keepInfo(it.assetId!)).toEqual({ masked: true })
    // The restart is over and every keep the new app started has ended: none ran again.
    await keepsEnded()
    expect(runs).toBe(1)
  })
})
