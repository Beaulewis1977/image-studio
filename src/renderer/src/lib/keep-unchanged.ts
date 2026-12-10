// Saved settings come back from the main process as new objects, even where
// nothing changed. keepUnchanged keeps the old object wherever the new one is
// the same, so a part of the screen that reads only part of the settings (one
// Settings section, say) sees no change and doesn't render again.
//
// Settings are JSON on disk and arrive as plain data, so "the same" means the
// same JSON: a part is kept only if JSON.stringify gives the same text for the
// old and the new; otherwise the new one is used (a value JSON can't write
// counts as changed). Objects are compared key by key, so their unchanged
// parts keep their objects; arrays and everything else are kept or replaced
// whole.

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** `next`, with every part whose JSON is the same as in `prev` replaced by prev's own. */
export function keepUnchanged<T>(prev: T, next: T): T {
  if (prev === next) return prev
  let before: string | undefined
  let after: string | undefined
  try {
    before = JSON.stringify(prev)
    after = JSON.stringify(next)
  } catch {
    return next // not JSON (a cycle, a BigInt): changed, taken whole
  }
  if (before === after) return prev
  if (!isObject(prev) || !isObject(next)) return next
  const own = (k: string): unknown =>
    Object.prototype.hasOwnProperty.call(prev, k) ? prev[k] : undefined
  return Object.fromEntries(Object.keys(next).map((k) => [k, keepUnchanged(own(k), next[k])])) as T
}
