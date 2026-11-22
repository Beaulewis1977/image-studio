// Conversions in the chat (PR #14 follow-up): which images show under an
// image (its direct conversions, oldest first), and conversions' names keep
// their tag inside the default 60-character file name.

import { describe, expect, it } from 'vitest'
import { conversionIds, type LineageNode, type LineageTree } from '../src/shared/edits'
import { convertedName } from '../src/main/media/convert'
import { renderPattern } from '../src/shared/naming'

const node = (
  assetId: string,
  createdAt: number,
  kind?: LineageNode['kind'],
  children: LineageNode[] = []
): LineageNode => ({
  assetId,
  name: assetId,
  ...(kind ? { kind } : {}),
  createdAt,
  children
})

describe('conversionIds', () => {
  const tree: LineageTree = {
    root: node('gif', 1, undefined, [
      node('mp4', 5, 'convert', [node('mp4-webm', 9, 'convert')]),
      node('edit', 3, 'edit', [node('edit-gif', 8, 'convert')]),
      node('webp', 4, 'convert')
    ]),
    path: ['gif'],
    count: 6
  }
  it('lists only the image’s own conversions, oldest first', () => {
    expect(conversionIds(tree, 'gif')).toEqual(['webp', 'mp4'])
    expect(conversionIds(tree, 'mp4')).toEqual(['mp4-webm'])
    expect(conversionIds(tree, 'edit')).toEqual(['edit-gif'])
    expect(conversionIds(tree, 'webp')).toEqual([])
    expect(conversionIds(tree, 'not-there')).toEqual([])
    expect(conversionIds(null, 'gif')).toEqual([])
  })
})

describe('convertedName', () => {
  it('a short tag (no brackets inside brackets), the source shortened at a word', () => {
    expect(convertedName('a kite looping', 'mp4')).toBe('a kite looping (MP4)')
    expect(convertedName('a kite looping', 'webm-av1')).toBe('a kite looping (WebM AV1)')
    expect(convertedName('A red paper kite bobbing gently up and', 'mp4')).toBe(
      'A red paper kite bobbing gently (MP4)'
    )
    expect(convertedName('   ', 'gif')).toBe('image (GIF)')
  })
  it('keeps its tag in the default file name pattern', () => {
    const long = 'A red paper kite bobbing gently up and down over a wide green field'
    for (const f of ['gif', 'webp', 'mp4', 'webm-vp9', 'webm-av1'] as const) {
      const name = convertedName(long, f)
      const file = renderPattern('{project}/{date}_{title}_{n}', {
        title: name,
        n: 1,
        date: new Date(2026, 10, 22)
      })
      expect(file.split('/').at(-1)).toBe(`2026-11-22_${name}_1`)
    }
  })
})
