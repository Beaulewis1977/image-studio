// The window's api (src/renderer/src/lib/api.ts) unpacks the gallery's
// answer on the page's side (Phase 8): packed across the preload's bridge.

import { describe, expect, it } from 'vitest'
import { packGalleryResult, type GalleryCard, type GalleryResult } from '../src/shared/gallery'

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

describe('the window unpacks the answer on its own side', () => {
  it('uses the packed call when the preload has it, and the plain one otherwise', async () => {
    const { api } = await import('../src/renderer/src/lib/api')
    const result: GalleryResult = {
      cards: [bare],
      total: 1,
      facets: {} as GalleryResult['facets'],
      labels: {},
      tookMs: 1
    }
    const g = globalThis as unknown as { window?: unknown }
    const before = g.window
    try {
      let packedCalls = 0
      g.window = {
        studio: {
          queryGalleryPacked: async () => {
            packedCalls++
            return packGalleryResult(result)
          },
          queryGallery: async () => {
            throw new Error('the slow path')
          }
        }
      }
      expect((await api.queryGallery({})).cards).toStrictEqual([bare])
      expect(packedCalls).toBe(1)
      // A stand-in without the packed call (tests, the phone) is used as is.
      g.window = { studio: { queryGallery: async () => result } }
      expect(await api.queryGallery({})).toBe(result)
    } finally {
      g.window = before
    }
  })
})
