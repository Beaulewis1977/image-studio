// The composer's unsent text and images per chat ('' is Home), kept while
// the window is open: switching chats unmounts the composer, and coming back
// brings your draft back. Branching from your own message (Phase 8) starts
// the new chat with that message here, ready to change and send.

import type { MessageFile } from '@shared/documents'
import type { MessageAttachment } from '@shared/edits'
import type { TrayItem } from './attachments'

export const drafts = new Map<string, string>()
export const trays = new Map<string, TrayItem[]>()
/** Files attached to discuss (Phase 11), per chat. */
export const fileTrays = new Map<string, MessageFile[]>()

/** A new chat's composer starts with this text and these images. */
export function startDraft(
  sessionId: string,
  text: string,
  attachments: readonly MessageAttachment[] = []
): void {
  if (text) drafts.set(sessionId, text)
  if (attachments.length)
    trays.set(
      sessionId,
      attachments.map((a) => ({
        ...a,
        name: a.role === 'edit' ? 'Image to edit' : 'Reference image'
      }))
    )
}
