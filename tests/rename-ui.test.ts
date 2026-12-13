// The rename follow-up (before 0.4.0): renaming chats and projects in the
// main process (names cleaned up, blank names refused, kept after a restart),
// and pinning and archiving projects, with the sidebar told each time. (The
// menus, F2 and the ? sheet: tests/rename.browser.test.ts.)

import { afterEach, describe, expect, it } from 'vitest'
import { chatHarness, type ChatHarness } from './chat-harness'
import { until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const project = (id: string) => ({
  id,
  name: 'Brand kit',
  order: 0,
  createdAt: 1,
  updatedAt: 1
})

describe('renaming chats and projects', () => {
  it('a chat: the name is tidied, a blank one refused, and it survives a restart', async () => {
    h = await chatHarness('rename-chat')
    const s = h.chat.createSession(null)
    const renamed = h.chat.renameSession(s.id, '  Fox   mascot\n ideas ')
    expect(renamed.title).toBe('Fox mascot ideas')
    expect(renamed.titleEdited).toBe(true)
    expect(() => h!.chat.renameSession(s.id, '   ')).toThrow(/needs a name/)
    await h.db.flush()
    await h.restart()
    expect(h.db.sessions.get(s.id)?.title).toBe('Fox mascot ideas')
  })

  it('a project: rename, pin and archive (its chats stay in it), and the sidebar hears of each', async () => {
    h = await chatHarness('rename-project')
    h.db.projects.put(project('p1'))
    const s = h.chat.createSession('p1')
    let told = 0
    const off = h.chat.onSessions(() => told++)

    const p = h.chat.renameProject('p1', '  Brand   kit 2026 ')
    expect(p.name).toBe('Brand kit 2026')
    expect(p.updatedAt).toBeGreaterThan(1)
    expect(() => h!.chat.renameProject('p1', ' \t ')).toThrow(/needs a name/)
    expect(h.db.projects.get('p1')?.name).toBe('Brand kit 2026')

    expect(h.chat.setProjectPinned('p1', true).pinned).toBe(true)
    expect(h.chat.setProjectPinned('p1', false).pinned).toBe(false)
    expect(h.chat.setProjectArchived('p1', true).archived).toBe(true)
    expect(h.db.sessions.get(s.id)?.projectId).toBe('p1')
    expect(h.chat.setProjectArchived('p1', false).archived).toBe(false)

    expect(() => h!.chat.renameProject('nope', 'x')).toThrow(/no longer exists/)
    // The sidebar's event is coalesced: wait for it.
    await until(
      'told.toBeGreaterThan(0)',
      () => expect(told).toBeGreaterThan(0),
      (again) => h!.chat.onSessions(again)
    )
    off()

    await h.db.flush()
    await h.restart()
    expect(h.db.projects.get('p1')).toMatchObject({ name: 'Brand kit 2026', archived: false })
  })
})
