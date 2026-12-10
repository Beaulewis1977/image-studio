// Saved settings come back from the main process as new objects, even where
// nothing changed. keepUnchanged keeps the old object wherever the new one has
// exactly the same contents, so a part of the screen that reads only part of
// the settings (one Settings section, say) sees no change and doesn't render
// again.
//
// It must never keep an old object when anything differs: every key in both
// directions, arrays by length and every index, undefined vs missing, -0 vs 0,
// nested objects. Anything that isn't plain JSON-like data (a Date, a Map, a
// class instance, a sparse array, symbol keys, a `__proto__` key) counts as
// changed unless it is the very same value.

/** A plain object ({} or Object.create(null)) with string keys only. */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const proto: unknown = Object.getPrototypeOf(v)
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(v).length === 0 &&
    !Object.prototype.hasOwnProperty.call(v, '__proto__')
  )
}

/** An array with a value at every index and nothing else (no holes, no extra keys). */
function isDenseArray(v: unknown): v is unknown[] {
  return (
    Array.isArray(v) &&
    Object.getPrototypeOf(v) === Array.prototype &&
    Object.keys(v).length === v.length &&
    Object.getOwnPropertySymbols(v).length === 0
  )
}

/** `next`, with every part that is exactly the same as in `prev` replaced by prev's own. */
export function keepUnchanged<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev
  if (isDenseArray(prev) && isDenseArray(next)) {
    const out = next.map((v, i) => (i < prev.length ? keepUnchanged(prev[i], v) : v))
    const same = out.length === prev.length && out.every((v, i) => Object.is(v, prev[i]))
    return same ? prev : (out as T)
  }
  if (isPlainObject(prev) && isPlainObject(next)) {
    const keys = Object.keys(next)
    let same = keys.length === Object.keys(prev).length
    const out: Record<string, unknown> = {}
    for (const k of keys) {
      const had = Object.prototype.hasOwnProperty.call(prev, k)
      out[k] = had ? keepUnchanged(prev[k], next[k]) : next[k]
      if (!had || !Object.is(out[k], prev[k])) same = false
    }
    return same ? prev : (out as T)
  }
  return next
}
