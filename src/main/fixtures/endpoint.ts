// Fixtures mode's custom endpoint (Phase 10a): the fake OpenAI-compatible
// server on this PC (no key needed), with a chat model that can call the
// app's tools and an image model, priced so every screen shows real numbers.

import { DEFAULT_MAX_OUTPUT, type Endpoint } from '@shared/endpoints'

export const FIXTURE_ENDPOINT_ID = 'custom-fixture'

export function fixtureEndpoint(base: string): Omit<Endpoint, 'createdAt' | 'removed' | 'pricesSaved'> {
  return {
    id: FIXTURE_ENDPOINT_ID,
    name: 'Local test server',
    base,
    streamUsage: true,
    maxTokensField: 'max_tokens',
    termsUrl: null,
    models: [
      {
        id: 'fake-chat-mini',
        label: 'Fake Chat Mini',
        kind: 'chat',
        tools: true,
        vision: true,
        maxOutput: DEFAULT_MAX_OUTPUT,
        inputUsd: 0.1,
        outputUsd: 0.4,
        imageUsd: null,
        sizes: []
      },
      {
        id: 'fake-image-1',
        label: 'Fake Image 1',
        kind: 'image',
        tools: false,
        vision: false,
        maxOutput: DEFAULT_MAX_OUTPUT,
        inputUsd: null,
        outputUsd: null,
        imageUsd: 0.002,
        sizes: ['1024x1024', '1536x1024']
      }
    ]
  }
}
