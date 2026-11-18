// The window's view of the models: the common catalog (every provider with a
// key), and what to assume about a model the catalog doesn't have yet.

import {
  findModel,
  type Catalog,
  type ImageCaps,
  type ModelInfo,
  type ModelRef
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
  return findModel(catalog, ref)?.label ?? ref.model
}

export function providerLabel(catalog: Catalog | null, id: string): string {
  return catalog?.providers.find((p) => p.id === id)?.label ?? id
}

export function imageCapsOf(catalog: Catalog | null, ref: ModelRef | null | undefined): ImageCaps {
  return findModel(catalog, ref)?.image ?? FALLBACK_IMAGE_CAPS
}
