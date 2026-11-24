// Emptying the Trash automatically (Phase 8, A12): at start and while the app
// stays open, only when it's turned on, never two at once.

import { describe, expect, it, vi } from 'vitest'
import { startTrashRetention } from '../src/main/services/trash-retention'

describe('the Trash empties itself only when you turned it on', () => {
  it('checks at start and then on a timer, reading the setting each time', async () => {
    vi.useFakeTimers()
    try {
      let days = 0
      const purge = vi.fn(async () => undefined)
      const stop = await startTrashRetention({
        days: () => days,
        purge,
        warn: () => {},
        every: 1000
      })
      expect(purge).not.toHaveBeenCalled() // off
      await vi.advanceTimersByTimeAsync(1000)
      expect(purge).not.toHaveBeenCalled()
      days = 30 // turned on while the app is open
      await vi.advanceTimersByTimeAsync(1000)
      expect(purge).toHaveBeenCalledWith(30)
      days = 0 // and off again
      await vi.advanceTimersByTimeAsync(3000)
      expect(purge).toHaveBeenCalledOnce()
      days = 7
      stop()
      await vi.advanceTimersByTimeAsync(5000)
      expect(purge).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs at start when on, never two at once, and a failure only warns', async () => {
    vi.useFakeTimers()
    try {
      let release: () => void = () => {}
      const purge = vi
        .fn<(d: number) => Promise<unknown>>()
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
        .mockRejectedValueOnce(new Error('disk gone'))
      const warn = vi.fn()
      const stop = await startTrashRetention({ days: () => 14, purge, warn, every: 1000 })
      expect(purge).toHaveBeenCalledTimes(1) // at start
      await vi.advanceTimersByTimeAsync(1000) // the second one starts and hangs
      await vi.advanceTimersByTimeAsync(3000) // no others while it runs
      expect(purge).toHaveBeenCalledTimes(2)
      release()
      await vi.advanceTimersByTimeAsync(1000)
      expect(purge).toHaveBeenCalledTimes(3)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk gone'))
      stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
