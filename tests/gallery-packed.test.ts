// The gallery's answer crosses IPC packed into columns (Phase 8, the 20k
// "All" query): unpacked, it's exactly what the index returned.

import { describe, expect, it } from 'vitest'
import {
  packGalleryResult,
  unpackGalleryResult,
  type GalleryCard,
  type GalleryResult
} from '../src/shared/gallery'

const full: GalleryCard = {
  id: 'a-1',
  name: 'Fox',
  width: 1024,
  height: 1536,
  format: 'gif',
  media: 'image',
  durationMs: 1800,
  animated: true,
  favorite: true,
  rating: 4,
  createdAt: 1_763_000_000_000,
  costUsd: 0,
  origin: 'generated',
  model: 'gpt-image-2.6-sunburst',
  prompt: 'A fox',
  file: 'missing',
  pending: true,
  version: 'v1'
}
const bare: GalleryCard = {
  id: 'a-2',
  name: '',
  format: 'png',
  media: 'video',
  favorite: false,
  createdAt: 0,
  origin: 'upload',
  file: 'ok',
  version: 'v2'
}

describe('the packed gallery answer', () => {
  const result: GalleryResult = {
    cards: [full, bare, { ...full, id: 'a-3', favorite: false, rating: undefined }],
    total: 3,
    facets: { favorites: 1 } as GalleryResult['facets'],
    labels: { 'project:': 'No project' },
    tookMs: 1.5
  }

  it('unpacks to the same cards (optional fields left out, falsy values kept)', () => {
    const back = unpackGalleryResult(packGalleryResult(result))
    expect(back.cards[0]).toEqual(full)
    expect(back.cards[1]).toStrictEqual(bare)
    // A field set to undefined comes back left out.
    expect(back.cards[2]).not.toHaveProperty('rating')
    expect(back.cards[2]).toMatchObject({ id: 'a-3', favorite: false, animated: true })
    expect(back.cards[0].costUsd).toBe(0)
    expect(back).toMatchObject({ total: 3, labels: result.labels, tookMs: 1.5 })
  })

  it('survives JSON (the phone) and structured clone (IPC)', () => {
    const p = packGalleryResult(result)
    expect(unpackGalleryResult(JSON.parse(JSON.stringify(p)))).toStrictEqual(unpackGalleryResult(p))
    expect(unpackGalleryResult(structuredClone(p)).cards).toHaveLength(3)
  })

  it('an empty answer stays empty', () => {
    const p = packGalleryResult({ ...result, cards: [] })
    expect(p.count).toBe(0)
    expect(unpackGalleryResult(p).cards).toEqual([])
  })
})
