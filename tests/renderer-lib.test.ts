// Small window helpers tested in Node. The api (lib/api.ts) unpacks the gallery's
// answer on the page's side (Phase 8): packed across the preload's bridge.

import { describe, expect, it } from 'vitest'
import { packGalleryResult, type GalleryCard, type GalleryResult } from '../src/shared/gallery'
import type { Catalog } from '../src/shared/providers/types'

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

describe('costs as shown', () => {
  it('a cost under a tenth of a cent shows as "<$0.001", never "$0.000"', async () => {
    const { usd } = await import('../src/renderer/src/lib/cost')
    expect(usd(0)).toBe('$0.00')
    expect(usd(0.0004869)).toBe('<$0.001')
    expect(usd(0.0009999)).toBe('<$0.001')
    expect(usd(0.001)).toBe('$0.001')
    expect(usd(0.0341)).toBe('$0.03')
  })
})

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

describe('a project’s chats in the sidebar (Phase 8, A11)', () => {
  it('pinned first, then by last activity', async () => {
    const { projectChatOrder } = await import('../src/renderer/src/lib/sidebar-order')
    const chat = (id: string, updatedAt: number, pinned?: boolean) =>
      ({ id, updatedAt, pinned, title: id, projectId: 'p', createdAt: 0, messageCount: 1 }) as const
    const list = [
      chat('old', 1),
      chat('new', 9),
      chat('pinned-old', 2, true),
      chat('pinned-new', 5, true)
    ]
    expect([...list].sort(projectChatOrder).map((c) => c.id)).toEqual([
      'pinned-new',
      'pinned-old',
      'new',
      'old'
    ])
  })
})

describe('a removed custom endpoint’s old messages (Phase 10a)', () => {
  it('show the model’s saved label and the endpoint’s name, not the raw id', async () => {
    const { modelLabel, sentModelLabel } = await import('../src/renderer/src/lib/models')
    const catalog: Catalog = {
      providers: [
        {
          id: 'custom-a1',
          label: 'Ollama',
          kind: 'custom',
          hasKey: false,
          removed: { labels: { 'gemma3:4b': 'Gemma 3 4B (local)' } }
        },
        { id: 'openai', label: 'OpenAI', kind: 'builtin', hasKey: true }
      ],
      models: []
    }
    const gemma = { provider: 'custom-a1', model: 'gemma3:4b' }
    expect(modelLabel(catalog, gemma)).toBe('Gemma 3 4B (local)')
    expect(sentModelLabel(catalog, gemma)).toBe('Gemma 3 4B (local) on Ollama')
    // A model it has no saved label for: its id, still with the endpoint's name.
    expect(sentModelLabel(catalog, { provider: 'custom-a1', model: 'other' })).toBe(
      'other on Ollama'
    )
    // A model id that names an object property is still just its id.
    expect(modelLabel(catalog, { provider: 'custom-a1', model: 'constructor' })).toBe('constructor')
    // Anything else is unchanged.
    expect(sentModelLabel(catalog, { provider: 'openai', model: 'gpt-x' })).toBe('gpt-x')
  })
})

describe('What was sent (the words)', () => {
  it('shows a clip’s 1080p or 4K with its label (1.10.1)', async () => {
    const { sentSettings } = await import('../src/renderer/src/lib/sent')
    const rows = sentSettings({
      options: { duration: 3, resolution: '1080p', aspectRatio: '16:9' }
    } as unknown as Parameters<typeof sentSettings>[0])
    expect(rows).toContainEqual(['resolution', '1080p (upscaled by Google)'])
    expect(rows).toContainEqual(['duration', '3'])
  })

  it('says the helper wrote a Direct prompt, and whether you changed it', async () => {
    const { sentPrompt, sentDetails } = await import('../src/renderer/src/lib/sent')
    const a = {
      id: 'x',
      name: 'frog',
      prompt: 'A frog.',
      // Direct: the image to edit, then the reference (in the order they went).
      lineage: { kind: 'edit', parentId: 'e', inputIds: ['e', 'r'] },
      sent: {
        mode: 'direct' as const,
        promptFrom: 'direct' as const,
        helper: {
          messageId: 'm1',
          chatModel: { provider: 'openai', model: 'gpt-6-luna' },
          edited: true
        },
        refs: [{ assetId: 'r', n: 2, purpose: 'style' as const, note: 'soft light' }]
      }
    } as unknown as Parameters<typeof sentPrompt>[0]
    expect(sentPrompt(a).from).toBe(
      'Your exact words (Direct): prompt written by gpt-6-luna (the prompt helper), changed by you'
    )
    expect(sentDetails(a)).toContain('Image uses and notes: Image 2 (Style): soft light')
  })
})

describe('What was sent: image uses and notes (PR #34 review)', () => {
  it('are numbered as the images went, and only for images the request sent', async () => {
    const { sentDetails, sentUses } = await import('../src/renderer/src/lib/sent')
    // Chat mode: two references on the message; the image tool sent only the second.
    const a = {
      id: 'x',
      name: 'x',
      prompt: 'p',
      lineage: { kind: 'edit', parentId: 'b', inputIds: ['b'] },
      sent: {
        mode: 'chat',
        promptFrom: 'tool',
        refs: [
          { assetId: 'a', n: 1, purpose: 'style', note: 'the palette' },
          { assetId: 'b', n: 2, purpose: 'subject', note: 'the dog' }
        ]
      }
    } as unknown as Parameters<typeof sentUses>[0]
    expect(sentUses(a)).toEqual([{ assetId: 'b', n: 1, purpose: 'subject', note: 'the dog' }])
    const details = sentDetails(a)
    expect(details).toContain('Image uses and notes: Image 1 (Subject or character): the dog')
    expect(details).not.toContain('the palette')
  })
})

describe('a template preset in the tray (Phase 14c)', () => {
  const mine = [
    { assetId: 'mine', role: 'edit' as const, name: 'mine', maskId: 'my-mask', note: 'keep' },
    { assetId: 'other', role: 'reference' as const, name: 'other' }
  ]
  const template = {
    assetId: 'frame',
    role: 'edit' as const,
    name: 'frame',
    maskId: 'frame-mask',
    fromPreset: 'p1'
  }

  it('after Replace: the template is the one image to edit; yours is a reference without its mask', async () => {
    const { withTemplate } = await import('../src/renderer/src/lib/attachments')
    const applied = withTemplate(mine, template)
    expect(applied.filter((x) => x.role === 'edit').map((x) => x.assetId)).toEqual(['frame'])
    expect(applied.find((x) => x.assetId === 'mine')).toMatchObject({
      role: 'reference',
      maskId: undefined,
      note: 'keep'
    })
    // Removing the preset removes only the template: yours stays a reference (never two to edit).
    const removed = applied.filter((x) => !x.fromPreset)
    expect(removed.map((x) => [x.assetId, x.role])).toEqual([
      ['mine', 'reference'],
      ['other', 'reference']
    ])
  })

  it('your own item for the template’s image becomes the image to edit and stays yours', async () => {
    const { withTemplate } = await import('../src/renderer/src/lib/attachments')
    const tray = [
      {
        assetId: 'frame',
        role: 'reference' as const,
        name: 'my frame',
        purpose: 'style' as const,
        markupId: 'old-markup',
        sendAssetId: 'old-copy',
        changes: ['smaller' as const]
      },
      ...mine
    ]
    const applied = withTemplate(tray, template)
    expect(applied).toHaveLength(3)
    // A fresh item from the template: none of the old item's markup or copy.
    expect(applied[0]).toEqual({ ...template, fromPreset: undefined })
    expect(applied[0].fromPreset).toBeUndefined()
    // Removing the preset never loses it.
    expect(applied.filter((x) => !x.fromPreset).map((x) => x.assetId)).toEqual([
      'frame',
      'mine',
      'other'
    ])
    expect(applied.filter((x) => x.role === 'edit')).toHaveLength(1)
  })
})

describe('What was sent: what the AI read from your folders (Phase 12b)', () => {
  it('says where, what and its SHA-256, never the content', async () => {
    const { sentDetails, readWords } = await import('../src/renderer/src/lib/sent')
    const read = {
      tool: 'read' as const,
      folder: 'Art',
      names: ['Notes', 'brief.md'],
      what: 'text' as const,
      chars: 12_345,
      sha256: 'ab'.repeat(32),
      step: 0
    }
    expect(readWords(read)).toBe(
      'Art › Notes › brief.md · text, 12,345 characters · read in step 1 · SHA-256 abababababab…'
    )
    expect(
      readWords({ ...read, tool: 'search', names: [], query: 'fox', what: 'names', chars: 80 })
    ).toBe('Art · a search for “fox”, 80 characters · read in step 1 · SHA-256 abababababab…')
    expect(readWords({ ...read, what: 'image', chars: 90, bytes: 2048 })).toMatch(
      /brief\.md · an image, 2\.0 KB · read in step 1/
    )
    const a = {
      id: 'x',
      name: 'fox card',
      prompt: 'A fox at dawn',
      sent: {
        mode: 'chat',
        promptFrom: 'tool',
        step: 1,
        reply: { instructions: 'c'.repeat(64), skills: [], reads: [read] }
      }
    } as unknown as Parameters<typeof sentDetails>[0]
    expect(sentDetails(a)).toContain(
      'Read from your folders: Art › Notes › brief.md · text, 12,345 characters · read in step 1'
    )
  })
})
