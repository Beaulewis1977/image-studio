// What you can do to a chat or a project, wherever it's shown (the sidebar's
// ⋯ and right-click menus, the chat header's ⋯ menu, the Archived screen).
// Rename is inline where the name is: the caller says how to start it.

import { toast } from 'sonner'
import { Archive, ArchiveRestore, Copy, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import type { Project, Session } from '@shared/entities'
import type { MenuAction } from '@/components/ActionMenu'
import { api, errorMessage } from './api'
import { openSession, reloadLists, useApp } from './store'

const run = (p: Promise<unknown>, done?: string, description?: string): void => {
  p.then(
    () => {
      if (done) toast.success(done, description ? { description } : undefined)
      void reloadLists()
    },
    (e: unknown) => toast.error('Didn’t work', { description: errorMessage(e) })
  )
}

/** Rename a chat (a blank or unchanged name changes nothing). */
export function renameSession(id: string, from: string, to: string): void {
  const t = to.trim()
  if (t && t !== from) run(api.renameSession(id, t))
}

/** Rename a project (a blank or unchanged name changes nothing). */
export function renameProject(id: string, from: string, to: string): void {
  const t = to.trim()
  if (t && t !== from) run(api.renameProject(id, t))
}

/** `f2`: F2 renames it where the menu is (the sidebar). */
export function sessionActions(s: Session, rename: () => void, f2 = true): MenuAction[] {
  return [
    {
      key: 'rename',
      label: 'Rename',
      icon: <Pencil />,
      onSelect: rename,
      shortcut: f2 ? 'F2' : undefined,
      keepFocus: true
    },
    {
      key: 'pin',
      label: s.pinned ? 'Unpin' : 'Pin',
      icon: s.pinned ? <PinOff /> : <Pin />,
      onSelect: () => run(api.pinSession(s.id, !s.pinned))
    },
    {
      key: 'archive',
      label: s.archived ? 'Unarchive' : 'Archive',
      icon: s.archived ? <ArchiveRestore /> : <Archive />,
      onSelect: () =>
        run(
          api.archiveSession(s.id, !s.archived),
          s.archived ? 'Back in the sidebar' : 'Archived',
          s.archived ? undefined : 'Find it under Archived, at the bottom of the sidebar.'
        )
    },
    {
      key: 'duplicate',
      label: 'Duplicate',
      icon: <Copy />,
      onSelect: () =>
        api.branchSession(s.id, null).then(
          (copy) => {
            void reloadLists()
            openSession(copy.id)
          },
          (e: unknown) => toast.error('Couldn’t duplicate', { description: errorMessage(e) })
        )
    },
    {
      key: 'trash',
      label: 'Move to Trash',
      icon: <Trash2 />,
      separator: true,
      onSelect: () =>
        api.trashSession(s.id).then(
          () => {
            toast.success('Moved to the Trash', {
              description: 'You can restore it from the Trash.'
            })
            void reloadLists()
            const app = useApp.getState()
            if (app.view === 'session' && app.sessionId === s.id)
              app.set({ view: 'home', sessionId: null })
          },
          (e: unknown) => toast.error('Couldn’t move it', { description: errorMessage(e) })
        )
    }
  ]
}

/** A project's actions so far (instructions, defaults, the Trash… arrive in Phase 5). */
export function projectActions(p: Project, rename: () => void): MenuAction[] {
  return [
    {
      key: 'rename',
      label: 'Rename',
      icon: <Pencil />,
      onSelect: rename,
      shortcut: 'F2',
      keepFocus: true
    },
    {
      key: 'pin',
      label: p.pinned ? 'Unpin' : 'Pin',
      icon: p.pinned ? <PinOff /> : <Pin />,
      onSelect: () => run(api.pinProject(p.id, !p.pinned))
    },
    {
      key: 'archive',
      label: p.archived ? 'Unarchive' : 'Archive',
      icon: p.archived ? <ArchiveRestore /> : <Archive />,
      onSelect: () => archiveProject(p, !p.archived)
    }
  ]
}

/** Archive a project (its chats stay in it), or bring it back to the sidebar. */
export function archiveProject(p: Project, archived: boolean): void {
  run(
    api.archiveProject(p.id, archived),
    archived ? 'Project archived' : 'Back in the sidebar',
    archived ? 'Its chats stay in it. Find it under Archived.' : undefined
  )
}
