// Saved settings come back from the main process as new objects, even where
// nothing changed. keepUnchanged keeps the old object wherever the new one has
// the same contents, so a part of the screen that reads only part of the
// settings (one Settings section, say) sees no change and doesn't render again.

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** `next`, with every part that equals the same part of `prev` replaced by prev's (JSON-like data). */
export function keepUnchanged<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev
  if (Array.isArray(prev) && Array.isArray(next)) {
    const out = next.map((v: unknown, i) => keepUnchanged(prev[i] as unknown, v))
    return out.length === prev.length && out.every((v, i) => v === prev[i]) ? prev : (out as T)
  }
  if (isPlainObject(prev) && isPlainObject(next)) {
    const out: Record<string, unknown> = {}
    let same = Object.keys(prev).length === Object.keys(next).length
    for (const k of Object.keys(next)) {
      out[k] = keepUnchanged(prev[k], next[k])
      if (!(k in prev) || out[k] !== prev[k]) same = false
    }
    return same ? prev : (out as T)
  }
  return next
}
