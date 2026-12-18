// "What was sent" (Phase 14a): for every image, what produced it, recorded
// when it was sent (never rebuilt later). The prompt, revised prompt, models,
// options, cost and lineage (images sent, in order, with the mask or markup
// and the copies that went) are already in the image's record; this adds the
// rest. Texts (the whole instructions, each skill used) are kept once by
// their SHA-256 in the data folder's text store.

import type { Cost, ModelRef } from './providers/types'
import type { GenerationMode } from './types'
import { cleanNote, inputOrder, type RefPurpose } from './edits'

/** A skill a request used. */
export interface SentSkill {
  name: string
  /** SHA-256 of its instructions as they were then (kept in the text store). */
  sha256: string
  /** auto: added by the auto-include table; pinned; listed (name and description only); loaded with load_skill. */
  how: 'auto' | 'pinned' | 'listed' | 'loaded'
  /** auto: the rule that added it. */
  rule?: string
  /** loaded: the reply's step it was read in (0 = the first). */
  step?: number
  builtin?: boolean
  version?: string
}

/** A document file that went with the request (Phase 11). */
export interface SentFile {
  name: string
  kind: 'text' | 'pdf'
  bytes: number
  sha256?: string
}

/**
 * Something the AI read from your folders and you chose to Send (Phase
 * 12b): where it was, what it was and the SHA-256 of exactly what went,
 * never its content.
 */
export interface SentRead {
  tool: 'list' | 'search' | 'read'
  /** The folder's name as the chat model knew it, and the names below it. */
  folder: string
  names: string[]
  query?: string
  what: 'names' | 'text' | 'image' | 'pdf'
  chars?: number
  bytes?: number
  sha256: string
  /** The reply's step whose request asked for it (what it read goes in the next one). */
  step: number
}

/** Where an image's file name came from. */
export type NameFrom = 'box' | 'model' | 'fallback'

/** What a reply (Chat or General mode) sent: written when it's sent. */
export interface ReplySent {
  /** SHA-256 of the whole instructions (system, project, guidance, skills) in the text store. */
  instructions: string
  /** Skills in use and listed. */
  skills: SentSkill[]
  /** Skills read with load_skill, in order. */
  loaded?: SentSkill[]
  files?: SentFile[]
  /** What the AI read from your folders and you sent (Phase 12b), in order. */
  reads?: SentRead[]
}

/** An attached image's use and note as you gave them (Phase 14b). */
export interface SentRef {
  assetId: string
  /** Its number on the message (Image 1, Image 2… in the order sent). */
  n: number
  purpose?: RefPurpose
  note?: string
}

/** The uses and notes on a message's images, numbered as they were sent (only those with one). */
export function sentRefs(
  list:
    | readonly {
        assetId: string
        role: 'edit' | 'reference'
        purpose?: RefPurpose
        note?: string
      }[]
    | undefined
): SentRef[] {
  return inputOrder(list ?? []).flatMap((a, i) => {
    const purpose = a.role === 'reference' ? a.purpose : undefined
    const note = cleanNote(a.note)
    return purpose || note
      ? [
          {
            assetId: a.assetId,
            n: i + 1,
            ...(purpose ? { purpose } : {}),
            ...(note ? { note } : {})
          }
        ]
      : []
  })
}

/** What an image's record adds (images from 1.5.0 on). */
export interface SentRecord {
  mode: GenerationMode
  /** direct: your exact words; tool: the app's image tool's prompt; native: written by the chat model (OpenAI's built-in image tool). */
  promptFrom: 'direct' | 'tool' | 'native'
  /** The reply's step that made the image (0 = the first; Chat mode). */
  step?: number
  /** Chat mode: what the reply sent (skills read after this image's step are left out). */
  reply?: ReplySent
  /** The estimate when it was sent (what was held). */
  estimate?: Cost
  /** The app's notes about your settings for this request (e.g. "Quality: XHigh → High"). */
  notes?: string[]
  /** The file name it was given, and where it came from. */
  name?: { value: string; from: NameFrom }
  /** The uses and notes you gave the message's images (Phase 14b; only those with one). */
  refs?: SentRef[]
  /** The style preset the message was sent with (Phase 14b). */
  preset?: { id: string; name: string }
  /** Direct: the prompt was written by the prompt helper (Phase 14b). */
  helper?: { messageId: string; chatModel: ModelRef; edited: boolean }
}
