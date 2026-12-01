// The window's view of the models: the common catalog (every provider with a
// key), and what to assume about a model the catalog doesn't have yet.

import {
  findModel,
  type Catalog,
  type ImageCaps,
  type ModelInfo,
  type ModelRef,
  type ProviderSummary
} from '@shared/providers/types'
import { useApp } from './store'

/** Conservative image options for a model the catalog doesn't know (yet). */
export const FALLBACK_IMAGE_CAPS: ImageCaps = {
  generate: true,
  edit: false,
  mask: false,
  maxInputImages: 0,
  maxPartialImages: 0,
  style: 'sync',
  qualities: ['auto', 'low', 'medium', 'high'],
  sizes: { presets: ['auto', '1024x1024', '1536x1024', '1024x1536'] },
  formats: ['png', 'jpeg', 'webp'],
  backgrounds: ['auto', 'opaque', 'transparent'],
  maxCount: 1,
  extras: []
}

export function useCatalog(): Catalog | null {
  return useApp((s) => s.models.catalog)
}

export function modelInfo(
  catalog: Catalog | null,
  ref: ModelRef | null | undefined
): ModelInfo | undefined {
  return findModel(catalog, ref)
}

export function modelLabel(catalog: Catalog | null, ref: ModelRef | null | undefined): string {
  if (!ref) return 'None'
  const saved = removedOf(catalog, ref)?.removed?.labels
  return (
    findModel(catalog, ref)?.label ??
    (saved && Object.hasOwn(saved, ref.model) ? saved[ref.model] : undefined) ??
    ref.model
  )
}

/** A removed custom endpoint, if this model was one of its. */
function removedOf(catalog: Catalog | null, ref: ModelRef): ProviderSummary | undefined {
  const p = catalog?.providers.find((x) => x.id === ref.provider)
  return p?.removed ? p : undefined
}

/** A message's model: a removed endpoint's also names it ("Gemma 3 4B (local) on Ollama"). */
export function sentModelLabel(catalog: Catalog | null, ref: ModelRef | null | undefined): string {
  const label = modelLabel(catalog, ref)
  const p = ref && removedOf(catalog, ref)
  return p ? `${label} on ${p.label}` : label
}

export function providerLabel(catalog: Catalog | null, id: string): string {
  return catalog?.providers.find((p) => p.id === id)?.label ?? id
}

export function imageCapsOf(catalog: Catalog | null, ref: ModelRef | null | undefined): ImageCaps {
  return findModel(catalog, ref)?.image ?? FALLBACK_IMAGE_CAPS
}
