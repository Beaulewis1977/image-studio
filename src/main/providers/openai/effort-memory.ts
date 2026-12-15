// Reasoning efforts OpenAI refused for a model (HTTP 400 on reasoning.effort).
// Some models' pages don't list their efforts (capabilities.ts marks those
// "unconfirmed"), and lists can change. When the API refuses one:
//   - the request isn't sent again by itself (nothing was charged, and you
//     decide): the reply says so;
//   - the app remembers it for that model for a week, so the Chat picker
//     doesn't offer it and uses the nearest allowed value instead;
//   - after a week it's offered again (re-checked at most weekly).
// Settings → Providers & accounts shows what's remembered.

import { familyOf } from '@shared/pricing'
import { JsonStore } from '../../core/json-store'

/** A refusal is remembered for a week, then checked again. */
export const RECHECK_MS = 7 * 86_400_000

interface EffortFile {
  version: 1
  /** Model family → effort → when it was refused. */
  models: Record<string, Record<string, number>>
}

export interface EffortNote {
  model: string
  effort: string
  refusedAt: number
  nextCheck: number
}

export class EffortMemory {
  private readonly store: JsonStore<EffortFile>
  private readonly listeners = new Set<() => void>()

  constructor(
    path: string,
    roots: readonly string[],
    private readonly now: () => number = Date.now
  ) {
    this.store = new JsonStore<EffortFile>(path, roots, () => ({ version: 1, models: {} }))
  }

  async load(): Promise<void> {
    await this.store.load()
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** The efforts refused for this model in the last week, with when they're offered again. */
  refused(model: string): { value: string; until: number }[] {
    const rec = this.store.value.models[familyOf(model)] ?? {}
    return Object.entries(rec)
      .filter(([, at]) => this.now() - at < RECHECK_MS)
      .map(([value, at]) => ({ value, until: at + RECHECK_MS }))
  }

  record(model: string, effort: string): void {
    const f = familyOf(model)
    this.store.update((d) => {
      d.models[f] = { ...(d.models[f] ?? {}), [effort]: this.now() }
    })
    for (const l of this.listeners) l()
  }

  /** It worked (after its week was up): forgotten. */
  accepted(model: string, effort: string): void {
    const f = familyOf(model)
    if (this.store.value.models[f]?.[effort] === undefined) return
    this.store.update((d) => {
      const rest = { ...(d.models[f] ?? {}) }
      delete rest[effort]
      if (Object.keys(rest).length) d.models[f] = rest
      else delete d.models[f]
    })
    for (const l of this.listeners) l()
  }

  /** What's remembered, for Settings. */
  status(): EffortNote[] {
    return Object.entries(this.store.value.models).flatMap(([model, rec]) =>
      Object.entries(rec).map(([effort, at]) => ({
        model,
        effort,
        refusedAt: at,
        nextCheck: at + RECHECK_MS
      }))
    )
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}

/** The same memory, for image options a model refused (openai-options.json). */
export { EffortMemory as RefusalMemory }

/** The app's image options by the API field they're sent as. */
const OPTION_FIELDS: Record<string, string> = {
  complexity: 'complexity',
  moderation: 'moderation',
  output_compression: 'compression',
  input_fidelity: 'inputFidelity',
  'svg.model': 'svgModel',
  svg: 'svgModel'
}

/**
 * Which of the options sent the API refused (HTTP 400 naming the field, as
 * `param` or in the message: "Complexity 'high' is not supported for this
 * image model."), or null.
 */
export function refusedOption(
  info: { kind: string; status?: number; param?: string; message?: string },
  sent: Record<string, unknown> | undefined
): string | null {
  if (!sent || (info.kind !== 'bad_request' && info.status !== 400)) return null
  const param = (info.param ?? '').replace(/^tools\[\d+\]\./, '')
  const named = OPTION_FIELDS[param]
  // With Default as the SVG author nothing names it (round 1 of the 1.9.2 review).
  if (named && named in sent && !(named === 'svgModel' && sent[named] === 'default')) return named
  const msg = (info.message ?? '').toLowerCase()
  for (const [field, id] of Object.entries(OPTION_FIELDS))
    if (
      id in sent &&
      // The SVG author is sent only when one is picked (1.9.2): with Default,
      // a refusal that says "svg" is about something else.
      !(id === 'svgModel' && sent[id] === 'default') &&
      (msg.includes(field) || msg.includes(field.replace('_', ' ')))
    )
      return id
  return null
}

/** The GIF fields a refusal may name (as `param` or in the message). */
const GIF_FIELDS = ['output_format', 'frame_count', 'frame_duration_ms']

/**
 * A GIF request OpenAI refused (nothing charged), or null: 'pixels' when it
 * says the frames don't fit (fewer frames, a smaller size or fewer images
 * would), 'gif' when it refuses GIF itself, e.g. without the GIF preview
 * (OpenAI doesn't document that error, checked 2026-11-21, so this goes by
 * the fields and words it names: HTTP 400 or 403).
 */
export function gifRefusal(
  info: { kind: string; status?: number; param?: string; message?: string },
  format: string | undefined
): 'gif' | 'pixels' | null {
  if (format !== 'gif') return null
  const refused =
    info.kind === 'bad_request' ||
    info.kind === 'permission' ||
    info.status === 400 ||
    info.status === 403
  if (!refused) return null
  const param = (info.param ?? '').toLowerCase()
  const msg = (info.message ?? '').toLowerCase()
  const names = GIF_FIELDS.includes(param) || /\bgif\b|frame_count|frame_duration/.test(msg)
  if (!names && param !== 'size' && param !== 'n') return null
  if (/pixel|budget|too (large|many|big)|exceed/.test(msg)) return 'pixels'
  return names ? 'gif' : null
}

/** Does this refusal look like "the model doesn't accept that reasoning effort"? */
export function isEffortRefusal(
  info: { kind: string; status?: number; param?: string; message?: string },
  effort: string | undefined
): boolean {
  if (!effort) return false
  if (info.kind !== 'bad_request' && info.status !== 400) return false
  if (info.param === 'reasoning.effort' || info.param === 'reasoning') return true
  return /reasoning[._ ]effort/i.test(info.message ?? '')
}
