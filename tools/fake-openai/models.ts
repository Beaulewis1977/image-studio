// The model list the fake server returns: the real ids and field shape of
// GET /v1/models as of 2026-11-17 (https://developers.openai.com/api/docs/models/all),
// with a few models a key typically also lists (embeddings, audio), and (1.9.0)
// a chat model the app's map doesn't know (gpt-7-nova, offered as "New") beside
// models that must never be offered as one (a configuration, a retiring model,
// a pro model, an unmapped image model, moderation, a fine-tune).

import type { ApiModel } from '../../src/main/providers/openai/catalog'

const created = (iso: string): number => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 1000)

export const FAKE_MODELS: ApiModel[] = [
  {
    id: 'gpt-image-2.6-sunburst',
    object: 'model',
    created: created('2026-10-28'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-image-2.6-flare',
    object: 'model',
    created: created('2026-10-28'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-image-2.5-sunburst',
    object: 'model',
    created: created('2026-09-08'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-image-2.5-sunburst-2026-09-08',
    object: 'model',
    created: created('2026-09-08'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-image-2.5-flare',
    object: 'model',
    created: created('2026-09-08'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-image-2',
    object: 'model',
    created: created('2026-04-21'),
    owned_by: 'system',
    shutdown_date: '2027-02-10'
  },
  {
    id: 'gpt-image-1.5',
    object: 'model',
    created: created('2025-12-16'),
    owned_by: 'system',
    shutdown_date: '2026-12-01'
  },
  {
    id: 'gpt-image-1-mini',
    object: 'model',
    created: created('2025-10-06'),
    owned_by: 'system',
    shutdown_date: '2026-12-01'
  },
  {
    id: 'gpt-6.2-astra',
    object: 'model',
    created: created('2026-10-14'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-6.2-sol',
    object: 'model',
    created: created('2026-10-14'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-6.1-terra',
    object: 'model',
    created: created('2026-08-19'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-6-luna',
    object: 'model',
    created: created('2026-07-01'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-5.5',
    object: 'model',
    created: created('2026-03-03'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-5.5-pro',
    object: 'model',
    created: created('2026-04-23'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-5.4-pro',
    object: 'model',
    created: created('2026-03-05'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-5',
    object: 'model',
    created: created('2025-08-07'),
    owned_by: 'system',
    shutdown_date: '2026-12-11'
  },
  {
    id: 'text-embedding-3-large',
    object: 'model',
    created: created('2024-01-25'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-realtime-2',
    object: 'model',
    created: created('2026-05-12'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'whisper-1',
    object: 'model',
    created: created('2023-02-27'),
    owned_by: 'openai-internal',
    shutdown_date: null
  },
  {
    id: 'gpt-7-nova',
    object: 'model',
    created: created('2026-12-08'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-7-nova-2026-12-08',
    object: 'model',
    created: created('2026-12-08'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-6.2-sol-healthcare',
    object: 'model',
    created: created('2026-11-02'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-4o',
    object: 'model',
    created: created('2024-05-13'),
    owned_by: 'system',
    shutdown_date: '2027-01-14'
  },
  {
    id: 'gpt-7-pro',
    object: 'model',
    created: created('2026-12-08'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'gpt-image-3-nova',
    object: 'model',
    created: created('2026-12-08'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'omni-moderation-latest',
    object: 'model',
    created: created('2024-09-26'),
    owned_by: 'system',
    shutdown_date: null
  },
  {
    id: 'ft:gpt-6.2-sol:acme::abc123',
    object: 'model',
    created: created('2026-11-20'),
    owned_by: 'org-acme',
    shutdown_date: null
  }
]
