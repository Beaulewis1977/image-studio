// PR #14 testing: what you pick on Home (before a chat exists) becomes the
// new chat's own choice, so its next messages keep it (GIF stayed for the
// first message only, then went back to the PNG default).

import { describe, expect, it } from 'vitest'
import { optionsPatch, sendOptionsFrom } from '../src/shared/chat'
import { DEFAULT_SETTINGS } from '../src/shared/types'

describe('options picked on Home', () => {
  it('only what differs from the defaults is kept for the new chat', () => {
    const base = sendOptionsFrom(DEFAULT_SETTINGS)
    expect(optionsPatch(base, base)).toEqual({})
    const draft = {
      ...base,
      mode: 'direct' as const,
      image: { ...base.image, format: 'gif', extras: { ...base.image.extras, frameCount: 3 } }
    }
    expect(optionsPatch(base, draft)).toEqual({
      mode: 'direct',
      image: { format: 'gif', extras: { frameCount: 3 } }
    })
  })
})
