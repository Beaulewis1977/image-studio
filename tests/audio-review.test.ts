// Codex review of PR #29 (on c48a2e6): the audio picker follows links once
// and refuses the app's own data folder by the real path; restored uploads
// point at this data folder; the phone's turns never get convert_media; trim
// keeps sound and picture on one timeline; Stop ends the sound check at once.

import { existsSync } from 'node:fs'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { appError } from '../src/shared/errors'
import { ProviderError } from '../src/main/providers/types'
import { checkRecipe } from '../src/shared/recipe'
import { buildArgs } from '../src/main/media/recipe-args'
import { applyPendingImport, createBackup, prepareImport } from '../src/main/services/backup'
import { ConvertService } from '../src/main/media/convert'
import { FfmpegTool } from '../src/main/media/ffmpeg-tool'
import { CONVERT_MEDIA, mediaTools } from '../src/main/tools/media-tools'
import type { ToolCallCtx, TurnInfo } from '../src/main/tools/types'
import { sampleGif } from '../src/main/fixtures/gif'
import { encodePng } from '../src/main/fixtures/png'
import { chatHarness, type ChatHarness } from './chat-harness'
import { convertHarness, FAKE_FFMPEG, type ConvertHarness } from './convert-harness'
import { makeTemp, removeTemp, drawsFine } from './helpers'

const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(400)])

let c: ConvertHarness | undefined
let h: ChatHarness | undefined
let dir: string | undefined
afterEach(async () => {
  await c?.convert.close()
  await c?.h.close()
  await h?.close()
  c = h = undefined
  vi.restoreAllMocks()
  await removeTemp(dir)
  dir = undefined
})

describe('1. the audio picker and links', () => {
  it('a junction into the app’s data folder is refused by its real place; nothing is copied', async () => {
    c = await convertHarness('audio-link')
    dir = await makeTemp('audio-link-pick')
    // A sound file inside the app's own data folder, reached through a junction outside it.
    const inside = join(c.h.dataDir, 'inside')
    await mkdir(inside)
    await writeFile(join(inside, 'song.mp3'), MP3)
    await symlink(inside, join(dir, 'looks-fine'), 'junction')
    await expect(c.convert.addAudio(join(dir, 'looks-fine', 'song.mp3'))).rejects.toThrow(
      /can’t be added/
    )
    expect(c.h.db.assets.list().some((a) => a.media === 'audio')).toBe(false)
    // The same through a real folder outside it is fine.
    await writeFile(join(dir, 'song.mp3'), MP3)
    expect((await c.convert.addAudio(join(dir, 'song.mp3'))).media).toBe('audio')
  })
})

describe('2. restoring on another profile', () => {
  it('upload paths (audio and images) point at this data folder after an import', async () => {
    dir = await makeTemp('audio-restore')
    const old = join(dir, 'UserA', 'ImageStudio')
    const now = join(dir, 'UserB', 'ImageStudio')
    const audio = '11111111-2222-4333-8444-555555555555.mp3'
    const image = '66666666-7777-4888-8999-000000000000.png'
    for (const d of [old, now]) {
      await mkdir(join(d, 'db'), { recursive: true })
      await mkdir(join(d, 'uploads'), { recursive: true })
      await writeFile(join(d, 'settings.json'), JSON.stringify({ schemaVersion: 5 }))
    }
    await writeFile(join(old, 'uploads', audio), MP3)
    await writeFile(join(old, 'uploads', image), 'PNG')
    const records = [
      { id: 'a-1', path: join(old, 'uploads', audio), media: 'audio', source: 'upload' },
      { id: 'i-1', path: join(old, 'uploads', image), source: 'upload' },
      { id: 'g-1', path: 'D:\\Pictures\\Image Studio\\fox.png' }
    ]
    await writeFile(
      join(old, 'db', 'assets.json'),
      JSON.stringify({ schemaVersion: 1, items: records })
    )
    await writeFile(join(old, 'trash.json'), '{"version":1,"items":[]}')
    const { file } = await createBackup({
      dataDir: old,
      libraryDir: join(dir, 'LibA'),
      includeLibrary: false,
      target: join(dir, 'b.zip'),
      appVersion: '1.2.0'
    })
    await prepareImport({ zipPath: file, dataDir: now })
    await applyPendingImport(now, join(dir, 'LibB'), () => undefined)
    const items = (
      JSON.parse(await readFile(join(now, 'db', 'assets.json'), 'utf8')) as {
        items: { id: string; path: string }[]
      }
    ).items
    const at = (id: string) => items.find((x) => x.id === id)!.path
    expect(at('a-1')).toBe(join(now, 'uploads', audio))
    expect(at('i-1')).toBe(join(now, 'uploads', image))
    expect(at('g-1')).toBe('D:\\Pictures\\Image Studio\\fox.png')
    expect(existsSync(at('a-1'))).toBe(true)
    expect(existsSync(at('i-1'))).toBe(true)
  })

  it('round 2: a record whose file is missing isn’t reused: a new upload, nothing written over a file', async () => {
    c = await convertHarness('audio-no-repair')
    dir = await makeTemp('audio-no-repair-pick')
    await writeFile(join(dir, 'song.mp3'), MP3)
    const a = await c.convert.addAudio(join(dir, 'song.mp3'))
    // Its record points somewhere that isn't here; a different file sits at its old name.
    const gone = join(dir, 'gone', 'uploads', `${a.id}.mp3`)
    c.h.db.assets.put({ ...a, path: gone })
    await writeFile(a.path, 'SOMEONE ELSE')
    const again = await c.convert.addAudio(join(dir, 'song.mp3'))
    expect(again.id).not.toBe(a.id)
    expect(again.path).toBe(join(c.h.dataDir, 'uploads', `${again.id}.mp3`))
    expect(await readFile(again.path)).toEqual(MP3)
    expect(c.h.db.assets.get(a.id)!.path).toBe(gone)
    expect(await readFile(a.path, 'utf8')).toBe('SOMEONE ELSE')
    // An image upload the same way.
    const png = encodePng(4, 4, () => [1, 2, 3, 255])
    const img = (await c.h.uploads.add(png, 'dot.png')).asset
    const goneImg = join(dir, 'gone', 'uploads', `${img.id}.png`)
    c.h.db.assets.put({ ...img, path: goneImg })
    await writeFile(img.path, 'SOMEONE ELSE')
    const back = (await c.h.uploads.add(png, 'dot.png')).asset
    expect(back.id).not.toBe(img.id)
    expect(back.path).toBe(join(c.h.dataDir, 'uploads', `${back.id}.png`))
    expect(c.h.db.assets.get(img.id)!.path).toBe(goneImg)
    expect(await readFile(img.path, 'utf8')).toBe('SOMEONE ELSE')
  })

  it('round 2: only upload records are remapped, never a library image (even in a folder named uploads)', async () => {
    dir = await makeTemp('audio-restore-types')
    const old = join(dir, 'UserA', 'ImageStudio')
    const now = join(dir, 'UserB', 'ImageStudio')
    const up = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.png'
    const lib = 'D:\\Library\\uploads\\12345678-1234-4123-8123-123456789abc.png'
    for (const d of [old, now]) {
      await mkdir(join(d, 'db'), { recursive: true })
      await mkdir(join(d, 'uploads'), { recursive: true })
      await writeFile(join(d, 'settings.json'), JSON.stringify({ schemaVersion: 5 }))
    }
    await writeFile(join(old, 'uploads', up), 'PNG')
    const items = [
      { id: 'u-1', path: join(old, 'uploads', up), source: 'upload' },
      { id: 'g-1', path: lib, source: 'generated' },
      { id: 'g-2', path: lib.replace('12345678', '22345678') }
    ]
    await writeFile(join(old, 'db', 'assets.json'), JSON.stringify({ schemaVersion: 1, items }))
    // In the Trash: a trashed upload (its record and its file) and a trashed library image.
    await writeFile(
      join(old, 'trash.json'),
      JSON.stringify({
        version: 1,
        items: [
          {
            id: 't-1',
            label: 'x',
            trashedAt: 1,
            entries: [
              {
                kind: 'image',
                record: { id: 'u-2', path: join(old, 'uploads', up), source: 'upload' }
              },
              { kind: 'image', record: { id: 'g-3', path: lib } }
            ],
            files: [
              { from: join(old, 'uploads', up), to: 'X:\\t\\a', bytes: 3 },
              { from: lib, to: 'X:\\t\\b', bytes: 3 }
            ]
          }
        ]
      })
    )
    const { file } = await createBackup({
      dataDir: old,
      libraryDir: join(dir, 'LibA'),
      includeLibrary: false,
      target: join(dir, 'b.zip'),
      appVersion: '1.2.0'
    })
    await prepareImport({ zipPath: file, dataDir: now })
    await applyPendingImport(now, join(dir, 'LibB'), () => undefined)
    const recs = (
      JSON.parse(await readFile(join(now, 'db', 'assets.json'), 'utf8')) as {
        items: { id: string; path: string }[]
      }
    ).items
    const at = (id: string) => recs.find((x) => x.id === id)!.path
    expect(at('u-1')).toBe(join(now, 'uploads', up))
    expect(at('g-1')).toBe(lib)
    expect(at('g-2')).toBe(lib.replace('12345678', '22345678'))
    const t = JSON.parse(await readFile(join(now, 'trash.json'), 'utf8')) as {
      items: { entries: { record: { path: string } }[]; files: { from: string }[] }[]
    }
    expect(t.items[0].entries.map((e) => e.record.path)).toEqual([join(now, 'uploads', up), lib])
    expect(t.items[0].files.map((f) => f.from)).toEqual([join(now, 'uploads', up), lib])
  })
})

describe('3. the phone can’t convert', () => {
  const READY = {
    status: () => ({ state: 'ready', encoders: { gif: true, webp: true, h264: true } })
  } as unknown as FfmpegTool
  const tool = mediaTools({
    convert: () => undefined as never,
    ffmpeg: () => READY,
    checkSvg: drawsFine
  }).find((t) => t.name === CONVERT_MEDIA)!

  it('not offered in a turn from the phone; a call from one is refused', async () => {
    expect(tool.offered({} as TurnInfo)).toBe(true)
    expect(tool.offered({ phone: true } as TurnInfo)).toBe(false)
    const user = { id: 'u', role: 'user', origin: 'phone', attachments: [] } as unknown as Message
    const r = await tool.check({ image_ids: ['img_1'], format: 'mp4' }, {
      turn: {},
      user,
      messages: [user],
      signal: new AbortController().signal
    } as unknown as ToolCallCtx)
    expect(r).toMatchObject({ ok: false, status: 'refused', tell: /from the phone/ })
  })

  it('through the chat: the PC’s turn offers convert_media, the phone’s doesn’t', async () => {
    const ffmpeg = { current: undefined as FfmpegTool | undefined }
    const svc = { current: undefined as ConvertService | undefined }
    h = await chatHarness(
      'audio-phone-tools',
      {},
      {
        tools: mediaTools({
          convert: () => svc.current!,
          ffmpeg: () => ffmpeg.current!,
          checkSvg: drawsFine
        })
      }
    )
    ffmpeg.current = new FfmpegTool({
      dataDir: h.dataDir,
      allowDownload: () => () => undefined,
      fixtures: {
        exe: { file: process.execPath, prefix: [FAKE_FFMPEG] },
        path: 'C:\\fake\\ffmpeg.exe'
      }
    })
    svc.current = new ConvertService({
      dataDir: h.dataDir,
      db: h.db,
      images: h.images,
      ffmpeg: ffmpeg.current
    })
    const gif = await h.images.save({
      bytes: sampleGif('kite', 3, 200, 32),
      mime: 'image/gif',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'a kite'
    })
    const offered = async (origin?: 'phone'): Promise<string[]> => {
      const s = h!.chat.createSession()
      const from = h!.fake.responses.bodies.length
      await h!.chat.send(
        s.id,
        h!.draft('say hello', { attachments: [{ assetId: gif.id, role: 'reference' }] }),
        origin
      )
      await h!.idle(s.id)
      const body = h!.fake.responses.bodies.slice(from).find((b) => b.path === '/v1/responses')!
      return ((body.body.tools as { name?: string }[] | undefined) ?? []).map((t) => t.name ?? '')
    }
    expect(await offered()).toContain(CONVERT_MEDIA)
    expect(await offered('phone')).not.toContain(CONVERT_MEDIA)

    // Round 2: a Retry started from the phone runs as the phone's turn, even
    // for a message sent on the PC; a Retry on the PC offers it again.
    const chatOps = h.registry.get('openai')!.chat!
    const failNext = (): void => {
      vi.spyOn(chatOps, 'run').mockRejectedValueOnce(
        new ProviderError(appError('network', 'Network', 'the connection dropped'), 'no')
      )
    }
    const s = h.chat.createSession()
    failNext()
    await h.chat.send(
      s.id,
      h.draft('say hello', { attachments: [{ assetId: gif.id, role: 'reference' }] })
    )
    const lastReply = async () =>
      (await h!.messages(s.id)).filter((m) => m.role === 'assistant').at(-1)!
    await h.idle(s.id)
    expect((await lastReply()).status).toBe('failed')
    const retried = async (origin?: 'phone'): Promise<string[]> => {
      const from = h!.fake.responses.bodies.length
      await h!.chat.retry(s.id, (await lastReply()).id, origin)
      await h!.idle(s.id)
      const body = h!.fake.responses.bodies
        .slice(from)
        .filter((b) => b.path === '/v1/responses')
        .at(-1)!
      return ((body.body.tools as { name?: string }[] | undefined) ?? []).map((t) => t.name ?? '')
    }
    expect(await retried('phone')).not.toContain(CONVERT_MEDIA)
    // Failed again, then retried on the PC.
    failNext()
    await h.chat.send(s.id, h.draft('say hello again'))
    await h.idle(s.id)
    expect((await lastReply()).status).toBe('failed')
    expect(await retried()).toContain(CONVERT_MEDIA)
  })
})

describe('4. trim keeps sound and picture on one timeline', () => {
  it('the sound moves by the trim’s start, never to its own first sample', () => {
    const r = checkRecipe({
      inputs: ['v-1'],
      steps: [{ op: 'trim', startMs: 500, endMs: 2500 }],
      output: { format: 'mp4', plays: 1 }
    })
    const { args } = buildArgs(r, {
      inputs: [
        {
          path: 'C:\\d\\v.mp4',
          demuxer: 'mov',
          width: 64,
          height: 64,
          durationMs: 3000,
          fps: 24,
          moving: true,
          audio: true
        }
      ],
      outPath: 'C:\\t\\o.mp4'
    })
    const graph = args[args.indexOf('-filter_complex') + 1]
    const sound = graph.split(';').find((p) => p.startsWith('[0:a]'))!
    expect(sound).toContain('atrim=start=0.500:end=2.500,asetpts=PTS-0.500/TB')
    expect(sound).not.toContain('STARTPTS')
  })
})

describe('5. Stop ends the sound check at once', () => {
  it('a video whose facts are still being read: Stop ends convert_media’s check', async () => {
    c = await convertHarness('audio-stop', { FAKE_FFMPEG: 'video-hang' })
    // A video saved before its size and length were known (its facts are read first).
    const saved = await c.save(
      Buffer.from('000000186674797069736f6d0000020069736f6d', 'hex'),
      'video/mp4',
      'a clip'
    )
    const v = { ...saved, media: 'video' as const }
    delete v.width
    delete v.height
    delete v.durationMs
    c.h.db.assets.put(v)
    const tool = mediaTools({
      convert: () => c!.convert,
      ffmpeg: () => c!.ffmpeg,
      checkSvg: drawsFine
    }).find((t) => t.name === CONVERT_MEDIA)!
    const user = {
      id: 'u',
      role: 'user',
      attachments: [{ assetId: v.id, role: 'reference' }]
    } as unknown as Message
    const stop = new AbortController()
    const t0 = Date.now()
    setTimeout(() => stop.abort(), 100)
    const r = await tool.check({ image_ids: ['img_1'], what: 'convert', format: 'mp4' }, {
      turn: {},
      user,
      messages: [user],
      signal: stop.signal
    } as unknown as ToolCallCtx)
    expect(Date.now() - t0).toBeLessThan(3000)
    expect(r).toMatchObject({ ok: false, tell: 'Stopped.' })
  })
})
