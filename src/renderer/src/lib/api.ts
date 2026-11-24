// window.studio, the preload bridge (src/shared/api.ts). Looked up on each
// use, so tests can put a stand-in on window before the app renders.

import type { StudioApi } from '@shared/api'
import { unpackGalleryResult, type GalleryQuery } from '@shared/gallery'

declare global {
  interface Window {
    studio: StudioApi
  }
}

export const api: StudioApi = new Proxy({} as StudioApi, {
  get: (_t, prop: string) => {
    const real = window.studio as unknown as Record<string, unknown>
    // The gallery's answer is unpacked here, on the page's side: 20,000 cards
    // crossing the preload's bridge as objects cost more than the query.
    if (prop === 'queryGallery' && window.studio?.queryGalleryPacked) {
      const packed = window.studio.queryGalleryPacked.bind(window.studio)
      return (q: GalleryQuery) => packed(q).then(unpackGalleryResult)
    }
    const v = real?.[prop]
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(real) : v
  }
})

/** The message of a failed IPC call, without Electron's "Error invoking remote method…" prefix. */
export function errorMessage(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err)
  return m.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}
