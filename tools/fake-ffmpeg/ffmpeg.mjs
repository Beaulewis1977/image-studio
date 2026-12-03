// A fake ffmpeg for tests and fixtures mode (Phase 7): run with node (or
// Electron as node) and the app's real argument lists. It answers -version
// and -encoders like an LGPL build, refuses arguments the app must never
// send (no -nostdin, an input without `-protocol_whitelist file,pipe`, a
// network address, an output that isn't new), reports progress like
// `-progress pipe:1`, and writes a tiny real file of the output's type.
// FAKE_FFMPEG=fail | slow | hang | no-mf | no-aac | no-opus | gpl changes what it does.
// An audio file's read (`-map 0:a:0 -c copy -f null -`) reports one audio
// stream of FAKE_FFMPEG_AUDIO_MS (default 4000) ms; FAKE_FFMPEG_AUDIO=none
// reports no sound, =video a moving picture too.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { extname, isAbsolute } from 'node:path'

const args = process.argv.slice(2)
const mode = process.env.FAKE_FFMPEG ?? ''
const out = (s) => process.stdout.write(s)
const err = (s) => process.stderr.write(s)

// probe-hang: the version check never answers (a slow first start), so Stop must end it.
if (mode === 'probe-hang' && args.includes('-version')) {
  setInterval(() => undefined, 1000)
  await new Promise(() => undefined)
}
if (args.includes('-version')) {
  const conf =
    mode === 'gpl'
      ? '--enable-gpl --enable-version3 --enable-libx264'
      : '--enable-version3 --enable-libwebp --enable-libvpx --enable-libsvtav1 --enable-libaom'
  out(
    `ffmpeg version n9.0.2-39-g7adfbe40dc-20261031 Copyright (c) 2000-2026 the FFmpeg developers\nbuilt with gcc 15\nconfiguration: ${conf}\nlibavutil      60.  8.100 / 60.  8.100\n`
  )
  process.exit(0)
}
if (args.includes('-encoders')) {
  const list = [
    ' V....D gif                  GIF (Graphics Interchange Format)',
    ' V....D apng                 APNG (Animated Portable Network Graphics) image',
    ' VF...D png                  PNG (Portable Network Graphics) image',
    ' VFS..D mjpeg                MJPEG (Motion JPEG)',
    ' V....D libwebp_anim         libwebp WebP image (codec webp)',
    ' V....D libwebp              libwebp WebP image (codec webp)',
    ' V....D libvpx-vp9           libvpx VP9 (codec vp9)',
    ' V....D libsvtav1            SVT-AV1(Scalable Video Technology for AV1) encoder (codec av1)',
    ' V....D libaom-av1           libaom AV1 (codec av1)'
  ]
  if (mode !== 'no-mf')
    list.push(' V....D h264_mf              H264 via MediaFoundation (codec h264)')
  if (mode !== 'no-aac') list.push(' A....D aac                  AAC (Advanced Audio Coding)')
  if (mode !== 'no-opus') list.push(' A....D libopus              libopus Opus (codec opus)')
  out(`Encoders:\n V..... = Video\n A..... = Audio\n ------\n${list.join('\n')}\n`)
  process.exit(0)
}

if (args.includes('-filters')) {
  const names = [
    'minterpolate',
    'framerate',
    'xfade',
    'xstack',
    'hstack',
    'vstack',
    'tile',
    'reverse',
    'lutrgb',
    'hue',
    'unsharp',
    'gblur',
    'overlay',
    'colorchannelmixer',
    'colorkey',
    'scale',
    'fps'
  ]
  const list = names
    .filter((n) => !(mode === 'no-overlay' && n === 'overlay'))
    .map((n) => ` TS ${n.padEnd(17)} V->V       ${n}`)
  out(`Filters:\n  T.. = Timeline support\n ------\n${list.join('\n')}\n`)
  process.exit(0)
}

// A conversion: check it the way the app promises to build it.
const fail = (code, msg) => {
  err(`${msg}\n`)
  process.exit(code)
}
if (!args.includes('-nostdin')) fail(3, 'fake ffmpeg: -nostdin missing')
const inputs = []
for (let i = 0; i < args.length; i++) {
  if (args[i] !== '-i') continue
  const p = args[i + 1]
  const wl = args.lastIndexOf('-protocol_whitelist', i)
  if (wl < 0 || args[wl + 1] !== 'file,pipe' || args.slice(wl, i).includes('-i'))
    fail(3, `fake ffmpeg: input ${p} has no -protocol_whitelist file,pipe`)
  // Each input's demuxer is forced (from its bytes), never probed.
  const DEMUXERS = [
    'gif',
    'apng',
    'png_pipe',
    'jpeg_pipe',
    'webp_anim',
    'webp_pipe',
    'mov',
    'matroska',
    'image2',
    'mp3',
    'wav',
    'aac',
    'ogg',
    'flac'
  ]
  if (args[i - 2] !== '-f' || !DEMUXERS.includes(args[i - 1]))
    fail(3, `fake ffmpeg: input ${p} has no -f with an allowed demuxer`)
  if (!isAbsolute(p) || /^[a-z]+:\/\//i.test(p))
    fail(3, `fake ffmpeg: input ${p} isn't a local file`)
  // image2: the app's own numbered frames (the first must be there).
  const first = args[i - 1] === 'image2' ? p.replace('%04d', '0001') : p
  if (args[i - 1] === 'image2' && !/svg_%04d\.png$/.test(p))
    fail(3, `fake ffmpeg: image2 only reads the app's own svg_%04d.png frames`)
  if (!existsSync(first)) fail(1, `${p}: No such file or directory`)
  inputs.push(p)
}
if (!inputs.length) fail(1, 'fake ffmpeg: no input')
// Reading a video's facts (`-c copy -f null -`, nothing written): what the
// pinned ffmpeg prints about its input. Its tiny files have no real facts, so
// FAKE_FFMPEG_VIDEO=WxH@fps/ms gives them (e.g. 512x288@30/3600); without
// it, no video stream is reported (the app keeps its plan's numbers).
if (args.at(-1) === '-' && args.at(-2) === 'null' && args.at(-3) === '-f') {
  if (!args.includes('copy')) fail(3, 'fake ffmpeg: a video is read without decoding (-c copy)')
  // An audio file's read: its first audio stream copied to nowhere.
  if (args[args.indexOf('-map') + 1] === '0:a:0') {
    const kind = process.env.FAKE_FFMPEG_AUDIO ?? ''
    const ms = Number(process.env.FAKE_FFMPEG_AUDIO_MS ?? 4000)
    err(`Input #0, mp3, from '${inputs[0]}':\n  Duration: 00:00:00.00, start: 0.000000\n`)
    if (kind === 'video') err('  Stream #0:0: Video: h264, yuv420p, 320x240, 30 fps\n')
    if (kind !== 'none') {
      err('  Stream #0:1: Audio: mp3, 44100 Hz, stereo, fltp, 128 kb/s\n')
      out(`out_time_us=${ms * 1000}\nprogress=end\n`)
    } else fail(1, "Stream map '0:a:0' matches no streams.")
    process.exit(0)
  }
  // video-hang: the read never ends (a slow disk), so Stop and quitting must end it.
  if (mode === 'video-hang') {
    setInterval(() => undefined, 1000)
    await new Promise(() => undefined)
  }
  const v = /^(\d+)x(\d+)@(\d+)\/(\d+)$/.exec(process.env.FAKE_FFMPEG_VIDEO ?? '')
  err(`Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '${inputs[0]}':\n`)
  if (v) {
    const [, vw, vh, fps, ms] = v.map(Number)
    const sec = String(Math.floor(ms / 1000)).padStart(2, '0')
    const cs = String(Math.round((ms % 1000) / 10)).padStart(2, '0')
    err(
      `  Duration: 00:00:${sec}.${cs}, start: 0.000000, bitrate: 100 kb/s\n  Stream #0:0[0x1](und): Video: h264 (Constrained Baseline) (avc1 / 0x31637661), yuv420p(progressive), ${vw}x${vh}, 100 kb/s, SAR 1:1 DAR 1:1, ${fps} fps, ${fps} tbr, 15360 tbn (default)\n`
    )
    out(`frame=${Math.round((ms * fps) / 1000)}\nout_time_us=${ms * 1000}\nprogress=end\n`)
  }
  process.exit(0)
}
if (!args.includes('-n')) fail(3, 'fake ffmpeg: -n (never overwrite) missing')
const output = args[args.length - 1]
// Save for print (Phase 14c): -vf scale=W:-1 of a PNG writes a real RGBA PNG
// W wide, its height following the input's shape (rounded, as ffmpeg does).
const printScale = /^scale=(\d+):-1:flags=lanczos,format=rgba$/.exec(
  args.includes('-vf') ? args[args.indexOf('-vf') + 1] : ''
)
if (!isAbsolute(output)) fail(3, 'fake ffmpeg: output must be a full path')
if (existsSync(output)) fail(1, `File '${output}' already exists. Exiting.`)
// Extracted frames: a numbered pattern, -frames:v of them.
const pattern = output.includes('%03d')
const count = pattern ? Number(args[args.indexOf('-frames:v') + 1]) : 1
const codec = args.includes('-c:v') ? args[args.indexOf('-c:v') + 1] : ''
// FAKE_FFMPEG_PAD=n: about n bytes more, less with fewer GIF colours or a lower quality (fit-under tests).
const graph = args.includes('-filter_complex') ? args[args.indexOf('-filter_complex') + 1] : ''
// A caption is a picture the app drew (an input), never text for ffmpeg to draw.
if (/drawtext|textfile|fontfile/.test(graph))
  fail(3, 'fake ffmpeg: captions are drawn by the app, never by drawtext')
const colors = Number(/max_colors=(\d+)/.exec(graph)?.[1] ?? 256)
const q = args.includes('-q:v') ? Number(args[args.indexOf('-q:v') + 1]) : 100
const width = Number(/scale=(\d+):/.exec(graph)?.[1] ?? 1024)
const pad = Math.round(
  Number(process.env.FAKE_FFMPEG_PAD ?? 0) *
    (colors / 256) *
    (codec === 'mjpeg' ? 1 : q / 100) *
    (width / 1024) ** 2
)
if (mode === 'fail') fail(1, 'Error while filtering: Invalid argument')

const total = Number(process.env.FAKE_FFMPEG_MS ?? 1800)
const steps = mode === 'slow' || mode === 'hang' ? 40 : 4
const delay = mode === 'slow' ? 50 : mode === 'hang' ? 1000 : 5
let n = 0
const tick = () => {
  n++
  out(
    `frame=${n}\nout_time_us=${Math.round((total * 1000 * n) / steps)}\nprogress=${n < steps ? 'continue' : 'end'}\n`
  )
  if (n < steps) return setTimeout(tick, delay)
  const bytes = printScale
    ? scaledPng(Number(printScale[1]))
    : Buffer.concat([sample(extname(output).toLowerCase()), Buffer.alloc(pad)])
  if (pattern)
    for (let i = 1; i <= count; i++)
      writeFileSync(output.replace('%03d', String(i).padStart(3, '0')), bytes, { flag: 'wx' })
  else writeFileSync(output, bytes, { flag: 'wx' })
  process.exit(0)
}
setTimeout(tick, delay)

/** A tiny file of that type (enough for the app's own checks). */
function sample(ext) {
  if (ext === '.png') {
    const sig = Buffer.from('89504e470d0a1a0a', 'hex')
    const chunk = (type, data) => {
      const h = Buffer.alloc(8)
      h.writeUInt32BE(data.length, 0)
      h.write(type, 4, 'latin1')
      return Buffer.concat([h, data, Buffer.alloc(4)])
    }
    const ihdr = Buffer.from('0000000100000001080600000000', 'hex').subarray(0, 13)
    const actl = Buffer.from('0000000200000000', 'hex')
    return Buffer.concat([
      sig,
      chunk('IHDR', ihdr),
      ...(codec === 'apng' ? [chunk('acTL', actl)] : []),
      chunk('IDAT', Buffer.from('789c6300010000050001', 'hex')),
      chunk('IEND', Buffer.alloc(0))
    ])
  }
  if (ext === '.jpg') return Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex')
  if (ext === '.avif')
    return Buffer.from('0000001c667479706176696600000000617669666d6966316d696166', 'hex')
  if (ext === '.webp' && codec === 'libwebp') {
    const body = Buffer.concat([
      Buffer.from('WEBPVP8 ', 'latin1'),
      Buffer.from([4, 0, 0, 0, 0, 0, 0, 0])
    ])
    const riff = Buffer.alloc(8)
    riff.write('RIFF', 0, 'latin1')
    riff.writeUInt32LE(body.length, 4)
    return Buffer.concat([riff, body])
  }
  if (ext === '.gif') {
    // Two 1×1 frames, 100 ms each, looping forever.
    return Buffer.from(
      '47494638396101000100800000000000ffffff21ff0b4e45545343415045322e30030100000021f904040a0000002c000000000100010000020244010021f904040a0000002c00000000010001000002024401003b',
      'hex'
    )
  }
  if (ext === '.webp') {
    const anim = Buffer.from(
      'ANIM\u0006\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000',
      'latin1'
    )
    const anmf = () => {
      const d = Buffer.alloc(16)
      d.writeUIntLE(100, 12, 3)
      const h = Buffer.alloc(8)
      h.write('ANMF', 0, 'latin1')
      h.writeUInt32LE(16, 4)
      return Buffer.concat([h, d])
    }
    const vp8x = Buffer.concat([
      Buffer.from('VP8X', 'latin1'),
      Buffer.from([10, 0, 0, 0, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    ])
    const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), vp8x, anim, anmf(), anmf()])
    const riff = Buffer.alloc(8)
    riff.write('RIFF', 0, 'latin1')
    riff.writeUInt32LE(body.length, 4)
    return Buffer.concat([riff, body])
  }
  if (ext === '.mp4') {
    const ftyp = Buffer.from('00000018667479706973366d0000020069736f6d6d703431', 'hex')
    return Buffer.concat([ftyp, Buffer.from('0000000866726565', 'hex')])
  }
  if (ext === '.webm')
    return Buffer.from('1a45dfa39f4286810142f7810142f2810442f381084282847765626d', 'hex')
  return Buffer.from('fake')
}

/** A real RGBA PNG `w` wide, as tall as the input PNG's shape says (a gray gradient). */
function scaledPng(w) {
  const src = readFileSync(args[args.indexOf('-i') + 1])
  const iw = src.readUInt32BE(16)
  const ih = src.readUInt32BE(20)
  const h = Math.floor((2 * w * ih + iw) / (2 * iw))
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf) => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = y * (w * 4 + 1) + 1 + x * 4
      raw[o] = raw[o + 1] = raw[o + 2] = (x + y) & 255
      raw[o + 3] = 255
    }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}
