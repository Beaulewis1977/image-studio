// The fake OpenAI server's hold (1.8.2): a `slow` reply waits until the test
// lets it go, however long that takes (no race against a timer).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startFakeOpenAI, type FakeOpenAI } from '../tools/fake-openai/server'

let fake: FakeOpenAI
beforeAll(async () => {
  // The timer is short, so a reply that still waits after it is being held.
  fake = await startFakeOpenAI({ slowMs: 50 })
})
afterAll(async () => {
  fake.releaseSlow()
  await fake.close()
})

const models = (): Promise<Response> =>
  fetch(`${fake.base}/models`, {
    headers: { Authorization: 'Bearer sk-fake-slow-testtesttesttest' }
  })
const settled = (p: Promise<unknown>, ms: number): Promise<boolean> =>
  // eslint-disable-next-line no-restricted-syntax -- the clock is what's tested: a held reply doesn't come by the fake's timer
  Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))])

describe('holdSlow / releaseSlow', () => {
  it('without a hold the slow reply comes after its timer', async () => {
    expect((await models()).status).toBe(200)
  })

  it('held: it waits past the timer, and comes when released (several at once)', async () => {
    fake.holdSlow()
    const a = models()
    const b = models()
    expect(await settled(Promise.all([a, b]), 400)).toBe(false)
    fake.releaseSlow()
    expect((await a).status).toBe(200)
    expect((await b).status).toBe(200)
    // Released: later replies use the timer again.
    expect((await models()).status).toBe(200)
  })
})
