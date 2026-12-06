// How long the event loop was blocked while something ran: the longest
// stretch between two turns, in the main thread's own CPU time (ms), so other
// test files running at the same time can't make it look longer.

const cpuMs = (): number => {
  const u = process.threadCpuUsage()
  return (u.user + u.system) / 1000
}

export async function longestBlock(run: () => Promise<unknown>): Promise<number> {
  let last = cpuMs()
  let max = 0
  let on = true
  const beat = (): void => {
    const t = cpuMs()
    max = Math.max(max, t - last)
    last = t
    if (on) setImmediate(beat)
  }
  setImmediate(beat)
  try {
    await run()
  } finally {
    on = false
  }
  return max
}
