// The amber dots in the Settings menu: what needs attention in each section,
// and where a click takes you. Pure rules over what the renderer knows.

import type { SectionId } from './settings-registry'
import { daysUntil, isShutDown, retirementNote } from './dates'
import { findModel, type Catalog, type ModelRef } from './providers/types'
import type { AppSettings, ConnectionResult, KeyStatus } from './types'
import type { FolderInfo } from './files'
import { unusableNote } from './model-choice'

export interface Attention {
  message: string
  /** A settings target (section, sub-heading or setting id). */
  target: string
}

export interface AttentionInput {
  settings: AppSettings
  keys: KeyStatus | null
  connection: ConnectionResult | null
  catalog: Catalog | null
  /** The library folder exists and can be written. null: not known yet. */
  libraryOk: boolean | null
  /** Approved folders and where each stands (Phase 12a). Missing or null: not known yet. */
  folders?: readonly FolderInfo[] | null
  now: Date
}

/** Warn about a model this many days before it shuts down. */
export const RETIRING_DAYS = 60

export function settingsAttention(input: AttentionInput): Partial<Record<SectionId, Attention[]>> {
  const out: Partial<Record<SectionId, Attention[]>> = {}
  const add = (s: SectionId, a: Attention): void => {
    ;(out[s] ??= []).push(a)
  }
  const { settings, keys, connection, catalog, now } = input

  if (keys) {
    if (!keys.encryptionAvailable)
      add('account', {
        message: 'Windows can’t encrypt keys right now, so no key can be saved.',
        target: 'account.api-key'
      })
    else if (keys.unreadable.includes('api'))
      add('account', {
        message: 'The saved API key can’t be decrypted on this PC. Add it again.',
        target: 'account.api-key'
      })
    else if (!keys.api)
      add('account', { message: 'Add your OpenAI API key to start.', target: 'account.api-key' })
  }
  if (keys?.api && connection && !connection.ok)
    add('account', {
      message: `Connection test failed: ${connection.error?.title ?? 'error'}.`,
      target: 'account.test'
    })

  for (const [section, ref, target, kind] of [
    ['generation', settings.generation.imageModel, 'generation.image-model', 'image'],
    ['chat', settings.chat.model, 'chat.model', 'chat']
  ] as [SectionId, ModelRef, string, 'chat' | 'image'][]) {
    const m = findModel(catalog, ref)
    // Hidden or not available (1.9.0): messages with it won't send.
    const note = unusableNote(catalog, ref, kind, now)
    if (note && (m?.hidden || !m)) {
      add(section, { message: note, target })
      continue
    }
    if (!m) continue
    if (isShutDown(m.shutdownDate, now))
      add(section, {
        message: `${m.label}: ${retirementNote(m.shutdownDate, now)}. Pick another model.`,
        target
      })
    else if (m.shutdownDate && daysUntil(m.shutdownDate, now) <= RETIRING_DAYS)
      add(section, {
        message: `${m.label} retires in ${daysUntil(m.shutdownDate, now)} days.`,
        target
      })
  }

  if (
    settings.spending.dailyCap.enabled &&
    settings.spending.dailyCap.usd < settings.spending.askAboveUsd
  )
    add('billing', {
      message: 'The daily cap is below the per-request limit, so larger requests always stop.',
      target: 'billing.daily-cap'
    })

  if (input.libraryOk === false)
    add('library', {
      message: 'The library folder can’t be found or written.',
      target: 'library.folder'
    })

  // An approved folder that's paused (moved, renamed, now a link). One whose
  // drive isn't connected only waits for it, so it gets no dot.
  for (const f of input.folders ?? [])
    if (f.state === 'paused')
      add('files', {
        message: `${f.name} isn’t where it was when you approved it: remove it and add it again.`,
        target: 'files.folders'
      })
  return out
}
