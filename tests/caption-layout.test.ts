// A caption is wrapped to the frame and made smaller until it fits inside it
// with a margin (real-data check of PR #20: ffmpeg's drawtext ran a caption
// off both edges of a 1024 px GIF at the default 8 %).

import { describe, expect, it } from 'vitest'
import {
  CAPTION_MAX_HEIGHT,
  layoutCaption,
  MIN_CAPTION_PX,
  wrapCaption,
  type Measure
} from '../src/shared/caption-layout'

/** Each character (an emoji counts as one) is 0.5 em wide. */
const measure: Measure = (s, px) => Array.from(new Intl.Segmenter().segment(s)).length * px * 0.5

describe('wrapping', () => {
  it('words stay whole when they fit; lines you typed are kept', () => {
    expect(wrapCaption('He said 100% done', 40, 10, measure)).toEqual(['He said', '100%', 'done'])
    expect(wrapCaption('one\ntwo three', 1000, 10, measure)).toEqual(['one', 'two three'])
  })

  it('a word wider than the frame is broken between characters; an emoji stays whole', () => {
    expect(wrapCaption('abcdefgh', 20, 10, measure)).toEqual(['abcd', 'efgh'])
    expect(wrapCaption('ab🎉🎉cd', 20, 10, measure)).toEqual(['ab🎉🎉', 'cd'])
  })
})

describe('fitting the frame', () => {
  const frame = { frameWidth: 1024, frameHeight: 640, margin: 26 }

  it('a caption wider than the frame wraps inside the margins at the size asked for', () => {
    const text = 'He said "100% done": it\'s fine 🎉'
    // 33 characters at 64 px: 1,056 px on one line, wider than the frame.
    const l = layoutCaption(text, measure, { ...frame, sizePx: 64, box: true })
    expect(l.width).toBeLessThanOrEqual(1024 - 2 * 26)
    expect(l.height).toBeLessThanOrEqual((640 - 2 * 26) * CAPTION_MAX_HEIGHT)
    expect(l.px).toBe(64)
    expect(l.lines.length).toBeGreaterThan(1)
    expect(l.lines.join(' ')).toBe(text)
  })

  it('too much text: smaller until it fits, never below the smallest size', () => {
    const long = 'word '.repeat(40).trim()
    const l = layoutCaption(long, measure, { ...frame, sizePx: 128, box: false })
    expect(l.px).toBeLessThan(128)
    expect(l.height).toBeLessThanOrEqual((640 - 2 * 26) * CAPTION_MAX_HEIGHT)
    expect(l.width).toBeLessThanOrEqual(1024 - 2 * 26)
    const tiny = layoutCaption(long, measure, {
      frameWidth: 40,
      frameHeight: 20,
      margin: 2,
      sizePx: 30,
      box: true
    })
    expect(tiny.px).toBe(MIN_CAPTION_PX)
  })

  it('short text keeps its size; the band’s padding is inside the picture', () => {
    const l = layoutCaption('Hi', measure, { ...frame, sizePx: 40, box: true })
    expect(l).toMatchObject({ lines: ['Hi'], px: 40, pad: 14, lineHeight: 50 })
    expect(l.width).toBe(40 + 2 * 14)
    expect(l.height).toBe(50 + 2 * 14)
  })
})
