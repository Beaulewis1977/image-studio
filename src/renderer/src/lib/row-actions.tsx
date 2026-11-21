// What you can do to a chat or a project, wherever it's shown (the sidebar's
// ⋯ and right-click menus, the chat header's ⋯ menu, the Archived screen).
// Rename is inline where the name is: the caller says how to start it.

import { toast } from 'sonner'
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Copy,
  FolderInput,
  Pencil,
  Pin,
  PinOff,
  SquarePen,
  Trash2
} from 'lucide-react'
import { chooseProject } from './project-chooser'
import type { Project, Session } from '@shared/entities'
import type { MenuAction } from '@/components/ActionMenu'
import { api, errorMessage } from './api'
import { openProject, openSession, reloadLists, useApp } from './store'
import { onPhone } from './platform'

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
  const all: MenuAction[] = [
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
      key: 'move',
      label: 'Move to project…',
      icon: <FolderInput />,
      onSelect: () => moveToProject(s)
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
  // The Trash is the PC's (Phase 6: nothing is deleted from the phone).
  return onPhone() ? all.filter((a) => a.key !== 'trash') : all
}

/** Move a chat into a project (or out of one). */
export function moveToProject(s: Session): void {
  chooseProject({
    title: 'Move to project',
    description: `“${s.title}” uses the project’s instructions, defaults and images from its next message.`,
    allowNone: true,
    current: s.projectId,
    onPick: (projectId) => moveSessionTo(s.id, projectId)
  })
}

/** Move a chat (by id) into a project, or out of one (null). */
export function moveSessionTo(id: string, projectId: string | null): void {
  const name = projectId ? useApp.getState().projects.find((p) => p.id === projectId)?.name : null
  run(api.moveSession(id, projectId), name ? `Moved to “${name}”` : 'Moved out of the project')
}

/** The projects as the sidebar lists them (pinned first, then by order). */
export function sidebarProjects(projects: Project[]): Project[] {
  return projects
    .filter((p) => !p.archived)
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || a.order - b.order)
}

/** Put a project before another in the sidebar (null: last). */
export function placeProject(id: string, before: string | null): void {
  const shown = sidebarProjects(useApp.getState().projects).map((p) => p.id)
  const ids = shown.filter((x) => x !== id)
  const at = before ? ids.indexOf(before) : -1
  ids.splice(at < 0 ? ids.length : at, 0, id)
  if (ids.join() !== shown.join()) run(api.reorderProjects(ids))
}

function moveProjectBy(p: Project, by: -1 | 1): void {
  const shown = sidebarProjects(useApp.getState().projects)
  const i = shown.findIndex((x) => x.id === p.id)
  const j = i + by
  if (i < 0 || j < 0 || j >= shown.length || !!shown[j].pinned !== !!p.pinned) return
  const ids = shown.map((x) => x.id)
  ;[ids[i], ids[j]] = [ids[j], ids[i]]
  run(api.reorderProjects(ids))
}

/** A new project ("New project"), opened at once; resolves to it (null if it failed). */
export function createProject(): Promise<Project | null> {
  return api.createProject('New project').then(
    async (p) => {
      await reloadLists()
      openProject(p.id)
      return p
    },
    (e: unknown) => {
      toast.error('Couldn’t make a project', { description: errorMessage(e) })
      return null
    }
  )
}

/** A new chat in a project (opened at once). */
export function newChatIn(projectId: string): void {
  api.createSession(projectId).then(
    (s) => {
      void reloadLists()
      openSession(s.id)
    },
    (e: unknown) => toast.error('Couldn’t start a chat', { description: errorMessage(e) })
  )
}

/** Move a project to the Trash with its chats (and presets); images aren't touched. */
export function trashProject(p: Project): void {
  api.trashProject(p.id).then(
    (item) => {
      toast.success('Moved to the Trash', {
        description: `${item.label}. Images stay in the gallery. You can restore it from the Trash.`
      })
      void reloadLists()
      const app = useApp.getState()
      const chats = new Set(
        item.entries.filter((e) => e.kind === 'session').map((e) => e.record.id)
      )
      if (
        (app.view === 'project' && app.projectId === p.id) ||
        (app.view === 'session' && app.sessionId && chats.has(app.sessionId))
      )
        app.set({ view: 'home', projectId: null, sessionId: null })
    },
    (e: unknown) => toast.error('Couldn’t move it', { description: errorMessage(e) })
  )
}

/** A project's actions: a new chat in it, rename, pin, order, archive, the Trash. */
export function projectActions(p: Project, rename: () => void): MenuAction[] {
  const shown = sidebarProjects(useApp.getState().projects)
  const i = shown.findIndex((x) => x.id === p.id)
  const same = (j: number): boolean =>
    j >= 0 && j < shown.length && !!shown[j].pinned === !!p.pinned
  return [
    {
      key: 'new-chat',
      label: 'New chat in project',
      icon: <SquarePen />,
      onSelect: () => newChatIn(p.id)
    },
    {
      key: 'open',
      label: 'Project settings',
      icon: <FolderInput />,
      onSelect: () => openProject(p.id)
    },
    {
      key: 'rename',
      label: 'Rename',
      icon: <Pencil />,
      onSelect: rename,
      shortcut: 'F2',
      keepFocus: true,
      separator: true
    },
    {
      key: 'pin',
      label: p.pinned ? 'Unpin' : 'Pin',
      icon: p.pinned ? <PinOff /> : <Pin />,
      onSelect: () => run(api.pinProject(p.id, !p.pinned))
    },
    ...(p.archived
      ? []
      : [
          {
            key: 'up',
            label: 'Move up',
            icon: <ArrowUp />,
            disabled: !same(i - 1),
            onSelect: () => moveProjectBy(p, -1)
          },
          {
            key: 'down',
            label: 'Move down',
            icon: <ArrowDown />,
            disabled: !same(i + 1),
            onSelect: () => moveProjectBy(p, 1)
          }
        ]),
    {
      key: 'archive',
      label: p.archived ? 'Unarchive' : 'Archive',
      icon: p.archived ? <ArchiveRestore /> : <Archive />,
      onSelect: () => archiveProject(p, !p.archived)
    },
    {
      key: 'trash',
      label: 'Move to Trash',
      icon: <Trash2 />,
      separator: true,
      onSelect: () => trashProject(p)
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
