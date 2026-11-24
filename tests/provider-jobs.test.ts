// Long-running provider jobs (Phase 8, A15): a job-style provider reports
// its progress while it's checked, and a job you stop is cancelled at the
// provider (no result, nothing priced). The fake second provider's server
// only: nothing real is called.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  FAKECO_KEY,
  FakecoProvider,
  startFakeco,
  type FakecoServer
} from '../tools/fake-provider-b'
import { ProviderError } from '../src/main/providers/types'

// The key names the fake server's scenario: jobs take several checks.
const SLOW_KEY = FAKECO_KEY.replace('fk-ok-', 'fk-slow-')
let server: FakecoServer
beforeAll(async () => {
  server = await startFakeco({ scenario: 'slow' })
})
afterAll(async () => {
  await server.close()
})

const request = {
  model: 'fakeco-image-pro',
  prompt: 'a red fox',
  options: { count: 1, partialImages: 0, extras: {}, size: undefined },
  inputs: []
}

describe('a job-style provider', () => {
  it('reports its progress as it goes, then the result', async () => {
    const p = new FakecoProvider({ base: server.base, key: SLOW_KEY })
    const progress: (number | null)[] = []
    const jobs: string[] = []
    const out = await p.image.run(request, {
      signal: new AbortController().signal,
      onJob: async (h) => void jobs.push(h.id),
      onProgress: (v: number | null) => void progress.push(v)
    })
    expect(jobs).toHaveLength(1)
    expect(out.results).toHaveLength(1)
    // Three checks before it's ready (the "slow" job): a quarter, a half, three quarters.
    expect(progress).toEqual([0.25, 0.5, 0.75])
    expect(server.jobs.get(jobs[0])?.checks).toBe(4)
  })

  it('a stopped job is cancelled at the provider: no result, and checking it says so', async () => {
    const p = new FakecoProvider({ base: server.base, key: SLOW_KEY })
    let handle: Parameters<typeof p.image.cancel>[0] | undefined
    const running = p.image.run(request, {
      signal: new AbortController().signal,
      onJob: async (h) => {
        handle = h
        // Stopped right after it's submitted (as the app does on Stop).
        await p.image.cancel(h)
      }
    })
    const err = await running.then(
      () => null,
      (e: unknown) => e
    )
    expect(err).toBeInstanceOf(ProviderError)
    expect((err as ProviderError).info.kind).toBe('cancelled')
    expect(server.jobs.get(handle!.id)?.cancelled).toBe(true)
    expect(
      server.calls.filter((c) => c.method === 'DELETE' && c.path === `/v2/jobs/${handle!.id}`)
    ).toHaveLength(1)
    // Picking it up again later (after a restart) gets the same answer, not a new job.
    const before = server.jobs.size
    await expect(
      p.image.resume(handle!, {
        signal: new AbortController().signal,
        onJob: async () => undefined
      })
    ).rejects.toMatchObject({ info: { kind: 'cancelled' } })
    expect(server.jobs.size).toBe(before)
  })
})
