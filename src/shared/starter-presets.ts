// Starter presets (Phase 14b): Settings → Style presets → "Add starter
// presets" adds these as presets for every chat, only under names you don't
// already use (never changing one of yours), each fitted to the models you
// have now: a model you don't have isn't set, and an option the model can't
// use is left out (a preset with nothing left isn't added). Only when you
// press the button; you can change or remove them like any preset.

import type { ImageOptionValues } from './options'
import type { ModelRef, OptionValue } from './providers/types'

export interface StarterPreset {
  name: string
  imageModel?: ModelRef
  image: Partial<Omit<ImageOptionValues, 'extras'>>
  extras?: Record<string, OptionValue>
}

const FLARE: ModelRef = { provider: 'openai', model: 'gpt-image-2.6-flare' }
const SUNBURST: ModelRef = { provider: 'openai', model: 'gpt-image-2.6-sunburst' }

export const STARTER_PRESETS: readonly StarterPreset[] = [
  { name: 'Draft', imageModel: FLARE, image: { quality: 'low', size: '1024x1024', count: 1 } },
  { name: 'Final', imageModel: SUNBURST, image: { quality: 'high' } },
  {
    name: 'Text-heavy',
    imageModel: SUNBURST,
    image: { quality: 'high' },
    extras: { complexity: 'high' }
  },
  { name: 'Cutout', image: { background: 'transparent', format: 'png', quality: 'medium' } },
  { name: 'Small edit', image: {}, extras: { complexity: 'low' } }
]
