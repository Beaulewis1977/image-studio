// The amber dots in the Settings menu: what needs attention in each section,
// and where a click takes you. Pure rules over what the renderer knows.

import type { SectionId } from './settings-registry'
import { daysUntil, isShutDown, retirementNote } from './dates'
import { findModel, type Catalog, type ModelRef } from './providers/types'
import {
  DEFAULT_CHAT_MODEL,
  DEFAULT_IMAGE_MODEL,
  type AppSettings,
  type ConnectionResult,
  type KeyStatus
} from './types'
import { fallbackModel } from './model-choice'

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

  for (const [section, ref, target, kind, appDefault] of [
    [
      'generation',
      settings.generation.imageModel,
      'generation.image-model',
      'image',
      DEFAULT_IMAGE_MODEL
    ],
    ['chat', settings.chat.model, 'chat.model', 'chat', DEFAULT_CHAT_MODEL]
  ] as [SectionId, ModelRef, string, 'chat' | 'image', ModelRef][]) {
    const provider = catalog?.providers.find((p) => p.id === ref.provider)
    const m = findModel(catalog, ref)
    // What new chats use instead (1.9.0).
    const instead = (): string => {
      const to = fallbackModel(catalog, kind, [appDefault], now)
      return to ? `: new chats use ${to.label}` : ''
    }
    if (m?.hidden) {
      add(section, { message: `${m.label} is hidden in Settings${instead()}.`, target })
      continue
    }
    // The models list hasn't been fetched yet (no key, or offline): only a shutdown is flagged.
    const listed = !!provider?.hasKey && !!provider.fetchedAt
    if (!m) {
      if (listed)
        add(section, { message: `${ref.model} isn’t available for your key${instead()}.`, target })
      continue
    }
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
  return out
}
