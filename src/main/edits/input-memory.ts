// What your own edits actually used for their input images, per model
// (input-tokens.json in the app's data folder): image input tokens per
// pixel sent, from each completed edit's reported usage. The next estimate
// uses it instead of the rough rule (still labelled "estimate"). Only
// estimates use it: the daily cap's hard stop keeps its documented bound.

import { refKey, type ModelRef, type UsageLine } from '@shared/providers/types'
import { JsonStore } from '../core/json-store'
import type { ImageDims } from '../providers/types'

interface Seen {
  tokens: number
  pixels: number
  n: number
}

type MemoryFile = { version: 1; models: Record<string, Seen> }

/** Pixels of images whose size is known (null if any isn't). */
export function pixelsOf(dims: ImageDims[]): number | null {
  let px = 0
  for (const d of dims) {
    if (!d.width || !d.height) return null
    px += d.width * d.height
  }
  return px
}

export class InputTokenMemory {
  private readonly store: JsonStore<MemoryFile>

  constructor(path: string, roots: readonly string[]) {
    this.store = new JsonStore<MemoryFile>(path, roots, () => ({ version: 1, models: {} }), {
      parse: (raw) => {
        const r = raw as Partial<MemoryFile> | null
        const models: Record<string, Seen> = {}
        for (const [k, v] of Object.entries(r?.models ?? {}))
          if (
            v &&
            Number.isFinite(v.tokens) &&
            Number.isFinite(v.pixels) &&
            v.pixels > 0 &&
            v.tokens >= 0
          )
            models[k] = { tokens: v.tokens, pixels: v.pixels, n: Math.max(1, Number(v.n) || 1) }
        return { version: 1, models }
      }
    })
  }

  async load(): Promise<void> {
    await this.store.load().catch(() => undefined)
  }

  /** An edit completed: its reported image input tokens for the pixels it sent. */
  record(ref: ModelRef, usage: UsageLine[], dims: ImageDims[]): void {
    const px = pixelsOf(dims)
    const tokens = usage
      .filter((l) => l.unit === 'image_input_token' && !l.estimated)
      .reduce((s, l) => s + l.quantity, 0)
    if (!px || !tokens) return
    this.store.update((f) => {
      const k = refKey(ref)
      const cur = f.models[k] ?? { tokens: 0, pixels: 0, n: 0 }
      f.models[k] = { tokens: cur.tokens + tokens, pixels: cur.pixels + px, n: cur.n + 1 }
    })
  }

  /** Tokens per pixel from your edits with this model (null: none yet). */
  rate(ref: ModelRef): number | null {
    const s = this.store.value.models[refKey(ref)]
    return s && s.pixels > 0 ? s.tokens / s.pixels : null
  }

  /** An estimate's image input line from your own edits, when there are some. */
  adjust(ref: ModelRef, lines: UsageLine[], dims: ImageDims[]): UsageLine[] {
    const rate = this.rate(ref)
    const px = pixelsOf(dims)
    if (rate === null || !px) return lines
    return lines.map((l) =>
      l.unit === 'image_input_token' ? { ...l, quantity: Math.ceil(rate * px), estimated: true } : l
    )
  }

  flush(): Promise<void> {
    return this.store.flush()
  }
}
