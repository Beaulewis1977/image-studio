// The sidebar's order for a project's chats (Phase 8, A11).

import type { Session } from '@shared/entities'

/** A project's chats as the sidebar lists them: pinned first, then by last activity. */
export function projectChatOrder(a: Session, b: Session): number {
  return Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt
}
