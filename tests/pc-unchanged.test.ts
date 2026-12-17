// Phase 6 changed the money code (the gate learned where a request comes
// from). For the PC nothing may change: this records what the PC sends to the
// fake providers and what the gate decided in a few chats (plain, Direct, over
// the per-request limit, a budget's hard stop, a chat with another provider's
// image model), and compares it with the file recorded on main (df0d128)
// before Phase 6. Ids, times and temp paths are normalized, and so is a
// card's fingerprint (1.10.2: a hash of its request, the prices and the app's
// version). Fake servers only.

import { afterEach, describe, expect, it } from 'vitest'
import type { Estimate } from '../src/shared/chat'
import { DEFAULT_PROVIDER_SPENDING, type AppSettings } from '../src/shared/types'
import { chatHarness, FAKECO_IMAGE, type ChatHarness, type HarnessSettings } from './chat-harness'
import { harnessChanged, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

function normalize(v: unknown, dir: string): unknown {
  const text = JSON.stringify(v)
    .split(JSON.stringify(dir).slice(1, -1))
    .join('<tmp>')
    .replace(UUID, '<uuid>')
    .replace(/"binds":"[0-9a-f]{64}"/g, '"binds":"<binds>"')
    .replace(/\b(resp|msg|call|ig|fc|rs|job|img|fk)_[A-Za-z0-9]+/g, '$1_<id>')
    .replace(/\b1[6-9]\d{11}\b/g, '<time>')
  return JSON.parse(text)
}

interface Record {
  estimate: Estimate['confirm'] | null
  waiting: unknown
  openai: unknown
  fakeco: unknown
}

async function run(name: string, patch: HarnessSettings, text: string, draftPatch = {}) {
  h = await chatHarness(name, patch)
  const s = h.chat.createSession()
  const draft = h.draft(text, draftPatch)
  const est = await h.chat.estimate(s.id, draft)
  await h.chat.send(s.id, draft)
  // Anything that waits for an OK gets the PC's OK (as "Send" / "Send anyway").
  let waiting: unknown = null
  await until(
    'an OK to give, or the reply',
    async () =>
      (await h!.chat.waiting(s.id)).length > 0 ||
      (await h!.messages(s.id)).some((m) => m.role === 'assistant'),
    harnessChanged(h)
  )
  const w = await h.chat.waiting(s.id)
  if (w.length) {
    waiting = w.map((x) => x.confirm)
    await h.ok(s.id, w[0].id)
  }
  await h.idle(s.id)
  const rec: Record = {
    estimate: est.confirm ?? null,
    waiting,
    openai: h.fake.responses.bodies,
    fakeco: h.fakeco.chats
  }
  return normalize(rec, h.dir)
}

describe('what the PC sends, and the gate’s answers, are as on main', () => {
  it('five chats', async () => {
    const out: { [k: string]: unknown } = {}
    out.plain = await run('pcu-plain', {}, 'Draw a red fox')
    out.direct = await run('pcu-direct', {}, 'A lighthouse at dusk', { mode: 'direct' })
    out.overLimit = await run(
      'pcu-limit',
      { spending: { askAboveUsd: 0.0001 } } as Partial<AppSettings>,
      'Draw a red fox'
    )
    out.budget = await run(
      'pcu-budget',
      {
        spending: {
          providers: {
            openai: {
              ...DEFAULT_PROVIDER_SPENDING,
              budget: { enabled: true, usd: 0.0001, hardStop: true }
            }
          }
        }
      },
      'Draw a red fox'
    )
    out.mixed = await run('pcu-mixed', {}, 'Make a picture of a boat', { imageModel: FAKECO_IMAGE })
    await expect(JSON.stringify(out, null, 2) + '\n').toMatchFileSnapshot(
      './golden/pc-requests.json'
    )
  }, 60_000)
})
