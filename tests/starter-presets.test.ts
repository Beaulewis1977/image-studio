// Phase 14b: starter presets (Settings → Style presets → Add starter
// presets), with the fake servers only: added only when asked, only under
// names not in use (yours are never changed), fitted to the models you have.

import { afterEach, describe, expect, it } from 'vitest'
import { checkPresetInput } from '../src/main/chat/validate'
import { chatHarness, FAKECO_LITE, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

describe('starter presets', () => {
  it('adds the five once, never over yours, fitted to the models', async () => {
    h = await chatHarness('starter-presets')
    const mine = h.chat.savePreset({
      name: 'draft',
      projectId: null,
      text: 'my own draft words',
      position: 'after'
    })
    const r = h.chat.addStarterPresets()
    expect(r.added).toEqual(['Final', 'Text-heavy', 'Cutout', 'Small edit'])
    expect(r.skipped).toEqual(['Draft'])
    // Yours is unchanged.
    expect(h.db.presets.get(mine.id)).toEqual(mine)
    const byName = (n: string) => h!.db.presets.list().find((p) => p.name === n)!
    expect(byName('Final').options).toEqual({
      imageModel: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
      image: { quality: 'high' }
    })
    expect(byName('Text-heavy').options?.image).toEqual({
      quality: 'high',
      extras: { complexity: 'high' }
    })
    expect(byName('Cutout').options).toEqual({
      image: { background: 'transparent', format: 'png', quality: 'medium' }
    })
    expect(byName('Small edit').options).toEqual({ image: { extras: { complexity: 'low' } } })
    // Pressed again: nothing new.
    expect(h.chat.addStarterPresets()).toEqual({
      added: [],
      skipped: ['Draft', 'Final', 'Text-heavy', 'Cutout', 'Small edit']
    })
    // A starter can be edited and saved again (its image options are only some of them).
    const s = byName('Cutout')
    expect(() =>
      checkPresetInput({
        id: s.id,
        name: s.name,
        projectId: null,
        text: '',
        position: 'after',
        options: s.options
      })
    ).not.toThrow()
  })

  it('a model you can’t use isn’t set; options it can’t take are left out', async () => {
    h = await chatHarness('starter-presets-fitted')
    // No OpenAI key; the default image model is another provider's (no complexity).
    h.registry.get('openai')!.hasKey = () => false
    h.settings.generation.imageModel = FAKECO_LITE
    const r = h.chat.addStarterPresets()
    expect(r.skipped).toContain('Small edit')
    const added = h.db.presets.list().filter((p) => r.added.includes(p.name))
    expect(added.length).toBeGreaterThan(0)
    for (const p of added) {
      expect(p.options?.imageModel).toBeUndefined()
      expect(p.options?.image?.extras).toBeUndefined()
    }
  })
})
