// Phase 7: the one-time ffmpeg download and running ffmpeg safely. A local
// fake server stands in for GitHub (never the real download), and the fake
// ffmpeg (tools/fake-ffmpeg) for the build. Checked: only the pinned URL and
// its one redirect host, while the install runs; size and SHA-256 before
// unpacking; only ffmpeg.exe, its DLLs and the license, by file name;
// the LGPL build only; nothing kept when anything fails; "your own" ffmpeg
// is never touched; the runner (no shell, small env, timeout, cancel).

import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FfmpegTool, type ToolDownload } from '../src/main/media/ffmpeg-tool'
import { parseFacts, runFfmpeg, type FfmpegExe } from '../src/main/media/ffmpeg-run'
import { ToolDownloads, policyAllows } from '../src/main/core/net-guard'
import { FFMPEG_PIN, type FfmpegPin } from '../src/shared/ffmpeg-pin'
import { makeTemp, removeTemp } from './helpers'

const FAKE = join(process.cwd(), 'tools', 'fake-ffmpeg', 'ffmpeg.mjs')
const fakeExe =
  (env: Record<string, string> = {}): ((p: string) => FfmpegExe) =>
  () => ({
    file: process.execPath,
    prefix: [FAKE],
    env
  })

let dir = ''
let server: Server | undefined
beforeEach(async () => {
  dir = await makeTemp('ffmpeg-tool')
})
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server = undefined
  await removeTemp(dir)
})

const ROOT = 'ffmpeg-n9.0.2-39-g7adfbe40dc-win64-lgpl-shared-9.0'
function zipOf(extra: Record<string, Uint8Array> = {}): Uint8Array {
  const b = (s: string) => new TextEncoder().encode(s)
  return zipSync({
    [`${ROOT}/bin/ffmpeg.exe`]: b('fake exe'),
    [`${ROOT}/bin/avcodec-62.dll`]: b('dll'),
    [`${ROOT}/bin/ffprobe.exe`]: b('not needed'),
    [`${ROOT}/LICENSE.txt`]: b('GNU LESSER GENERAL PUBLIC LICENSE v3'),
    [`${ROOT}/doc/readme.txt`]: b('docs'),
    ...extra
  })
}

/** A fake GitHub: /dl redirects (302) to /signed on the same server, which serves the zip. */
async function fakeGithub(
  body: Uint8Array,
  opts: { redirectTo?: string; lie?: number } = {}
): Promise<{ pin: FfmpegPin; hits: string[] }> {
  const hits: string[] = []
  server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url} auth=${req.headers.authorization ?? ''}`)
    if (req.url === '/dl/ffmpeg.zip') {
      res.writeHead(302, { Location: opts.redirectTo ?? '/signed?sig=abc' })
      return res.end()
    }
    if (req.url?.startsWith('/signed')) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(opts.lie ?? body.byteLength)
      })
      return res.end(Buffer.from(body))
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  const port = (server!.address() as AddressInfo).port
  const pin: FfmpegPin = {
    ...FFMPEG_PIN,
    url: `http://127.0.0.1:${port}/dl/ffmpeg.zip`,
    redirectHosts: [`127.0.0.1:${port}`],
    bytes: body.byteLength,
    sha256: createHash('sha256').update(body).digest('hex')
  }
  return { pin, hits }
}

function tool(pin: FfmpegPin, allowed: ToolDownload[] = [], env: Record<string, string> = {}) {
  return new FfmpegTool({
    dataDir: dir,
    pin,
    runAs: fakeExe(env),
    allowDownload: (d) => {
      allowed.push(d)
      return () => allowed.splice(allowed.indexOf(d), 1)
    }
  })
}

describe('the ffmpeg download', () => {
  it('downloads the pinned file once, checks it, keeps only what’s needed', async () => {
    const { pin, hits } = await fakeGithub(zipOf())
    const allowed: ToolDownload[] = []
    const t = tool(pin, allowed)
    await t.load()
    expect(t.status().state).toBe('none')
    const s = await t.install()
    expect(s).toMatchObject({ state: 'ready', source: 'download', license: 'LGPL-3.0' })
    expect(s.version).toMatch(/^n9\.0\.2-39-g7adfbe40dc/)
    expect(s.encoders).toEqual({
      gif: true,
      webp: true,
      h264: true,
      vp9: true,
      av1: true,
      apng: true,
      png: true,
      jpeg: true,
      webpStill: true,
      aac: true,
      opus: true,
      av1Encoder: 'libsvtav1'
    })
    // The network was open only while it ran, and never carried a key.
    expect(allowed).toHaveLength(0)
    expect(hits).toEqual(['GET /dl/ffmpeg.zip auth=', 'GET /signed?sig=abc auth='])
    const home = join(dir, 'tools', 'ffmpeg', 'n9.0.2-39-g7adfbe40dc')
    expect((await readdir(join(home, 'bin'))).sort()).toEqual(['avcodec-62.dll', 'ffmpeg.exe'])
    expect(existsSync(join(home, 'LICENSE.txt'))).toBe(true)
    expect(existsSync(join(home, 'download.zip'))).toBe(false)
    expect((await readdir(join(dir, 'tools', 'ffmpeg'))).sort()).toEqual(['n9.0.2-39-g7adfbe40dc'])
    // After a restart it's still set up, and isn't downloaded again.
    const again = tool(pin)
    await again.load()
    expect(again.status()).toMatchObject({ state: 'ready', source: 'download' })
    expect(await again.exe()).toBeTruthy()
    expect(hits).toHaveLength(2)
  })

  it('Stop while it’s unpacked and checked: nothing is installed (review 4)', async () => {
    const { pin } = await fakeGithub(zipOf())
    const t: FfmpegTool = new FfmpegTool({
      dataDir: dir,
      pin,
      // Stop clicked while the new ffmpeg is being checked ("Checking…").
      runAs: (p) => {
        t.cancel()
        return fakeExe({})(p)
      },
      allowDownload: () => () => undefined
    })
    await t.load()
    await expect(t.install()).rejects.toThrow(/stopped\. Nothing was kept/)
    expect(t.status()).toMatchObject({ state: 'none' })
    expect(await readdir(join(dir, 'tools', 'ffmpeg'))).toEqual([])
    // Not set up after a restart either.
    const again = tool(pin)
    await again.load()
    expect(again.status().state).toBe('none')
  })

  it('Stop during “Checking it runs…” ends the check at once (fifth review)', async () => {
    const { pin } = await fakeGithub(zipOf())
    let started = 0
    const t: FfmpegTool = new FfmpegTool({
      dataDir: dir,
      pin,
      // The version check never answers by itself; Stop is clicked while it runs.
      runAs: (p) => {
        started = Date.now()
        setTimeout(() => t.cancel(), 300)
        return fakeExe({ FAKE_FFMPEG: 'probe-hang' })(p)
      },
      allowDownload: () => () => undefined
    })
    await t.load()
    await expect(t.install()).rejects.toThrow(/stopped\. Nothing was kept/)
    // Ended by Stop, not by the probe's 20-second time limit.
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(t.status()).toMatchObject({ state: 'none' })
    expect(await readdir(join(dir, 'tools', 'ffmpeg'))).toEqual([])
  }, 15_000)

  it('a wrong SHA-256: refused, nothing kept', async () => {
    const { pin } = await fakeGithub(zipOf())
    const t = tool({ ...pin, sha256: '0'.repeat(64) })
    await expect(t.install()).rejects.toThrow(/SHA-256 doesn’t match.*Nothing was kept/)
    expect(t.status()).toMatchObject({ state: 'none' })
    expect(t.status().problem).toMatch(/SHA-256/)
    expect(await readdir(join(dir, 'tools', 'ffmpeg'))).toEqual([])
  })

  it('a redirect anywhere else, or a file of another size: refused', async () => {
    const a = await fakeGithub(zipOf(), { redirectTo: 'https://evil.example/ffmpeg.zip' })
    await expect(tool(a.pin).install()).rejects.toThrow(/redirected to evil\.example/)
    await new Promise<void>((r) => server!.close(() => r()))
    const b = await fakeGithub(zipOf(), { lie: 999 })
    await expect(tool(b.pin).install()).rejects.toThrow(/expected size/)
    expect(await readdir(join(dir, 'tools', 'ffmpeg'))).toEqual([])
  })

  it('nothing in the zip chooses where a file goes', async () => {
    const body = zipOf({
      [`${ROOT}/bin/../../../evil.dll`]: new Uint8Array([1]),
      '../escape.exe': new Uint8Array([1]),
      [`${ROOT}/bin/sub/inner.dll`]: new Uint8Array([1])
    })
    const { pin } = await fakeGithub(body)
    await tool(pin).install()
    const home = join(dir, 'tools', 'ffmpeg', 'n9.0.2-39-g7adfbe40dc')
    expect((await readdir(join(home, 'bin'))).sort()).toEqual(['avcodec-62.dll', 'ffmpeg.exe'])
    expect(existsSync(join(dir, 'evil.dll'))).toBe(false)
    expect(existsSync(join(dir, 'tools', 'escape.exe'))).toBe(false)
  })

  it('a GPL build isn’t kept (the app downloads the LGPL one only)', async () => {
    const { pin } = await fakeGithub(zipOf())
    await expect(tool(pin, [], { FAKE_FFMPEG: 'gpl' }).install()).rejects.toThrow(/isn’t the LGPL/)
    expect(await readdir(join(dir, 'tools', 'ffmpeg'))).toEqual([])
  })

  it('Remove deletes only the app’s own ffmpeg folder', async () => {
    const { pin } = await fakeGithub(zipOf())
    const t = tool(pin)
    await t.install()
    await writeFile(join(dir, 'tools', 'keep.txt'), 'mine')
    expect(await t.remove()).toMatchObject({ state: 'none' })
    expect(existsSync(join(dir, 'tools', 'ffmpeg', 'n9.0.2-39-g7adfbe40dc'))).toBe(false)
    expect(existsSync(join(dir, 'tools', 'keep.txt'))).toBe(true)
  })
})

describe('your own ffmpeg.exe', () => {
  it('is run once to check it, then only forgotten (never touched)', async () => {
    const own = join(dir, 'mine', 'ffmpeg.exe')
    await mkdir(join(dir, 'mine'), { recursive: true })
    await writeFile(own, 'my exe')
    const t = tool(FFMPEG_PIN, [], { FAKE_FFMPEG: 'gpl' })
    const s = await t.useOwn(own)
    expect(s).toMatchObject({ state: 'ready', source: 'own', path: own, license: 'GPL-3.0' })
    await t.remove()
    expect(existsSync(own)).toBe(true)
    expect(t.status().state).toBe('none')
    await expect(t.useOwn('ffmpeg.exe')).rejects.toThrow(/Pick ffmpeg\.exe/)
    await expect(t.useOwn(join(dir, 'nope.exe'))).rejects.toThrow(/isn’t there/)
  })

  it('a filter list checked by an older app isn’t used (every step is tried until it’s checked again)', async () => {
    const own = join(dir, 'mine', 'ffmpeg.exe')
    await mkdir(join(dir, 'mine'), { recursive: true })
    await writeFile(own, 'my exe')
    const t = tool(FFMPEG_PIN)
    expect((await t.useOwn(own)).filters).toBeDefined()
    // As 1.6.x saved it: the list without the names it was checked for.
    const file = join(dir, 'tools', 'ffmpeg.json')
    const { filtersFor: _f, ...old } = JSON.parse(await readFile(file, 'utf8'))
    await writeFile(file, JSON.stringify({ ...old, filters: ['hue'] }))
    const again = tool(FFMPEG_PIN)
    await again.load()
    expect(again.status().state).toBe('ready')
    expect(again.status().filters).toBeUndefined()
  })

  it('without H.264 (a Windows N edition): said in its encoders', async () => {
    const own = join(dir, 'ffmpeg.exe')
    await writeFile(own, 'x')
    const s = await tool(FFMPEG_PIN, [], { FAKE_FFMPEG: 'no-mf' }).useOwn(own)
    expect(s.encoders).toMatchObject({ h264: false, gif: true, vp9: true })
  })
})

describe('the network guard for the download', () => {
  it('only while allowed: the pinned URL and HTTPS on its redirect host, GET only', () => {
    const tools = new ToolDownloads()
    const policy = { bases: ['https://api.openai.com/v1'], tools }
    const url = FFMPEG_PIN.url
    const signed = 'https://release-assets.githubusercontent.com/github-production/x?sig=1'
    expect(policyAllows(url, policy)).toBe(false)
    const undo = tools.allow({ url, redirectHosts: FFMPEG_PIN.redirectHosts })
    expect(policyAllows(url, policy)).toBe(true)
    expect(policyAllows(signed, policy)).toBe(true)
    expect(policyAllows(signed, policy, 'POST')).toBe(false)
    expect(policyAllows('http://release-assets.githubusercontent.com/x', policy)).toBe(false)
    expect(policyAllows('https://release-assets.githubusercontent.com:8443/x', policy)).toBe(false)
    expect(policyAllows('https://github.com/other/file.zip', policy)).toBe(false)
    expect(policyAllows('https://evil.example/x', policy)).toBe(false)
    undo()
    undo()
    expect(policyAllows(url, policy)).toBe(false)
    expect(policyAllows(signed, policy)).toBe(false)
  })
})

describe('running ffmpeg', () => {
  it('reads the build’s facts', () => {
    const f = parseFacts(
      'ffmpeg version n9.0.2 Copyright\nconfiguration: --enable-version3 --enable-libwebp\n',
      ' V....D gif   GIF\n V....D libwebp_anim  x\n V....D h264_mf  x\n A....D aac  AAC\n'
    )
    expect(f).toEqual({
      version: 'n9.0.2',
      license: 'LGPL-3.0',
      encoders: {
        gif: true,
        webp: true,
        h264: true,
        vp9: false,
        av1: false,
        apng: false,
        png: false,
        jpeg: false,
        webpStill: false,
        // Sound (Phase 9b): audio encoders' lines start with A.
        aac: true,
        opus: false
      }
    })
    expect(parseFacts('not ffmpeg', '')).toBeNull()
    expect(
      parseFacts('ffmpeg version x\nconfiguration: --enable-gpl --enable-nonfree', '')?.license
    ).toBe('nonfree')
  })

  it('a time limit, Cancel, and only safe arguments', async () => {
    const exe = { file: process.execPath, prefix: [FAKE], env: { FAKE_FFMPEG: 'hang' } }
    const input = join(dir, 'in.gif')
    await writeFile(input, 'x')
    const args = [
      '-nostdin',
      '-protocol_whitelist',
      'file,pipe',
      '-f',
      'gif',
      '-i',
      input,
      '-n',
      join(dir, 'o.gif')
    ]
    const slow = await runFfmpeg(exe, args, { cwd: dir, timeoutMs: 300 })
    expect(slow.timedOut).toBe(true)
    expect(existsSync(join(dir, 'o.gif'))).toBe(false)
    const stop = new AbortController()
    const p = runFfmpeg(exe, args, { cwd: dir, timeoutMs: 10_000, signal: stop.signal })
    stop.abort()
    expect((await p).cancelled).toBe(true)
    expect(() => runFfmpeg(exe, ['a\0b'], { cwd: dir, timeoutMs: 1000 })).toThrow(/isn’t allowed/)
    expect(() => runFfmpeg({ file: 'ffmpeg.exe' }, [], { cwd: dir, timeoutMs: 1000 })).toThrow(
      /full path/
    )
    // Progress comes from -progress pipe:1.
    const seen: number[] = []
    const ok = await runFfmpeg({ ...exe, env: {} }, args, {
      cwd: dir,
      timeoutMs: 10_000,
      onProgress: (ms) => seen.push(ms)
    })
    expect(ok.code).toBe(0)
    expect(seen.at(-1)).toBe(1800)
    expect(existsSync(join(dir, 'o.gif'))).toBe(true)
  })
})

describe('the phone', () => {
  it('can’t reach ffmpeg (no download, pick or remove)', async () => {
    const { RPC } = await import('../src/main/phone/rpc')
    for (const [name, m] of Object.entries(RPC)) {
      expect(name).not.toMatch(/ffmpeg/i)
      expect(m.channel).not.toMatch(/^ffmpeg:/)
    }
  })
})

describe('saving the download', () => {
  it('a write error (no folder, a folder in the way) fails the install, never the app', async () => {
    const body = () => new Response(new Uint8Array(64 * 1024)).body!
    const { saveDownload } = await import('../src/main/media/ffmpeg-tool')
    await expect(saveDownload(body(), join(dir, 'missing', 'x.zip'), 1e6)).rejects.toThrow(
      /couldn’t be saved/
    )
    await mkdir(join(dir, 'taken.zip'))
    await expect(saveDownload(body(), join(dir, 'taken.zip'), 1e6)).rejects.toThrow(
      /couldn’t be saved/
    )
    // Never over an existing file.
    await writeFile(join(dir, 'there.zip'), 'old')
    await expect(saveDownload(body(), join(dir, 'there.zip'), 1e6)).rejects.toThrow(
      /couldn’t be saved/
    )
    // And it still works otherwise.
    const ok = await saveDownload(body(), join(dir, 'ok.zip'), 1e6)
    expect(ok.size).toBe(64 * 1024)
  })
})
