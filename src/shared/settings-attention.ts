// The amber dots in the Settings menu: what needs attention in each section,
// and where a click takes you. Pure rules over what the renderer knows.

import type { SectionId } from './settings-registry'
import type { ModelCatalog } from './openai/models'
import { daysUntil } from './openai/models'
import { pickerOptions } from './openai/picker'
import type { AppSettings, ConnectionResult, KeyStatus } from './types'

export interface Attention {
  message: string
  /** A settings target (section, sub-heading or setting id). */
  target: string
}

export interface AttentionInput {
  settings: AppSettings
  keys: KeyStatus | null
  connection: ConnectionResult | null
  catalog: ModelCatalog | null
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

  if (catalog) {
    const img = catalog.image.find((m) => m.id === settings.generation.imageModel)
    if (!img)
      add('generation', {
        message: `${settings.generation.imageModel} isn’t available for your key.`,
        target: 'generation.image-model'
      })
    else if (img.shutdownDate && daysUntil(img.shutdownDate, now) <= RETIRING_DAYS)
      add('generation', {
        message: `${img.label} retires in ${daysUntil(img.shutdownDate, now)} days.`,
        target: 'generation.image-model'
      })
    const chat = catalog.chat.find((m) => m.id === settings.chat.model)
    if (!chat)
      add('chat', {
        message: `${settings.chat.model} isn’t available for your key.`,
        target: 'chat.model'
      })
    else if (chat.shutdownDate && daysUntil(chat.shutdownDate, now) <= RETIRING_DAYS)
      add('chat', {
        message: `${chat.label} retires in ${daysUntil(chat.shutdownDate, now)} days.`,
        target: 'chat.model'
      })
  } else {
    // No models list yet (no key, or offline): still flag a model that has shut down.
    for (const [section, kind, id, target] of [
      ['generation', 'image', settings.generation.imageModel, 'generation.image-model'],
      ['chat', 'chat', settings.chat.model, 'chat.model']
    ] as const) {
      const option = pickerOptions(kind, null, id, now).find((o) => o.id === id)
      if (option?.group === 'missing')
        add(section, { message: `${option.label}: ${option.hint}.`, target })
    }
  }

  if (input.libraryOk === false)
    add('library', {
      message: 'The library folder can’t be found or written.',
      target: 'library.folder'
    })
  return out
}
