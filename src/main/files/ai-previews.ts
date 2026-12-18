// What a file card shows (Phase 12b): exactly what the AI's file tool would
// send, kept here in the main process's memory by the card's id while the
// card waits for you, and dropped as soon as you choose (or the reply ends).
// Never written to the disk (not in the chat's file, the jobs journal, the
// text store or the access log), never sent to the phone: only the PC's
// window reads it, over files:aiPreview (not on the phone's allow-list).

import type { FileCardContent } from '@shared/file-tools'

export class FilePreviews {
  private readonly byCard = new Map<string, FileCardContent>()

  put(card: string, content: FileCardContent): void {
    this.byCard.set(card, content)
  }

  /** The content of the card showing now (null: none, or it was decided). */
  get(card: string): FileCardContent | null {
    return this.byCard.get(card) ?? null
  }

  drop(card: string): void {
    this.byCard.delete(card)
  }

  /** Cards held now (tests). */
  size(): number {
    return this.byCard.size
  }
}
