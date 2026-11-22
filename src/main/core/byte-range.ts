// HTTP byte ranges for videos (the phone server and the app's studio-asset:// scheme).

/**
 * One `Range: bytes=a-b` (or `a-`, `-n`) within `size`: null when there's
 * none (send it all), 'bad' when it can't be met (416).
 */
export function byteRange(
  header: string,
  size: number
): { start: number; end: number } | null | 'bad' {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (!m[1] && !m[2])) return null
  let start: number
  let end: number
  if (!m[1]) {
    const n = Number(m[2])
    if (n === 0) return 'bad'
    start = Math.max(0, size - n)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  }
  if (!Number.isSafeInteger(start) || start >= size || end < start) return 'bad'
  return { start, end }
}
