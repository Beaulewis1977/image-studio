// GPT-Image 2.6 in the Responses API image tool. The docs disagree
// (2026-11-18): the Responses reference lists 2.6 (and makes it the default),
// the tool guide lists only up to 2.5. So the app tries 2.6; if OpenAI refuses
// it in the tool, the turn uses 2.5 (Sunburst for Sunburst, Flare for Flare)
// and says so, and the app remembers that for a week before trying 2.6 again.
// Settings → Providers & accounts shows what's remembered.

import { familyOf } from '@shared/pricing'
import { JsonStore } from '../../core/json-store'

export const RECHECK_MS = 7 * 86_400_000

export interface ToolModelRecord {
  status: 'rejected' | 'ok'
  checkedAt: number
}

interface ToolFile {
  version: 1
  models: Record<string, ToolModelRecord>
}

/** The 2.5 model to use instead of a 2.6 one. */
export function fallbackFor(model: string): string | null {
  const f = familyOf(model)
  if (f === 'gpt-image-2.6-sunburst') return 'gpt-image-2.5-sunburst'
  if (f === 'gpt-image-2.6-flare') return 'gpt-image-2.5-flare'
  return null
}

export interface ToolChoice {
  /** The image model to put in the tool. */
  use: string
  /** True when this request also checks whether the requested model works in the tool. */
  probing: boolean
  notice?: string
}

export class ToolFallback {
  private readonly store: JsonStore<ToolFile>

  constructor(
    path: string,
    roots: readonly string[],
    private readonly now: () => number = Date.now
  ) {
    this.store = new JsonStore<ToolFile>(path, roots, () => ({ version: 1, models: {} }))
  }

  async load(): Promise<void> {
    await this.store.load()
  }

  choose(model: string): ToolChoice {
    const fb = fallbackFor(model)
    if (!fb) return { use: model, probing: false }
    const rec = this.store.value.models[familyOf(model)]
    if (rec?.status === 'rejected' && this.now() - rec.checkedAt < RECHECK_MS)
      return {
        use: fb,
        probing: false,
        notice: `${model} isn’t available in chat yet, so ${fb} made this image. The app checks again after ${new Date(rec.checkedAt + RECHECK_MS).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.`
      }
    return { use: model, probing: rec?.status !== 'ok' || this.now() - rec.checkedAt >= RECHECK_MS }
  }

  record(model: string, status: ToolModelRecord['status']): void {
    const f = familyOf(model)
    this.store.update((d) => {
      d.models[f] = { status, checkedAt: this.now() }
    })
  }

  /** What's remembered, for Settings. */
  status(): {
    model: string
    status: ToolModelRecord['status']
    checkedAt: number
    nextCheck: number
  }[] {
    return Object.entries(this.store.value.models).map(([model, r]) => ({
      model,
      status: r.status,
      checkedAt: r.checkedAt,
      nextCheck: r.checkedAt + RECHECK_MS
    }))
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}

/** Does this refusal look like "that image model isn't allowed in the tool"? */
export function isToolModelRefusal(info: {
  kind: string
  status?: number
  message?: string
}): boolean {
  if (info.kind !== 'bad_request' && info.status !== 400) return false
  const m = (info.message ?? '').toLowerCase()
  return /image_generation|tools\[|image model|gpt-image-2\.6|model/.test(m)
}
