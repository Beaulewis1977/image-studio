// Phase 7b: the argument lists for the new steps (golden), and that nothing
// from the recipe but numbers and fixed words reaches the filter graph.

import { describe, expect, it } from 'vitest'
import { checkRecipe } from '../src/shared/recipe'
import { buildArgs, type InputFile } from '../src/main/media/recipe-args'

const clip: InputFile = {
  path: 'C:\\lib\\kite.gif',
  demuxer: 'gif',
  width: 1024,
  height: 768,
  durationMs: 2000
}
const OUT = 'C:\\data\\convert-tmp\\job\\out'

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
        "[s5]minterpolate=fps=24:mi_mode=mci,crop=w='min(iw,ih*4/5)':h='min(ih,iw*5/4)',hflip,vflip,hflip," +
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
    expect(g([{ op: 'interpolate', fps: 30 }])).toBe('[0:v]framerate=fps=30[out]')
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
