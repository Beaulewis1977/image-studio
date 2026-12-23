// Regression tests from the PR #4 reviews: paid work is never repeated or
// counted twice after a restart, a reply that can't be saved keeps its
// journal entry open, the daily cap holds for every request (follow-up rounds
// too) without counting an estimate twice, interrupted moves into the library
// are put right against the folder they were going to, older images stay
// reachable after the library folder changes, and Direct mode says when fewer
// images came back. Fake servers only (never a real API).

import { DEFAULT_SETTINGS } from '../src/shared/types'
import { link, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { JobJournal, type JobRecord } from '../src/main/chat/jobs'
import { requestSize } from '../src/main/chat/service'
import { messagesPath, SessionLog } from '../src/main/chat/session-log'
import { SpendLedger } from '../src/main/chat/spend'
import { ZERO_COST } from '../src/shared/providers/types'
import { ProviderError } from '../src/main/providers/types'
import { gate } from '../src/shared/gate'
import { OpenAIClient } from '../src/main/providers/openai/client'
import {
  boundChat,
  boundImage,
  estimateChat,
  estimateImage,
  imageInputTokenBound,
  openaiPrices
} from '../src/main/providers/openai/prices'
import { costOf } from '../src/shared/pricing'
import {
  chatHarness,
  FAKECO_IMAGE,
  OPENAI_CHAT,
  OPENAI_IMAGE,
  type ChatHarness
} from './chat-harness'
import { makeTemp, removeTemp } from './helpers'
import { chatChanged, pushed, until, untilChat, untilJob } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const responsePosts = (x: ChatHarness): number =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').length
const fakecoJobs = (x: ChatHarness): number =>
  x.fakeco.calls.filter((c) => c.method === 'POST' && c.path === '/v2/jobs').length

/** Hold Fakeco's image request until `release()` (its job is under way meanwhile). */
function holdFakecoImage(x: ChatHarness): { started: Promise<void>; release: () => void } {
  const ops = x.registry.get('fakeco')!.image!
  const run = ops.run.bind(ops)
  let release!: () => void
  let started!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const begun = new Promise<void>((r) => (started = r))
  vi.spyOn(ops, 'run').mockImplementation(async (req, ctx) => {
    started()
    await gate
    return run(req, ctx)
  })
  return { started: begun, release }
}

describe('restart: paid work is never repeated or counted twice', () => {
  it('an older chat round and a tool call left open: neither runs again, and nothing is counted twice', async () => {
    h = await chatHarness('review-older-round')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    expect(tools(a)[0]).toMatchObject({ status: 'done' })
    const jobs = h.jobs.forMessage(a.id).sort((x, y) => x.createdAt - y.createdAt)
    expect(jobs.map((j) => j.op)).toEqual(['chat', 'image', 'chat'])
    // As if the app crashed during the image job: the first round and the tool
    // call are still open in the journal, the second round never happened, and
    // the reply on disk doesn't know yet what was counted.
    const [round0, tool] = jobs
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      [round0, tool]
        .map((j): JobRecord => ({ ...j, state: 'running' }))
        .map((j) => JSON.stringify({ t: 'job', j }))
        .join('\n') + '\n'
    )
    const onDisk: Message = { ...a, status: 'streaming', costJobs: undefined, cost: undefined }
    const user = (await h.messages(s.id)).find((m) => m.id === a.replyTo)!
    await h.chat.flush()
    const posts = responsePosts(h)
    const submitted = fakecoJobs(h)
    const spent = h.spend.today().spent
    await h.restart()
    await writeFile(
      messagesPath(h.dataDir, s.id),
      [user, onDisk].map((m) => JSON.stringify({ t: 'put', m })).join('\n') + '\n'
    )
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'done')
    await h.idle(s.id)
    // The older round wasn't picked up (its tool call didn't run again), and the
    // image job was checked and downloaded, not submitted again.
    expect(h.jobs.get(round0.id)?.state).toBe('done')
    expect(responsePosts(h)).toBe(posts)
    expect(fakecoJobs(h)).toBe(submitted)
    // Counted once (the ledger knows each request by its journal id).
    expect(h.spend.today().spent).toBeCloseTo(spent, 9)
    const again = reply(await h.messages(s.id))
    expect(images(again).some((i) => i.status === 'done')).toBe(true)
  })

  it('a request already counted in the reply isn’t picked up again', async () => {
    h = await chatHarness('review-counted')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a lighthouse', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    const tool = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    expect(a.costJobs).toContain(tool.id)
    // Only closing its journal entry didn't make it to disk.
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      JSON.stringify({ t: 'job', j: { ...tool, state: 'running' } }) + '\n'
    )
    const checks = h.fakeco.calls.length
    const spent = h.spend.today().spent
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'done')
    expect(h.fakeco.calls.length).toBe(checks)
    expect(h.spend.today().spent).toBeCloseTo(spent, 9)
    expect(reply(await h.messages(s.id)).cost?.usd).toBeCloseTo(a.cost!.usd, 9)
  })

  it('the spend ledger counts a request once, also after it’s read back', async () => {
    const dir = await makeTemp('review-ledger')
    try {
      const path = SpendLedger.pathIn(dir)
      await mkdir(join(dir, 'db'), { recursive: true })
      const l = new SpendLedger(path, () => [dir])
      await l.load()
      const cost = { ...ZERO_COST, usd: 0.25, lines: [] }
      expect(await l.add(cost, { openai: 0.25 }, 's', 'm', 'job-1')).toBe(true)
      expect(await l.add(cost, { openai: 0.25 }, 's', 'm', 'job-1')).toBe(false)
      expect(l.today().spent).toBeCloseTo(0.25, 9)
      // A duplicate row (written by an older version) doesn't count twice either.
      await writeFile(path, (await readFile(path, 'utf8')).repeat(2))
      const back = new SpendLedger(path, () => [dir])
      await back.load()
      expect(back.today().spent).toBeCloseTo(0.25, 9)
      expect(await back.add(cost, { openai: 0.25 }, 's', 'm', 'job-1')).toBe(false)
    } finally {
      await removeTemp(dir)
    }
  })
})

describe('a reply that can’t be saved keeps its paid request open', () => {
  it('the journal entry stays open until the reply is on disk, then closes without paying again', async () => {
    h = await chatHarness('review-flush-fails')
    const s = h.chat.createSession()
    const ops = h.registry.get('fakeco')!.image!
    const run = ops.run.bind(ops)
    let flushes: ReturnType<typeof vi.spyOn> | undefined
    vi.spyOn(ops, 'run').mockImplementation(async (req, ctx) => {
      const out = await run(req, ctx)
      // The disk fills up just as the image comes back.
      flushes = vi.spyOn(SessionLog.prototype, 'flush').mockRejectedValue(new Error('disk full'))
      return out
    })
    await h.chat.send(s.id, h.draft('Make a picture of a red kite', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    const tool = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    expect(tool.state).toBe('running')
    const submitted = fakecoJobs(h)
    const spent = h.spend.today().spent
    // The disk is fine again; the app restarts (what's in memory is saved on the way out).
    flushes!.mockRestore()
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'done')
    expect(fakecoJobs(h)).toBe(submitted)
    expect(h.spend.today().spent).toBeCloseTo(spent, 9)
  })
})

describe('the daily cap holds for every request', () => {
  it('holds only the request under way (not the turn’s estimate too), and stops a follow-up the cap no longer allows', async () => {
    h = await chatHarness('review-cap-rounds', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 100 } }
    })
    const hold = holdFakecoImage(h)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    await hold.started
    const live = reply(await h.messages(s.id))
    const tool = tools(live)[0]
    expect(tool.estimate!.usd).toBeGreaterThan(0)
    // While the image is made, only its own estimate is held (the first round
    // was counted when it finished, and the turn's estimate was let go).
    const today = h.spend.today()
    expect(today.reserved).toBeCloseTo(tool.estimate!.usd, 9)
    expect(today.spent).toBeGreaterThan(0)
    // The cap leaves room for this image, and nothing more.
    h.settings.spending.dailyCap = { enabled: true, usd: today.spent + today.reserved }
    hold.release()
    const a = reply(await h.idle(s.id))
    expect(tools(a)[0]).toMatchObject({ status: 'done' })
    expect(images(a)[0]).toMatchObject({ status: 'done' })
    // The chat model wasn't asked to go on (that request would pass the cap).
    expect(responsePosts(h)).toBe(1)
    expect(a.notices?.join(' ')).toMatch(/wasn’t asked to go on/)
    expect(h.spend.today().reserved).toBe(0)
  })

  it('a follow-up round is sent when the cap allows it (and nothing stays held)', async () => {
    h = await chatHarness('review-cap-ok', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 100 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(responsePosts(h)).toBe(2)
    expect(h.spend.today().reserved).toBe(0)
    // The reply's cost is what its three requests counted.
    expect(a.costJobs).toHaveLength(3)
    expect(a.cost!.usd).toBeCloseTo(h.spend.today().spent, 9)
  })
})

describe('moves into the library that were cut short', () => {
  async function pendingImage(x: ChatHarness): Promise<string> {
    await writeFile(x.library, 'not a folder')
    const s = x.chat.createSession()
    await x.chat.send(s.id, x.draft('Draw a red fox'))
    const img = images(reply(await x.idle(s.id)))[0]
    expect(img).toMatchObject({ waitingForLibrary: true })
    await rm(x.library)
    return img.assetId!
  }

  it('stopped after linking the new name: put right against the folder it was going to, even after choosing another', async () => {
    h = await chatHarness('review-move-link')
    const id = await pendingImage(h)
    const asset = h.db.assets.get(id)!
    const oldLib = h.library
    await mkdir(oldLib, { recursive: true })
    const target = join(oldLib, 'fox.png')
    // The move's first step (the new name) happened; the staged name is still there.
    await link(asset.path, target)
    h.db.assets.put({ ...asset, placingTo: target, placingRoot: oldLib })
    await h.db.assets.flush()
    // You chose another library folder before the app started again.
    const newLib = join(h.dir, 'library-2')
    await mkdir(newLib)
    h.setLibrary(newLib)
    expect(await h.images.retryPending()).toBe(1)
    const fixed = h.db.assets.get(id)!
    expect(fixed).toMatchObject({ path: target, libraryRoot: oldLib })
    expect(fixed.pending).toBeUndefined()
    expect(fixed.placingTo).toBeUndefined()
    // Only the app's own staged name went; the image is in the library and still shown.
    await expect(stat(asset.path)).rejects.toThrow()
    expect((await stat(target)).isFile()).toBe(true)
    expect(await h.images.fileOf(id)).toMatchObject({ path: target })
  })

  it('a destination outside the folder it was going to is never trusted: the staged copy stays and is placed again', async () => {
    h = await chatHarness('review-move-outside')
    const id = await pendingImage(h)
    const asset = h.db.assets.get(id)!
    await mkdir(h.library, { recursive: true })
    const elsewhere = join(h.dir, 'elsewhere')
    await mkdir(elsewhere)
    const target = join(elsewhere, 'fox.png')
    await link(asset.path, target)
    h.db.assets.put({ ...asset, placingTo: target, placingRoot: h.library })
    await h.db.assets.flush()
    expect(await h.images.retryPending()).toBe(1)
    const placed = h.db.assets.get(id)!
    expect(placed.path.startsWith(h.library)).toBe(true)
    expect(placed.placingTo).toBeUndefined()
    // Someone else's name is left alone.
    expect((await stat(target)).isFile()).toBe(true)
  })

  it('images saved before the folder was recorded stay reachable after choosing another folder', async () => {
    h = await chatHarness('review-old-root')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a heron'))
    const id = images(reply(await h.idle(s.id)))[0].assetId!
    const a = h.db.assets.get(id)!
    expect(a.libraryRoot).toBe(h.library)
    // A record from before libraryRoot existed.
    const old = { ...a }
    delete old.libraryRoot
    h.db.assets.put(old)
    expect(await h.images.rememberLibraryRoots()).toBe(1)
    const newLib = join(h.dir, 'library-2')
    await mkdir(newLib)
    h.setLibrary(newLib)
    expect(await h.images.fileOf(id)).toMatchObject({ path: a.path })
  })
})

describe('Direct mode keeps what came back', () => {
  it('a stream that ends normally with fewer images says so', async () => {
    h = await chatHarness('review-direct-short')
    h.key.value = 'sk-fake-short_images-directdirect01'
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('three owls', {
        mode: 'direct',
        imageModel: OPENAI_IMAGE,
        image: { ...h.draft('').image, count: 3 }
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(a.notices?.join(' ')).toMatch(/Only 1 of 3 images came back/)
  })

  it('a stream that fails after the first image keeps it, says so, and counts it', async () => {
    h = await chatHarness('review-direct-cut')
    h.key.value = 'sk-fake-cut_images-directdirect01'
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('two owls', {
        mode: 'direct',
        imageModel: OPENAI_IMAGE,
        image: { ...h.draft('').image, count: 2 }
      })
    )
    const a = reply(await h.idle(s.id))
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(a.notices?.join(' ')).toMatch(/Only 1 of 2 images arrived/)
    expect(h.spend.today().spent).toBeGreaterThan(0)
  })
})

/**
 * The app stops just as a journal entry would close "done": that close, and
 * every chat save after it, never reaches the disk.
 */
function crashBeforeClosing(): void {
  const end = JobJournal.prototype.end
  vi.spyOn(JobJournal.prototype, 'end').mockImplementation(function (
    this: JobJournal,
    id: string,
    state: Parameters<JobJournal['end']>[1]
  ) {
    if (state !== 'done') return end.call(this, id, state)
    vi.spyOn(SessionLog.prototype, 'flush').mockRejectedValue(new Error('the app stopped'))
    return Promise.resolve()
  })
}

describe('a finished reply stays finished across a crash', () => {
  it('its last request saves “done” before its journal entry closes: no Retry, nothing sent again', async () => {
    h = await chatHarness('review-final-status')
    const s = h.chat.createSession()
    crashBeforeClosing()
    await h.chat.send(s.id, h.draft('Draw a kite'))
    const a = reply(await h.idle(s.id))
    const job = h.jobs.forMessage(a.id)[0]
    expect(h.jobs.get(job.id)?.state).toBe('running')
    const posts = responsePosts(h)
    // The app starts again from what's on disk (still unable to save, so nothing after the crash gets in).
    await h.restart()
    await h.chat.recover()
    await untilChat(h.chat, s.id, async () => reply(await h!.messages(s.id)).status !== 'streaming')
    const back = reply(await h.messages(s.id))
    expect(back.status).toBe('done')
    expect(back.charged).toBeUndefined()
    expect(responsePosts(h)).toBe(posts)
  })

  it('a reply that stopped between requests (one counted, the next not sent) is interrupted, not stuck', async () => {
    h = await chatHarness('review-between')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    const user = (await h.messages(s.id)).find((m) => m.id === a.replyTo)!
    const tool = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    await h.restart()
    // On disk: the tool call was counted and saved, its entry still open, the reply under way.
    await writeFile(
      messagesPath(h.dataDir, s.id),
      [user, { ...a, status: 'streaming' }].map((m) => JSON.stringify({ t: 'put', m })).join('\n') +
        '\n'
    )
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      JSON.stringify({ t: 'job', j: { ...tool, state: 'running' } }) + '\n'
    )
    const submitted = fakecoJobs(h)
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'done')
    expect(reply(await h.messages(s.id))).toMatchObject({ status: 'interrupted', charged: 'maybe' })
    expect(fakecoJobs(h)).toBe(submitted)
  })
})

describe('a charge that can’t be written keeps its request open', () => {
  it('the spend counts today, and is written when the request is settled again after a restart', async () => {
    h = await chatHarness('review-ledger-fails')
    const hold = holdFakecoImage(h)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    await hold.started
    // The spending file can't be written (a folder is in its place).
    const path = SpendLedger.pathIn(h.dataDir)
    await rename(path, `${path}.away`)
    await mkdir(path)
    hold.release()
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    const tool = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    expect(h.jobs.get(tool.id)?.state).toBe('running')
    const spent = h.spend.today().spent
    expect(spent).toBeGreaterThan(0)
    await rm(path, { recursive: true })
    await rename(`${path}.away`, path)
    const submitted = fakecoJobs(h)
    await h.restart()
    // Not on disk yet: only the first round counts until the tool call is settled again.
    expect(h.spend.today().spent).toBeLessThan(spent)
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'done')
    expect(h.spend.today().spent).toBeCloseTo(spent, 9)
    expect(fakecoJobs(h)).toBe(submitted)
  })
})

describe('an image that couldn’t be saved is fetched again, never made again', () => {
  it('the paid request stays open, and after a restart its image is downloaded and saved', async () => {
    h = await chatHarness('review-save-fails')
    vi.spyOn(h.images, 'save').mockRejectedValueOnce(new Error('disk full'))
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(images(a)[0]).toMatchObject({ status: 'failed' })
    expect(a.notices?.join(' ')).toMatch(/fetches them again/)
    const tool = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    expect(h.jobs.get(tool.id)).toMatchObject({ state: 'running', unsaved: true })
    const submitted = fakecoJobs(h)
    const spent = h.spend.today().spent
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'done')
    const back = reply(await h.messages(s.id))
    expect(back.status).toBe('done')
    expect(images(back)).toHaveLength(1)
    expect(images(back)[0]).toMatchObject({ status: 'done' })
    expect(back.notices?.join(' ') ?? '').not.toMatch(/fetches them again/)
    expect(fakecoJobs(h)).toBe(submitted)
    expect(h.spend.today().spent).toBeCloseTo(spent, 9)
  })
})

describe('a move whose library folder is offline', () => {
  it('keeps where the image went until the folder is back, then reconnects it', async () => {
    h = await chatHarness('review-move-offline')
    await writeFile(h.library, 'not a folder')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'))
    const id = images(reply(await h.idle(s.id)))[0].assetId!
    await rm(h.library)
    const asset = h.db.assets.get(id)!
    const bytes = await readFile(asset.path)
    // The move finished on a drive that's now unplugged: the staged copy is gone.
    const drive = join(h.dir, 'usb-drive')
    const target = join(drive, 'fox.png')
    await rm(asset.path)
    h.db.assets.put({ ...asset, placingTo: target, placingRoot: drive })
    await h.db.assets.flush()
    expect(await h.images.retryPending()).toBe(0)
    expect(h.db.assets.get(id)).toMatchObject({ placingTo: target, placingRoot: drive })
    // The drive is back.
    await mkdir(drive)
    await writeFile(target, bytes)
    expect(await h.images.retryPending()).toBe(1)
    expect(h.db.assets.get(id)).toMatchObject({ path: target, libraryRoot: drive })
    expect(await h.images.fileOf(id)).toMatchObject({ path: target })
  })
})

describe('the follow-up estimate is sized from the request itself', () => {
  it('counts every tool argument, tool result and image, with no cap on images', () => {
    const img = {
      assetId: 'a',
      handle: 'img_1',
      mime: 'image/png',
      load: async () => new Uint8Array()
    }
    const size = requestSize({
      model: 'm',
      instructions: 'be brief',
      tools: [],
      resumable: false,
      context: [
        { key: 'u', role: 'user', text: 'hi', images: [img, img, img] },
        {
          key: 'a',
          role: 'assistant',
          text: '',
          images: [],
          toolCalls: [{ id: 'c', name: 'create_image', args: 'x'.repeat(30_000) }]
        },
        {
          key: 't',
          role: 'tool',
          callId: 'c',
          name: 'create_image',
          output: 'Done',
          images: [img, img, img]
        }
      ]
    } as never)
    expect(size.chars).toBeGreaterThan(30_000)
    expect(size.images).toBe(6)
  })

  it('the follow-up round is estimated from what it sends (larger than the first)', async () => {
    // Sent whole (not chained: that also sizes what OpenAI already has, fix1121-chain).
    h = await chatHarness('review-round-size', { advanced: { resumableChats: false } } as never)
    const est = h.registry.get(OPENAI_CHAT.provider)!.estimate
    const chat = vi.spyOn(est, 'chat')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const calls = chat.mock.calls.map((c) => ({ chars: c[1] as number, images: c[2] as number }))
    const [round0, round1] = calls.slice(-2)
    expect(round1.chars).toBeGreaterThan(round0.chars)
    // The tool result's image (the chat model sees it) counts too.
    expect(round1.images).toBeGreaterThan(round0.images)
  })
})

// ─── Review of 6a1a973 ───────────────────────────────────────────────────

const imagePosts = (x: ChatHarness): number =>
  x.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images/')).length
const responseBodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)

describe('a journal that can’t close never turns a finished reply into a paid Retry', () => {
  it('the reply stays done; after a restart the entry is closed, nothing sent again', async () => {
    h = await chatHarness('review2-journal-close')
    const end = JobJournal.prototype.end
    vi.spyOn(JobJournal.prototype, 'end').mockImplementation(function (
      this: JobJournal,
      id: string,
      state: Parameters<JobJournal['end']>[1]
    ) {
      return state === 'done' ? Promise.reject(new Error('disk full')) : end.call(this, id, state)
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a kite'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const job = h.jobs.forMessage(a.id)[0]
    expect(h.jobs.get(job.id)?.state).toBe('running')
    vi.restoreAllMocks()
    const posts = responsePosts(h)
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, job.id, (j) => j?.state === 'done')
    expect(reply(await h.messages(s.id))).toMatchObject({ status: 'done' })
    expect(responsePosts(h)).toBe(posts)
  })
})

describe('a Direct charge that couldn’t be written is restored from the journal', () => {
  async function failedLedgerDirect(name: string): Promise<{ sid: string; asst: Message }> {
    h = await chatHarness(name)
    const path = SpendLedger.pathIn(h.dataDir)
    await mkdir(path, { recursive: true })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    const a = reply(await h.idle(s.id))
    // The image was saved; only the charge couldn't be written.
    expect(images(a)[0]).toMatchObject({ status: 'done' })
    await rm(path, { recursive: true })
    return { sid: s.id, asst: a }
  }

  it('after a restart (no provider id to ask): counted, the reply done, nothing sent again', async () => {
    const { sid, asst } = await failedLedgerDirect('review2-direct-ledger')
    const job = h!.jobs.forMessage(asst.id)[0]
    expect(job.handle).toBeUndefined()
    const sent = imagePosts(h!)
    await h!.restart()
    expect(h!.spend.today().spent).toBe(0)
    await h!.chat.recover()
    await untilJob(h!.jobs, job.id, (j) => j?.state === 'done')
    expect(h!.spend.today().spent).toBeGreaterThan(0)
    const back = reply(await h!.messages(sid))
    expect(back.status).toBe('done')
    expect(back.cost?.usd).toBeCloseTo(h!.spend.today().spent, 9)
    expect(imagePosts(h!)).toBe(sent)
  })

  it('Retry right away finishes it from the journal instead of paying again', async () => {
    const { sid, asst } = await failedLedgerDirect('review2-direct-retry')
    const sent = imagePosts(h!)
    await h!.chat.retry(sid, asst.id)
    expect(reply(await h!.messages(sid)).status).toBe('done')
    expect(imagePosts(h!)).toBe(sent)
    expect(h!.spend.today().spent).toBeGreaterThan(0)
    expect(h!.jobs.forMessage(asst.id)[0].state).toBe('done')
  })
})

describe('an image from the built-in image tool that couldn’t be saved', () => {
  it('keeps the paid reply open, and after a restart reads the stored response again for it', async () => {
    h = await chatHarness('review2-native-save')
    vi.spyOn(h.images, 'save').mockRejectedValueOnce(new Error('disk full'))
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a kite'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(images(a)[0]).toMatchObject({ status: 'failed' })
    const job = h.jobs.forMessage(a.id)[0]
    expect(h.jobs.get(job.id)).toMatchObject({ state: 'running', unsaved: true })
    vi.restoreAllMocks()
    const posts = responsePosts(h)
    const spent = h.spend.today().spent
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, job.id, (j) => j?.state === 'done')
    const back = reply(await h.messages(s.id))
    expect(back.status).toBe('done')
    expect(images(back)).toHaveLength(1)
    expect(images(back)[0]).toMatchObject({ status: 'done' })
    expect(back.text).toBe(a.text)
    expect(responsePosts(h)).toBe(posts)
    expect(h.spend.today().spent).toBeCloseTo(spent, 9)
  })
})

describe('a passing failure while fetching a paid image again', () => {
  it('keeps the request open, and the next start fetches it', async () => {
    h = await chatHarness('review2-transient')
    vi.spyOn(h.images, 'save').mockRejectedValueOnce(new Error('disk full'))
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    const tool = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    vi.restoreAllMocks()
    await h.restart()
    // The network is down at the first start.
    vi.spyOn(h.registry.get('fakeco')!.image!, 'resume').mockRejectedValueOnce(
      new ProviderError({ kind: 'network', title: 'No connection', message: 'offline' }, 'maybe')
    )
    await h.chat.recover()
    await untilChat(
      h.chat,
      s.id,
      async () =>
        !!reply(await h!.messages(s.id)).notices?.some((n) => /couldn’t be fetched/.test(n))
    )
    expect(h.jobs.get(tool.id)?.state).toBe('running')
    vi.restoreAllMocks()
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'done')
    expect(images(reply(await h.messages(s.id)))[0]).toMatchObject({ status: 'done' })
  })
})

describe('GPT-5.5 Pro doesn’t stream', () => {
  it('is sent without streaming (in the background) and its answer is read whole', async () => {
    h = await chatHarness('review2-pro')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Draw a kite', { chatModel: { provider: 'openai', model: 'gpt-5.5-pro' } })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.text).toMatch(/kite/)
    expect(images(a)[0]).toMatchObject({ status: 'done' })
    const [body] = responseBodies(h)
    expect(body).toMatchObject({ model: 'gpt-5.5-pro', stream: false, background: true })
    const tool = (body.tools as { type: string; partial_images?: unknown }[]).find(
      (t) => t.type === 'image_generation'
    )
    expect(tool?.partial_images).toBeUndefined()
  })
})

describe('the daily cap bounds a reply’s output', () => {
  it('asks for no more output tokens than what’s left allows', async () => {
    h = await chatHarness('review2-cap-output', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 0.5 } }
    })
    const s = h.chat.createSession()
    // GPT-5.4 Pro streams (the streaming path), $180 / 1M output tokens; it's
    // on the fake's list (1.9.0 refuses a model a read list doesn't have).
    await h.chat.send(
      s.id,
      h.draft('Write a haiku', { chatModel: { provider: 'openai', model: 'gpt-5.4-pro' } })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const max = responseBodies(h)[0].max_output_tokens as number
    // $180 / 1M output tokens: what's left of $0.50 (after the input and the image) buys fewer than 2,800.
    expect(max).toBeGreaterThanOrEqual(1000)
    expect(max).toBeLessThan(2800)
  })

  it('without a cap, the request isn’t bounded', async () => {
    h = await chatHarness('review2-no-cap')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Write a haiku'))
    await h.idle(s.id)
    expect(responseBodies(h)[0].max_output_tokens).toBeUndefined()
  })
})

// ─── Review of 9d10a3c ───────────────────────────────────────────────────

describe('the daily cap works from upper bounds, and blocks what it can’t price', () => {
  it('the gate blocks an unknown price when the cap is on (only asks when it’s off)', () => {
    const estimate = { lines: [], usd: 0.01, unknown: true }
    const today = { spent: 0, reserved: 0 }
    const on = {
      ...DEFAULT_SETTINGS.spending,
      askAboveUsd: 100,
      dailyCap: { enabled: true, usd: 0.5 }
    }
    expect(gate({ estimate, spending: on, today })).toMatchObject({
      reason: 'daily-cap',
      blocked: true
    })
    const off = {
      ...DEFAULT_SETTINGS.spending,
      askAboveUsd: 100,
      dailyCap: { enabled: false, usd: 0.5 }
    }
    expect(gate({ estimate, spending: off, today })).toMatchObject({ reason: 'unknown-price' })
    expect(gate({ estimate, spending: off, today })?.blocked).toBeUndefined()
  })

  it('a chat request whose bound can’t be priced isn’t sent', async () => {
    h = await chatHarness('review3-unpriced', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 0.5 } }
    })
    vi.spyOn(h.openai.estimate, 'chatBound').mockReturnValue([
      {
        category: 'chat',
        model: { provider: 'openai', model: 'gpt-unpriced' },
        unit: 'input_token',
        quantity: 100
      }
    ])
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Write a haiku'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error?.title).toBe('Daily cap reached')
    expect(responsePosts(h)).toBe(0)
  })

  it('the bounds are never below the estimates (text as bytes, images by their patches)', () => {
    const est = estimateChat('gpt-6.2-sol', 4000, 2)
    const bound = boundChat('gpt-6.2-sol', {
      bytes: 4000,
      items: 3,
      images: [{ width: 1024, height: 1024 }, {}]
    })!
    const tokens = (l: { unit: string; quantity: number }[], u: string) =>
      l.filter((x) => x.unit === u).reduce((s, x) => s + x.quantity, 0)
    // GPT-6.2 Sol charges for cache writes: the bound holds every input token at that rate.
    expect(tokens(bound, 'cache_write_token')).toBeGreaterThan(tokens(est, 'input_token'))
    // A 1024² image: 32 × 32 patches; an unknown size: the 30,000-patch limit (× the largest multiplier).
    expect(imageInputTokenBound('gpt-5.5', { width: 1024, height: 1024 })).toBe(
      Math.ceil(1024 * 1.2)
    )
    expect(imageInputTokenBound('gpt-6.2-sol', {})).toBe(Math.ceil(30_000 * 2.46))
    const o = {
      size: 'auto',
      quality: 'auto',
      count: 1,
      format: 'png',
      background: 'auto',
      partialImages: 0,
      extras: {}
    } as never
    const ie = estimateImage('gpt-image-2.6-sunburst', o, 400, 0)!
    const ib = boundImage('gpt-image-2.6-sunburst', o, 400, [])!
    expect(tokens(ib, 'image_output_token')).toBeGreaterThanOrEqual(
      tokens(ie, 'image_output_token')
    )
  })

  it('what a chat request holds is its bound’s worst case, inside what’s left under the cap', async () => {
    h = await chatHarness('review3-held', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    h.key.value = 'sk-fake-slow_stream-heldheldheld01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Write a haiku'))
    await until(
      'the reply request at OpenAI',
      () => responsePosts(h!) > 0,
      pushed(h.fake.responses.bodies)
    )
    const held = h.spend.today().reserved
    const est = (await h.chat.estimate(s.id, h.draft('Write a haiku'))).cost.usd
    expect(held).toBeGreaterThan(est)
    expect(held).toBeLessThanOrEqual(1)
    await h.chat.stop(s.id)
    await h.idle(s.id)
  })
})

describe('the result-recovery flag goes with the settlement', () => {
  it('an image that couldn’t be saved and a charge that couldn’t be written: both put right after a restart', async () => {
    h = await chatHarness('review3-both-fail')
    const hold = holdFakecoImage(h)
    vi.spyOn(h.images, 'save').mockRejectedValueOnce(new Error('disk full'))
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    await hold.started
    const path = SpendLedger.pathIn(h.dataDir)
    await rename(path, `${path}.away`)
    await mkdir(path)
    hold.release()
    const a = reply(await h.idle(s.id))
    const tool = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    expect(h.jobs.get(tool.id)).toMatchObject({ unsaved: true, state: 'running' })
    const spent = h.spend.today().spent
    await rm(path, { recursive: true })
    await rename(`${path}.away`, path)
    vi.restoreAllMocks()
    const submitted = fakecoJobs(h)
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'done')
    expect(images(reply(await h.messages(s.id)))[0]).toMatchObject({ status: 'done' })
    expect(h.spend.today().spent).toBeCloseTo(spent, 9)
    expect(fakecoJobs(h)).toBe(submitted)
  })
})

describe('two Retries at once', () => {
  it('count a settlement once (the ledger and the reply)', async () => {
    h = await chatHarness('review3-two-retries')
    const path = SpendLedger.pathIn(h.dataDir)
    await mkdir(path, { recursive: true })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    const a = reply(await h.idle(s.id))
    await rm(path, { recursive: true })
    const both = await Promise.allSettled([h.chat.retry(s.id, a.id), h.chat.retry(s.id, a.id)])
    // One at a time: the second finds the reply already finished, and sends nothing.
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(String((both[1] as PromiseRejectedResult).reason)).toMatch(/finished/)
    const back = reply(await h.messages(s.id))
    const job = h.jobs.forMessage(a.id)[0]
    expect(back.costJobs).toEqual([job.id])
    expect(back.cost?.usd).toBeCloseTo(h.spend.today().spent, 9)
    const rows = (await readFile(path, 'utf8')).trim().split('\n')
    expect(rows).toHaveLength(1)
  })
})

describe('GPT-5.5 Pro: a failed first check', () => {
  it('keeps the background reply open (its id is on disk), and the next start picks it up', async () => {
    h = await chatHarness('review3-pro-poll')
    const request = OpenAIClient.prototype.request
    let failed = false
    vi.spyOn(OpenAIClient.prototype, 'request').mockImplementation(function (
      this: OpenAIClient,
      method,
      path,
      o
    ) {
      if (!failed && method === 'GET' && String(path).startsWith('/responses/')) {
        failed = true
        return Promise.reject(new Error('socket hang up'))
      }
      return request.call(this, method, path, o) as never
    })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Draw a kite', { chatModel: { provider: 'openai', model: 'gpt-5.5-pro' } })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    const job = h.jobs.forMessage(a.id)[0]
    expect(h.jobs.get(job.id)).toMatchObject({ state: 'running' })
    expect(h.jobs.get(job.id)?.handle?.id).toBeTruthy()
    vi.restoreAllMocks()
    const posts = responsePosts(h)
    await h.restart()
    await h.chat.recover()
    // The picked-up reply is checked in the background: a busy CI runner
    // took longer than waitFor's default 1 s (run 45453771088).
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        if (reply(await h!.messages(s.id)).status !== 'done') throw new Error('not yet')
      },
      { timeout: 10_000, interval: 50 }
    )
    expect(responsePosts(h)).toBe(posts)
  })
})

describe('a paid result that’s gone at the provider', () => {
  it('closes the request and says it’s no longer available (no promise of another try)', async () => {
    h = await chatHarness('review3-gone')
    vi.spyOn(h.images, 'save').mockRejectedValueOnce(new Error('disk full'))
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    const tool = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    vi.restoreAllMocks()
    await h.restart()
    vi.spyOn(h.registry.get('fakeco')!.image!, 'resume').mockRejectedValue(
      new ProviderError(
        { kind: 'not_found', status: 404, title: 'Not found', message: 'No such job.' },
        'maybe'
      )
    )
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'failed')
    // The run that ended it is over: the journal is written first, the reply's notices after.
    await until(
      'the fetch-again run to end',
      async () => !(await h!.chat.view(s.id)).busy,
      chatChanged(h.chat, s.id)
    )
    const notes = reply(await h.messages(s.id)).notices?.join(' ') ?? ''
    expect(notes).toMatch(/no longer available from the provider/)
    expect(notes).not.toMatch(/fetches them again|tries again/)
  })
})

// ─── Review of a4dfb30 ───────────────────────────────────────────────────

describe('the cap’s bounds at the highest rate that can apply', () => {
  it('chat input is held at the cache-write rate where the model charges for writes (1.25x)', () => {
    const lines = boundChat('gpt-6.2-sol', { bytes: 12_000, items: 1, images: [] })!
    const cost = costOf(lines, { openai: openaiPrices() }, true)
    const input = cost.lines.find((l) => l.unit === 'cache_write_token')!
    // 12,016 tokens at $2.50 / 1M (GPT-6.2 Sol's 30-minute write), not $2.00.
    expect(input.quantity).toBe(12_016)
    expect(input.usd).toBeCloseTo(0.03004, 9)
    // A model without cache-write charges keeps the input rate.
    expect(boundChat('gpt-5.5', { bytes: 10, items: 1, images: [] })![0].unit).toBe('input_token')
  })

  it('an “auto” size is held at the largest size it can come back as', () => {
    const o = (size: string) =>
      ({
        size,
        quality: 'high',
        count: 1,
        format: 'png',
        background: 'auto',
        partialImages: 0,
        extras: {}
      }) as never
    const out = (size: string) =>
      boundImage('gpt-image-2', o(size), 0, [])!.find((l) => l.unit === 'image_output_token')!
        .quantity
    expect(out('auto')).toBe(Math.max(out('1024x1024'), out('1536x1024'), out('1024x1536')))
    // GPT Image 1.5 also bills text output, which has no documented limit: it can't be bounded.
    expect(boundImage('gpt-image-1.5', o('1024x1536'), 0, [])).toBeNull()
  })

  it('with the cap on, OpenAI chat makes images with the app’s own tools (their prompt is known before they’re sent)', async () => {
    h = await chatHarness('review4-cap-tools', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const names = (responseBodies(h)[0].tools as { type: string; name?: string }[]).map(
      (t) => t.name ?? t.type
    )
    expect(names).toContain('create_image')
    expect(names).not.toContain('image_generation')
    expect(tools(a)[0]).toMatchObject({ name: 'create_image', status: 'done' })
    // The image card says why.
    expect(images(a)[0]).toMatchObject({ status: 'done', capTool: true })
  })

  it('the note is only for that case: the app’s tools for another provider’s image model don’t get it', async () => {
    h = await chatHarness('review4-no-note', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    expect(images(a)[0].status).toBe('done')
    expect(images(a)[0].capTool).toBeUndefined()
  })
})

describe('a Retry of a reply that already finished', () => {
  it('is refused: nothing is sent', async () => {
    h = await chatHarness('review4-stale-retry')
    const path = SpendLedger.pathIn(h.dataDir)
    await mkdir(path, { recursive: true })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    const a = reply(await h.idle(s.id))
    await rm(path, { recursive: true })
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).status).toBe('done')
    const sent = imagePosts(h)
    await expect(h.chat.retry(s.id, a.id)).rejects.toThrow(/finished/)
    // "Retry anyway" with no Retry card showing approves nothing and runs
    // nothing (1.10.2, Codex round 1 of PR #50, finding 5).
    await h.okRetry(s.id, a.id)
    expect(imagePosts(h)).toBe(sent)
  })
})

describe('a key problem while fetching a paid image again', () => {
  it('isn’t treated as the image being gone: it stays open and is fetched once the key works', async () => {
    h = await chatHarness('review4-bad-key')
    vi.spyOn(h.images, 'save').mockRejectedValueOnce(new Error('disk full'))
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    const tool = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    vi.restoreAllMocks()
    await h.restart()
    vi.spyOn(h.registry.get('fakeco')!.image!, 'resume').mockRejectedValueOnce(
      new ProviderError(
        { kind: 'invalid_key', status: 401, title: 'The key was rejected', message: 'Bad key.' },
        'no'
      )
    )
    await h.chat.recover()
    await untilChat(
      h.chat,
      s.id,
      async () =>
        !!reply(await h!.messages(s.id)).notices?.some((n) => /couldn’t be fetched/.test(n))
    )
    expect(h.jobs.get(tool.id)?.state).toBe('running')
    const notes = reply(await h.messages(s.id)).notices!.join(' ')
    expect(notes).toMatch(/tries again the next time it starts \(check the key in Settings first\)/)
    expect(notes).not.toMatch(/no longer available/)
    vi.restoreAllMocks()
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, tool.id, (j) => j?.state === 'done')
    expect(images(reply(await h.messages(s.id)))[0]).toMatchObject({ status: 'done' })
  })
})

describe('a charge put right after midnight', () => {
  it('counts on the day the request completed, not the day it’s put right', async () => {
    h = await chatHarness('review4-midnight')
    const path = SpendLedger.pathIn(h.dataDir)
    await mkdir(path, { recursive: true })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    const a = reply(await h.idle(s.id))
    await rm(path, { recursive: true })
    // It completed yesterday at 11:55 p.m. (as the journal says).
    const job = h.jobs.forMessage(a.id)[0]
    const late = new Date()
    late.setDate(late.getDate() - 1)
    late.setHours(23, 55, 0, 0)
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      JSON.stringify({
        t: 'job',
        j: { ...h.jobs.get(job.id), settle: { ...h.jobs.get(job.id)!.settle, at: late.getTime() } }
      }) + '\n'
    )
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, job.id, (j) => j?.state === 'done')
    // Today's cap isn't touched; the row is yesterday's.
    expect(h.spend.today().spent).toBe(0)
    const [row] = (await readFile(path, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { at: number; usd: number })
    expect(row.at).toBe(late.getTime())
    expect(row.usd).toBeGreaterThan(0)
  })
})

// ─── Review of 1e51a09 ───────────────────────────────────────────────────

const PRO = { provider: 'openai', model: 'gpt-5.5-pro' }

/** Every check of a background response fails (the network), until restored. */
function failChecks(): void {
  const request = OpenAIClient.prototype.request
  vi.spyOn(OpenAIClient.prototype, 'request').mockImplementation(function (
    this: OpenAIClient,
    method,
    path,
    o
  ) {
    if (method === 'GET' && String(path).startsWith('/responses/'))
      return Promise.reject(new Error('socket hang up'))
    return request.call(this, method, path, o) as never
  })
}

describe('what’s held for a request that may still be running', () => {
  it('stays held while its job is open (at start too), so a second request can’t go past the cap', async () => {
    h = await chatHarness('review5-hold', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 0.5 } }
    })
    failChecks()
    const first = h.chat.createSession()
    await h.chat.send(first.id, h.draft('Write a haiku', { chatModel: PRO }))
    const a = reply(await h.idle(first.id))
    expect(a.status).toBe('failed')
    const job = h.jobs.forMessage(a.id)[0]
    expect(h.jobs.get(job.id)).toMatchObject({ state: 'running' })
    expect(job.hold).toBeGreaterThan(0)
    // Still held: the job may finish at OpenAI and be charged.
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    const second = h.chat.createSession()
    const m = await h.chat.send(second.id, h.draft('Write a haiku', { chatModel: PRO }))
    await untilChat(
      h.chat,
      second.id,
      async () => (await h!.messages(second.id)).find((x) => x.id === m.id)?.status === 'waiting'
    )
    expect((await h.chat.waiting(second.id))[0].confirm).toMatchObject({ reason: 'daily-cap' })
    expect(responsePosts(h)).toBe(1)
    // After a restart it's held again (the checks still fail).
    await h.restart()
    await h.chat.recover()
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    // The network is back: it's picked up, counted, and the hold goes.
    vi.restoreAllMocks()
    await h.restart()
    await h.chat.recover()
    await untilJob(h!.jobs, job.id, (j) => j?.state === 'done')
    expect(h.spend.today().reserved).toBe(0)
    expect(h.spend.today().spent).toBeGreaterThan(0)
    expect(responsePosts(h)).toBe(1)
  })
})

describe('a resumed request is handled the way it was sent', () => {
  it('sent with the app’s tools (cap on), resumed with the cap off: its create_image call still runs', async () => {
    h = await chatHarness('review5-mode', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    failChecks()
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { chatModel: PRO }))
    const a = reply(await h.idle(s.id))
    const job = h.jobs.forMessage(a.id)[0]
    expect(job.chatMode).toBe('tools')
    vi.restoreAllMocks()
    h.settings.spending.dailyCap = { enabled: false, usd: 5 }
    await h.restart()
    await h.chat.recover()
    await untilChat(h.chat, s.id, async () => reply(await h!.messages(s.id)).status === 'done')
    const back = reply(await h.messages(s.id))
    expect(tools(back)[0]).toMatchObject({ name: 'create_image', status: 'done' })
    expect(images(back)[0]).toMatchObject({ status: 'done' })
    expect(imagePosts(h)).toBe(1)
  })
})

describe('an image model that bills text output under the cap', () => {
  // GPT Image 1.5 can't be bounded (boundImage, tested above). It shut down on
  // 2026-12-01, so since 1.9.0 a request naming it is refused.
  it('the daily cap refuses an image whose output can’t be bounded: nothing is sent', async () => {
    h = await chatHarness('review5-image-unbounded', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    const s = h.chat.createSession()
    // An SVG's author writes it with no documented limit (boundImage: null).
    // A priced author (round 2 of the 1.9.0 review, P2 #8), so its estimate is
    // known and under the cap: the queue's gate lets it through, and only the
    // unbounded-image check, made when it's held, stops it ("Default" names no
    // author, so its unknown price stopped it at the first gate instead).
    const draft = h.draft('a bakery logo', {
      mode: 'direct',
      imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' },
      image: {
        ...h.draft('').image,
        size: '1024x1024',
        quality: 'low',
        format: 'svg',
        count: 1,
        extras: { moderation: 'auto', svgModel: 'gpt-6.2-sol' }
      }
    })
    const est = await h.chat.estimate(s.id, draft)
    expect(est.cost.unknown).toBe(false)
    expect(est.cost.usd).toBeLessThan(5)
    expect(est.confirm).toBeUndefined()
    await h.chat.send(s.id, draft)
    const a = reply(await h.idle(s.id))
    // Refused where it's held, as the daily cap's hard stop: not charged.
    expect(a.status).toBe('failed')
    expect(a.error).toMatchObject({ kind: 'spend_limit' })
    expect(a.error?.message).toMatch(/Part of the price isn’t known, so your daily cap/)
    expect(a.charged).not.toBe('maybe')
    expect(imagePosts(h)).toBe(0)
    expect(h.spend.today()).toEqual({ spent: 0, reserved: 0 })
  })

  it('GPT Image 1.5 (shut down) is refused: nothing is sent', async () => {
    h = await chatHarness('review5-image-15', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    const s = h.chat.createSession()
    await expect(
      h.chat.send(
        s.id,
        h.draft('a red fox', {
          mode: 'direct',
          imageModel: { provider: 'openai', model: 'gpt-image-1.5' }
        })
      )
    ).rejects.toThrow('gpt-image-1.5 is hidden or not available: pick another model.')
    expect(imagePosts(h)).toBe(0)
  })
})

describe('fourth review of PR #24: a job whose chat or message isn’t in the records', () => {
  it('is counted and closed at the next start, never picked up or sent again', async () => {
    h = await chatHarness('review-orphans')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    const real = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    const spent = h.spend.today().spent
    const now = Date.now()
    const base = { ...real, state: 'running' as const, createdAt: now, updatedAt: now }
    // As after importing an older backup: this PC's journal has jobs for a
    // chat that isn't there, and for a message a restored chat doesn't have.
    const settled: JobRecord = {
      ...base,
      id: 'j-settled-gone',
      sessionId: 's-not-restored',
      settle: { cost: { lines: [], usd: 0.07, unknown: false }, final: true, at: now }
    }
    const open: JobRecord = {
      ...base,
      id: 'j-open-gone',
      messageId: 'm-not-restored',
      hold: 0.05,
      settle: undefined
    }
    await h.restart()
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      [settled, open].map((j) => JSON.stringify({ t: 'job', j })).join('\n') + '\n'
    )
    const submitted = fakecoJobs(h)
    const checks = h.fakeco.calls.length
    await h.restart()
    // Held at once, before anything can be sent (the completed one's cost too).
    h.chat.holdOpen()
    expect(h.spend.today().reserved).toBeCloseTo(0.07 + 0.05, 9)
    await h.chat.recover()
    // The completed one's cost counts (it had been written down, not yet
    // counted). The open one may still finish, and nothing can read its cost
    // back: the most it can cost is in the record (the month counts it too).
    expect(h.spend.today().spent).toBeCloseTo(spent + 0.07 + 0.05, 9)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
    expect(h.jobs.get('j-settled-gone')?.state).toBe('done')
    expect(h.jobs.get('j-open-gone')?.state).toBe('failed')
    const rows = (await readFile(SpendLedger.pathIn(h.dataDir), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { jobId?: string; usd: number; estimated?: boolean })
    expect(rows.find((r) => r.jobId === 'j-open-gone')).toMatchObject({
      usd: 0.05,
      estimated: true,
      byProvider: { [real.provider]: 0.05 }
    })
    expect(h.jobs.open()).toEqual([])
    expect(fakecoJobs(h)).toBe(submitted)
    expect(h.fakeco.calls.length).toBe(checks)
    // Counted once, at every later start too.
    await h.restart()
    await h.chat.recover()
    expect(h.spend.today().spent).toBeCloseTo(spent + 0.07 + 0.05, 9)
  })

  it('a chat that can’t be read is never taken as "the message is gone": the job stays open', async () => {
    h = await chatHarness('review-orphan-unreadable')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    const a = reply(await h.idle(s.id))
    const real = h.jobs.forMessage(a.id).find((j) => j.op === 'image')!
    const spent = h.spend.today().spent
    const open: JobRecord = {
      ...real,
      id: 'j-open-unreadable',
      state: 'running',
      hold: 0.05,
      settle: undefined
    }
    await h.restart()
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      JSON.stringify({ t: 'job', j: open }) + '\n'
    )
    // The chat's messages can't be read (a folder is in the file's place).
    const path = messagesPath(h.dataDir, s.id)
    await rename(path, `${path}.away`)
    await mkdir(path)
    await h.restart()
    await h.chat.recover()
    expect(h.jobs.get('j-open-unreadable')?.state).toBe('running')
    expect(h.spend.today().spent).toBeCloseTo(spent, 9)
    expect(h.spend.today().reserved).toBeCloseTo(0.05, 9)
    await rm(path, { recursive: true })
    await rename(`${path}.away`, path)
  })

  it('one you had stopped is still cancelled and read back at its provider, and its real cost counted', async () => {
    h = await chatHarness('review-orphan-stopped')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Say hello'))
    const a = reply(await h.idle(s.id))
    const real = h.jobs.forMessage(a.id).find((j) => j.op === 'chat')!
    expect(real.handle).toBeTruthy()
    const spent = h.spend.today().spent
    const now = Date.now()
    const stopped: JobRecord = {
      ...real,
      id: 'j-stopped-gone',
      sessionId: 's-not-restored',
      // No image tool of the provider's own (an image it may have started would keep the hold).
      chatMode: 'tools',
      state: 'running',
      stopRequested: now,
      hold: 0.05,
      settle: undefined,
      createdAt: now,
      updatedAt: now
    }
    await h.restart()
    await writeFile(
      join(h.dataDir, 'db', 'jobs.ndjson'),
      JSON.stringify({ t: 'job', j: stopped }) + '\n'
    )
    await h.restart()
    await h.chat.recover()
    // Closed (never open again), but not forgotten: asked about at its provider.
    expect(h.jobs.open()).toEqual([])
    await untilJob(h.jobs, 'j-stopped-gone', (j) => !j?.cancelPending && !!j?.settle)
    // It had ended there: what it really cost is in the record (not just a hold for the day).
    expect(h.jobs.get('j-stopped-gone')).toMatchObject({ state: 'cancelled' })
    expect(h.spend.today().spent).toBeGreaterThan(spent)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })
})

describe('seventh review of PR #24: nothing paid starts while a backup is made or imported', () => {
  it('a frozen journal refuses a new request before anything is sent, and a submitting job counts as under way', async () => {
    h = await chatHarness('review-frozen')
    const s = h.chat.createSession()
    h.jobs.frozen = 'A backup is being imported; the app is about to restart.'
    const posts = responsePosts(h)
    await h.chat.send(s.id, h.draft('Say hello'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(responsePosts(h)).toBe(posts)
    expect(h.jobs.active()).toEqual([])
    h.jobs.frozen = null
    const j = await h.jobs.begin({
      sessionId: s.id,
      messageId: a.id,
      op: 'chat',
      provider: 'openai',
      model: 'gpt-6.2-sol'
    })
    expect(j.state).toBe('submitting')
    expect(h.jobs.open()).toEqual([])
    expect(h.jobs.active().map((x) => x.id)).toEqual([j.id])
  })

  it('Retry picks nothing up and sends nothing while a backup is being made or imported', async () => {
    h = await chatHarness('review-frozen-retry')
    const s = h.chat.createSession()
    h.jobs.frozen = 'A backup is being made. Send again when it’s done.'
    await h.chat.send(s.id, h.draft('Say hello'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    const posts = responsePosts(h)
    await expect(h.chat.retry(s.id, a.id)).rejects.toThrow(/backup is being made/)
    expect(responsePosts(h)).toBe(posts)
    expect(reply(await h.messages(s.id)).status).toBe('failed')
    // Once it's done, Retry is no longer refused.
    h.jobs.frozen = null
    await expect(h.chat.retry(s.id, a.id)).resolves.toBeUndefined()
    await h.idle(s.id)
  })
})
