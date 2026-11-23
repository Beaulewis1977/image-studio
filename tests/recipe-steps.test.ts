// Phase 7b: the argument lists for the new steps (golden), and that nothing
// from the recipe but numbers and fixed words reaches the filter graph.

import { describe, expect, it } from 'vitest'
import { checkRecipe } from '../src/shared/recipe'
import { buildArgs, captionJob, type InputFile } from '../src/main/media/recipe-args'

const clip: InputFile = {
  path: 'C:\\lib\\kite.gif',
  demuxer: 'gif',
  width: 1024,
  height: 768,
  durationMs: 2000
}
const OUT = 'C:\\data\\convert-tmp\\job\\out'
const CAP = 'C:\\data\\convert-tmp\\job\\try-1\\caption.png'

const graphOf = (args: string[]): string => args[args.indexOf('-filter_complex') + 1]

function build(recipe: object, inputs: InputFile[] = [clip], ext = 'gif') {
  return buildArgs(checkRecipe(recipe), { inputs, outPath: `${OUT}.${ext}` })
}

describe('size, shape, timing and look (golden)', () => {
  it('every step in its order, to MP4 repeated twice', () => {
    const b = build(
      {
        inputs: ['a'],
        steps: [
          // Given in any order; built in STEP_ORDER.
          { op: 'fade', inMs: 200, outMs: 300 },
          {
            op: 'look',
            brightness: 0.1,
            contrast: 1.2,
            saturation: 0.5,
            grayscale: true,
            sharpen: 1,
            blur: 2
          },
          { op: 'letterbox', aspect: '1:1', color: '#112233' },
          { op: 'scale', width: 480 },
          { op: 'flip', h: true, v: false },
          { op: 'rotate', deg: 180 },
          { op: 'crop', aspect: '4:5' },
          { op: 'interpolate', fps: 24, mode: 'motion' },
          { op: 'boomerang' },
          { op: 'speed', factor: 1.5 },
          { op: 'trim', startMs: 100, endMs: 1900 }
        ],
        output: { format: 'mp4', plays: 2 }
      },
      [clip],
      'mp4'
    )
    expect(graphOf(b.args)).toBe(
      [
        '[0:v]trim=start=0.100:end=1.900,setpts=PTS-STARTPTS,setpts=PTS/1.5[s1]',
        '[s1]split[s2][s3]',
        '[s3]reverse[s4]',
        '[s2][s4]concat=n=2:v=1:a=0[s5]',
        "[s5]tpad=stop_mode=clone:stop_duration=1,minterpolate=fps=24:mi_mode=mci,fps=24,trim=end=2.400,crop=w='min(iw,ih*4/5)':h='min(ih,iw*5/4)',hflip,vflip,hflip," +
          'scale=480:-2:flags=lanczos,format=rgba,' +
          "pad=w='max(iw,ceil(ih*1/1))':h='max(ih,ceil(iw*1/1))':x='(ow-iw)/2':y='(oh-ih)/2':color=0x112233," +
          "lutrgb=r='clip((val-128)*1.2+128+26,0,255)':g='clip((val-128)*1.2+128+26,0,255)':b='clip((val-128)*1.2+128+26,0,255)'," +
          'hue=s=0,unsharp=5:5:1,gblur=sigma=2,' +
          'fade=t=in:st=0:d=0.200,fade=t=out:st=2.100:d=0.300,' +
          'loop=loop=1:size=32767:start=0,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[out]'
      ].join(';')
    )
    // 1800 ms trimmed, ÷1.5, there and back: 2400 ms, twice.
    expect(b.expectedMs).toBe(4800)
    expect(b.plan).toMatchObject({ width: 600, height: 600, fps: 24, frames: 58 })
    // The path only after -i and last; the graph has no path.
    expect(b.args.at(-1)).toBe(`${OUT}.mp4`)
    expect(graphOf(b.args)).not.toMatch(/[\\/]lib|convert-tmp/)
  })

  it('rotate, flip and blend smoothing on their own; an unchanged look adds nothing', () => {
    const g = (steps: object[]) =>
      graphOf(
        build({ inputs: ['a'], steps, output: { format: 'webp', plays: 0 } }, [clip], 'webp').args
      )
    expect(g([{ op: 'rotate', deg: 90 }])).toBe('[0:v]transpose=clock[out]')
    expect(g([{ op: 'rotate', deg: 270 }])).toBe('[0:v]transpose=cclock[out]')
    expect(g([{ op: 'flip', v: true }])).toBe('[0:v]vflip[out]')
    // Held, smoothed, one rate, cut at the planned end (2 s).
    expect(g([{ op: 'interpolate', fps: 30 }])).toBe(
      '[0:v]tpad=stop_mode=clone:stop_duration=1,framerate=fps=30,fps=30,trim=end=2.000[out]'
    )
    expect(g([{ op: 'reverse' }, { op: 'speed', factor: 0.5 }])).toBe(
      '[0:v]setpts=PTS/0.5,reverse[out]'
    )
    expect(g([{ op: 'look' }])).toBe('[0:v]null[out]')
    expect(g([{ op: 'fade', outMs: 5000 }])).toBe('[0:v]fade=t=out:st=0.000:d=2.000[out]')
  })

  it('GIF: the palette comes after every step', () => {
    expect(
      graphOf(
        build({
          inputs: ['a'],
          steps: [{ op: 'look', grayscale: true }],
          output: { format: 'gif', plays: 0 }
        }).args
      )
    ).toBe(
      '[0:v]hue=s=0,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3[out]'
    )
  })

  it('frames from stills: the other steps run after the timing', () => {
    const still: InputFile = { path: 'C:\\lib\\s.png', demuxer: 'png_pipe', width: 64, height: 48 }
    const b = build(
      {
        inputs: ['a', 'b'],
        frameMs: 100,
        steps: [{ op: 'boomerang' }, { op: 'rotate', deg: 90 }, { op: 'fade', inMs: 50 }],
        output: { format: 'webp', plays: 0 }
      },
      [still, still],
      'webp'
    )
    expect(graphOf(b.args)).toBe(
      [
        '[0:v]trim=end_frame=1,scale=64:48:force_original_aspect_ratio=decrease:flags=lanczos,pad=64:48:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=rgba[f0]',
        '[1:v]trim=end_frame=1,scale=64:48:force_original_aspect_ratio=decrease:flags=lanczos,pad=64:48:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=rgba[f1]',
        '[f0][f1]concat=n=2:v=1:a=0[c]',
        '[c]settb=1/1000,setpts=N*100,tpad=stop_mode=clone:stop_duration=0.100,fps=1000/100,trim=end=0.200[s1]',
        '[s1]split[s2][s3]',
        '[s3]reverse[s4]',
        '[s2][s4]concat=n=2:v=1:a=0[s5]',
        '[s5]transpose=clock,fade=t=in:st=0:d=0.050[out]'
      ].join(';')
    )
    expect(b.plan).toMatchObject({ width: 48, height: 64, durationMs: 400 })
  })

  it('a still: no timing, no frame rate', () => {
    const still: InputFile = {
      path: 'C:\\lib\\s.png',
      demuxer: 'png_pipe',
      width: 1000,
      height: 500
    }
    expect(() =>
      build(
        { inputs: ['a'], steps: [{ op: 'speed', factor: 2 }], output: { format: 'gif', plays: 0 } },
        [{ ...still, moving: false }]
      )
    ).toThrow(/doesn’t move/)
  })
})

describe('outputs (golden)', () => {
  const still: InputFile = {
    path: 'C:\\lib\\s.png',
    demuxer: 'png_pipe',
    width: 1000,
    height: 500,
    moving: false
  }
  const tailOf = (args: string[]) => args.slice(args.indexOf('[out]') + 1)

  it('stills: one file (image2, -update 1), JPEG quality, WebP, AVIF in 4:2:0', () => {
    const png = build(
      { inputs: ['a'], steps: [], output: { format: 'png', plays: 1, compression: 6 } },
      [still],
      'png'
    )
    expect(graphOf(png.args)).toBe('[0:v]null[out]')
    expect(tailOf(png.args)).toEqual([
      '-c:v',
      'png',
      '-compression_level',
      '9',
      '-frames:v',
      '1',
      '-update',
      '1',
      '-f',
      'image2',
      '-n',
      `${OUT}.png`
    ])
    const jpg = build(
      { inputs: ['a'], steps: [], output: { format: 'jpeg', plays: 1, quality: 100 } },
      [still],
      'jpg'
    )
    expect(tailOf(jpg.args).slice(0, 4)).toEqual(['-c:v', 'mjpeg', '-q:v', '2'])
    const webp = build(
      { inputs: ['a'], steps: [], output: { format: 'webp-still', plays: 1, lossless: true } },
      [still],
      'webp'
    )
    expect(tailOf(webp.args).slice(0, 6)).toEqual([
      '-c:v',
      'libwebp',
      '-lossless',
      '1',
      '-q:v',
      '80'
    ])
    const avif = build(
      { inputs: ['a'], steps: [], output: { format: 'avif', plays: 1 } },
      [still],
      'avif'
    )
    expect(graphOf(avif.args)).toBe('[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[out]')
    expect(tailOf(avif.args)).toEqual([
      '-c:v',
      'libsvtav1',
      '-crf',
      '30',
      '-preset',
      '8',
      '-frames:v',
      '1',
      '-f',
      'avif',
      '-n',
      `${OUT}.avif`
    ])
  })

  it('a frame, extracted frames and a contact sheet from an animation', () => {
    const at = build({
      inputs: ['a'],
      steps: [],
      output: { format: 'png', plays: 1, pick: { mode: 'at', atMs: 1500 } }
    })
    expect(graphOf(at.args)).toBe('[0:v]trim=start=1.500,setpts=PTS-STARTPTS[out]')
    const frames = buildArgs(
      checkRecipe({
        inputs: ['a'],
        steps: [],
        output: { format: 'jpeg', plays: 1, pick: { mode: 'frames', count: 8 } }
      }),
      { inputs: [clip], outPath: 'C:\\data\\convert-tmp\\job\\frame_%03d.jpg' }
    )
    expect(graphOf(frames.args)).toBe('[0:v]fps=8000/2000[out]')
    expect(frames.args.slice(-6)).toEqual([
      '-frames:v',
      '8',
      '-f',
      'image2',
      '-n',
      'C:\\data\\convert-tmp\\job\\frame_%03d.jpg'
    ])
    expect(frames.plan.files).toBe(8)
    const sheet = build({
      inputs: ['a'],
      steps: [],
      output: { format: 'png', plays: 1, pick: { mode: 'sheet', cols: 8, rows: 4 } }
    })
    expect(graphOf(sheet.args)).toBe('[0:v]fps=32000/2000,scale=512:-1:flags=lanczos,tile=8x4[out]')
    expect(sheet.plan).toMatchObject({ width: 4096, height: 1536 })
  })

  it('GIF colours and dithering; APNG plays; WebP compression; video quality', () => {
    const gif = build({
      inputs: ['a'],
      steps: [],
      output: { format: 'gif', plays: 0, colors: 32, dither: 'sierra2_4a' }
    })
    expect(graphOf(gif.args)).toBe(
      '[0:v]null,split[a][b];[a]palettegen=stats_mode=diff:max_colors=32[p];[b][p]paletteuse=dither=sierra2_4a[out]'
    )
    const apng = build(
      { inputs: ['a'], steps: [], output: { format: 'apng', plays: 2 } },
      [clip],
      'png'
    )
    expect(tailOf(apng.args)).toEqual([
      '-c:v',
      'apng',
      '-plays',
      '2',
      '-f',
      'apng',
      '-n',
      `${OUT}.png`
    ])
    const webp = build(
      { inputs: ['a'], steps: [], output: { format: 'webp', plays: 0, compression: 4 } },
      [clip],
      'webp'
    )
    expect(tailOf(webp.args)).toContain('-compression_level')
    const mp4 = build(
      {
        inputs: ['a'],
        steps: [{ op: 'scale', width: 640 }],
        output: { format: 'mp4', plays: 1, quality: 50 }
      },
      [clip],
      'mp4'
    )
    // 0.11 bits per pixel per frame at 640 × 480, 30 fps.
    expect(tailOf(mp4.args).slice(0, 4)).toEqual(['-c:v', 'h264_mf', '-b:v', '1013760'])
    const vp9 = build(
      { inputs: ['a'], steps: [], output: { format: 'webm-vp9', plays: 1, quality: 100 } },
      [clip],
      'webm'
    )
    expect(tailOf(vp9.args).slice(0, 6)).toEqual(['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '13'])
  })
})

describe('overlays and combining (golden)', () => {
  const still: InputFile = {
    path: 'C:\\lib\\s.png',
    demuxer: 'png_pipe',
    width: 1000,
    height: 500,
    moving: false
  }
  const logo: InputFile = {
    path: 'C:\\lib\\logo.png',
    demuxer: 'png_pipe',
    width: 200,
    height: 100
  }

  it('a caption: the app’s own picture of it, laid over inside the margin; no text reaches ffmpeg', () => {
    const text = 'Sale: 50% off "today" %{pts} \\n [x];rm -rf 🎉'
    const r = checkRecipe({
      inputs: ['a'],
      steps: [
        {
          op: 'caption',
          text,
          font: 'impact',
          sizePct: 10,
          color: '#ff0000',
          position: 'top-right',
          box: true
        },
        { op: 'watermark', assetId: 'w' }
      ],
      output: { format: 'webp', plays: 0 }
    })
    const cap: InputFile = { path: CAP, demuxer: 'png_pipe', width: 300, height: 60 }
    const b = buildArgs(r, {
      inputs: [clip],
      outPath: `${OUT}.webp`,
      caption: cap,
      watermark: logo
    })
    // Its picture is read after the clip, the watermark after it.
    expect(b.args.filter((_a, i) => b.args[i - 1] === '-i')).toEqual([clip.path, CAP, logo.path])
    expect(graphOf(b.args)).toBe(
      '[1:v]format=rgba[s1];[0:v][s1]overlay=x=W-w-31:y=31:format=auto[s2];' +
        '[2:v]scale=205:-1:flags=lanczos,format=rgba[s3];[s2][s3]overlay=x=W-w-31:y=H-h-31:format=auto[s4];' +
        '[s4]null[out]'
    )
    // No drawtext, and the text is nowhere in the arguments.
    expect(b.args.join(' ')).not.toMatch(/drawtext|textfile|fontfile/)
    for (const a of b.args) {
      expect(a).not.toContain('Sale')
      expect(a).not.toContain('%{pts}')
    }
    // What the app draws: the frame it goes on and its margin, the text as typed.
    expect(captionJob(r.steps[0] as never, b.plan)).toEqual({
      text,
      family: 'Impact',
      weight: 400,
      color: '#ff0000',
      align: 'right',
      box: true,
      sizePx: 77,
      frameWidth: 1024,
      frameHeight: 768,
      margin: 31
    })
    // A caption step needs its picture, and a picture needs its step.
    expect(() => buildArgs(r, { inputs: [clip], outPath: `${OUT}.webp`, watermark: logo })).toThrow(
      /caption’s picture is missing/
    )
  })

  it('a watermark: its own input after the others, scaled, faded and placed', () => {
    const b = buildArgs(
      checkRecipe({
        inputs: ['a'],
        steps: [
          { op: 'scale', width: 500 },
          {
            op: 'watermark',
            assetId: 'logo-1',
            position: 'bottom-left',
            widthPct: 20,
            opacity: 0.5
          }
        ],
        output: { format: 'png', plays: 1 }
      }),
      { inputs: [still], outPath: `${OUT}.png`, watermark: logo }
    )
    expect(graphOf(b.args)).toBe(
      [
        '[0:v]scale=500:-1:flags=lanczos[s1]',
        '[1:v]scale=100:-1:flags=lanczos,format=rgba,colorchannelmixer=aa=0.5[s2]',
        '[s1][s2]overlay=x=10:y=H-h-10:format=auto[s3]',
        '[s3]null[out]'
      ].join(';')
    )
    const i = b.args.indexOf('C:\\lib\\logo.png')
    expect(b.args.slice(i - 5, i + 1)).toEqual([
      '-protocol_whitelist',
      'file,pipe',
      '-f',
      'png_pipe',
      '-i',
      'C:\\lib\\logo.png'
    ])
    expect(b.args.indexOf('C:\\lib\\s.png')).toBeLessThan(i)
    // No watermark image without the step, and no step without its image.
    expect(() =>
      buildArgs(checkRecipe({ inputs: ['a'], steps: [], output: { format: 'png', plays: 1 } }), {
        inputs: [still],
        outPath: `${OUT}.png`,
        watermark: logo
      })
    ).toThrow(/without a watermark step/)
    expect(() =>
      build(
        {
          inputs: ['a'],
          steps: [{ op: 'watermark', assetId: 'logo-1' }],
          output: { format: 'png', plays: 1 }
        },
        [still],
        'png'
      )
    ).toThrow(/missing/)
  })

  it('join, side by side, a grid, and a slideshow with cross-fades', () => {
    const short: InputFile = {
      ...clip,
      path: 'C:\\lib\\b.webm',
      demuxer: 'matroska',
      durationMs: 500
    }
    const join = build(
      { kind: 'join', inputs: ['a', 'b'], steps: [], output: { format: 'mp4', plays: 1 } },
      [clip, short],
      'mp4'
    )
    expect(graphOf(join.args)).toBe(
      [
        '[0:v]fps=30,scale=1024:768:force_original_aspect_ratio=decrease:flags=lanczos,pad=1024:768:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=rgba[t0]',
        '[1:v]fps=30,scale=1024:768:force_original_aspect_ratio=decrease:flags=lanczos,pad=1024:768:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1,format=rgba[t1]',
        '[t0][t1]concat=n=2:v=1:a=0[c]',
        '[c]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[out]'
      ].join(';')
    )
    expect(join.expectedMs).toBe(2500)
    const row = build(
      { kind: 'stack', inputs: ['a', 'b'], steps: [], output: { format: 'gif', plays: 0 } },
      [clip, short]
    )
    expect(graphOf(row.args)).toContain(
      '[0:v]fps=20,scale=-2:768:flags=lanczos,setsar=1,format=rgba[t0]'
    )
    expect(graphOf(row.args)).toContain('[t0][t1]hstack=inputs=2:shortest=1[c]')
    expect(row.args).toContain('-r')
    const grid = build(
      {
        kind: 'stack',
        layout: 'grid',
        inputs: ['a', 'b', 'c'],
        steps: [],
        output: { format: 'png', plays: 1 }
      },
      [still, still, still],
      'png'
    )
    expect(graphOf(grid.args)).toContain(
      '[t0][t1][t2]xstack=inputs=3:layout=0_0|w0_0|0_h0:fill=black@0:shortest=1[c]'
    )
    // Stills have no frame rate.
    expect(graphOf(grid.args)).not.toContain('fps=')
    const slides = build(
      {
        inputs: ['a', 'b', 'c'],
        frameMs: 1000,
        crossfadeMs: 250,
        steps: [],
        output: { format: 'webm-vp9', plays: 1 }
      },
      [still, still, still],
      'webm'
    )
    const g = graphOf(slides.args)
    expect(g).toContain('loop=loop=-1:size=1,fps=30,trim=duration=1.000,setpts=PTS-STARTPTS[x0]')
    expect(g).toContain('[x0][f1]xfade=transition=fade:duration=0.250:offset=0.750[x1]')
    expect(g).toContain('[x1][f2]xfade=transition=fade:duration=0.250:offset=1.500[x2]')
    expect(g).toContain('[x2]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[out]')
    expect(slides.expectedMs).toBe(2500)
  })
})
