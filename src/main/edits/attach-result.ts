// What an attach gives the window (Phase 3; Phase 11 files; 1.11.0 the Files
// page): the app's copy, its findings, and a copy without location when the
// image has one and "Remove location before sending" is on. One place for
// Attach images / Attach a file, paste and drop, and the Files page, so a
// file attached from an approved folder goes through exactly the same checks.

import { basename } from 'node:path'
import type { AttachResult } from '@shared/api'
import type { Asset } from '@shared/entities'
import { log } from '../core/logger'
import { UploadError, type Attached, type AttachedDoc, type UploadStore } from './uploads'

export async function attachResult(
  uploads: UploadStore,
  removeLocation: boolean,
  name: string,
  get: () => Promise<Attached | AttachedDoc>
): Promise<AttachResult> {
  try {
    const r = await get()
    // A text file or PDF to discuss (Phase 11).
    if ('doc' in r) return { ok: true, asset: r.asset, doc: r.doc }
    const { asset, facts } = r
    let noLocation: Asset | undefined
    if (facts.location && removeLocation)
      noLocation = (await uploads.withoutLocation(asset.id))?.asset
    return { ok: true, asset, facts, ...(noLocation ? { noLocation } : {}) }
  } catch (err) {
    const message = err instanceof UploadError ? err.message : 'The image couldn’t be attached.'
    if (!(err instanceof UploadError)) log.warn(`Attach failed: ${(err as Error)?.message}`)
    return { ok: false, name: basename(name), error: message }
  }
}
