// The app's tool schemas in the plain subset of JSON Schema every provider
// without OpenAI's strict mode takes (Gemini, custom endpoints, Claude), and
// the arguments that come back, as strict mode would send them. Pure moves
// from gemini/interactions.ts (1.13.0).

type Json = Record<string, unknown>

/**
 * The app's tool schemas are written for strict mode (every field required,
 * optional ones nullable through `type: [T, "null"]`). Gemini takes "a subset
 * of JSON Schema", so a nullable field becomes an optional one of its type
 * (and `null` leaves its enum), and `additionalProperties` is left out. What
 * the model leaves out comes back as null (fillNulls), as strict mode would.
 */
export function plainSchema(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(plainSchema)
  if (!s || typeof s !== 'object') return s
  const o = s as Json
  const out: Json = {}
  const nullable = new Set<string>()
  for (const [k, v] of Object.entries(o)) {
    if (k === 'additionalProperties' || k === 'strict' || k === '$schema') continue
    if (k === 'type' && Array.isArray(v)) {
      const t = v.filter((x) => x !== 'null')
      out.type = t.length === 1 ? t[0] : t
      continue
    }
    if (k === 'enum' && Array.isArray(v)) {
      out.enum = v.filter((x) => x !== null)
      continue
    }
    if (k === 'properties' && v && typeof v === 'object') {
      const props: Json = {}
      for (const [pk, pv] of Object.entries(v as Json)) {
        props[pk] = plainSchema(pv)
        const t = (pv as Json | null)?.type
        if (Array.isArray(t) && t.includes('null')) nullable.add(pk)
      }
      out.properties = props
      continue
    }
    out[k] = plainSchema(v)
  }
  if (Array.isArray(o.required)) out.required = o.required.filter((r) => !nullable.has(String(r)))
  return out
}

/** Arguments with every nullable field the model left out filled in as null (as strict mode sends them). */
export function fillNulls(args: unknown, schema: unknown): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  const s = schema as Json | null
  const props = s?.properties as Record<string, Json> | undefined
  if (!props) return args
  const out: Json = { ...(args as Json) }
  for (const [k, p] of Object.entries(props)) {
    const t = p?.type
    if (!(k in out) && Array.isArray(t) && t.includes('null')) out[k] = null
    else if (k in out && p && typeof p === 'object') out[k] = fillNulls(out[k], p)
  }
  return out
}
