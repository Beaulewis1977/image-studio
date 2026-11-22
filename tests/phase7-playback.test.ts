// Phase 7: the gallery's Animated filter (animated images and videos), and
// the phone's byte ranges for videos (phone browsers need them to play).

import { describe, expect, it } from 'vitest'
import type { Asset } from '../src/shared/entities'
import { runQuery } from '../src/main/gallery/query'
import { byteRange } from '../src/main/phone/server'
import { videoSpan } from '../src/main/core/byte-range'

const T = Date.UTC(2026, 10, 21)
const img = (id: string, over: Partial<Asset> = {}): Asset => ({
  id,
  path: `C:\\lib\\${id}.png`,
  name: id,
  format: 'png',
  sessionId: null,
  createdAt: T,
  ...over
})

const q = (assets: Asset[], animated?: boolean) =>
  runQuery(
    {
      assets,
      sessions: new Map(),
      projects: new Map(),
      collections: [],
      fileState: () => 'ok'
    },
    { filters: animated ? { animated: true } : {} }
  )

describe('the Animated filter', () => {
  const list = [
    img('still'),
    img('gif', { format: 'gif', animated: true, frames: 9, durationMs: 1800 }),
    img('webp', { format: 'webp', animated: true }),
    img('mp4', { format: 'mp4', media: 'video', durationMs: 2000 })
  ]

  it('shows animated images and videos only, with its count', () => {
    const all = q(list)
    expect(all.facets.animated).toBe(3)
    expect(all.cards.find((c) => c.id === 'gif')).toMatchObject({ animated: true })
    const r = q(list, true)
    expect(r.cards.map((c) => c.id).sort()).toEqual(['gif', 'mp4', 'webp'])
  })
})

describe('byte ranges for videos', () => {
  it('one range in bytes; none means everything; one that can’t be met is a 416', () => {
    expect(byteRange('', 100)).toBeNull()
    expect(byteRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 })
    expect(byteRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 })
    expect(byteRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 })
    expect(byteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
    expect(byteRange('bytes=100-', 100)).toBe('bad')
    expect(byteRange('bytes=20-10', 100)).toBe('bad')
    expect(byteRange('bytes=-0', 100)).toBe('bad')
    // Several ranges, or another unit: the whole file.
    expect(byteRange('bytes=0-1,5-6', 100)).toBeNull()
    expect(byteRange('items=0-1', 100)).toBeNull()
  })
})

describe('a video’s span (the PC’s studio-asset:// and the phone; review 4)', () => {
  it('from the size only: which bytes to stream, the status and the headers', () => {
    const size = 200 * 1024 * 1024
    expect(videoSpan('bytes=0-1', size)).toEqual({
      status: 206,
      start: 0,
      end: 1,
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Length': '2',
        'Content-Range': `bytes 0-1/${size}`
      }
    })
    expect(videoSpan('', 10)).toEqual({
      status: 200,
      start: 0,
      end: 9,
      headers: { 'Accept-Ranges': 'bytes', 'Content-Length': '10' }
    })
    expect(videoSpan('bytes=10-', 10)).toBe('bad')
    expect(videoSpan('', 0)).toMatchObject({ status: 200, headers: { 'Content-Length': '0' } })
  })
})
