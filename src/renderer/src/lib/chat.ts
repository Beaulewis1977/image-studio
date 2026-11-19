// The open chats, as the window knows them: messages from the main process
// (which saves everything), kept up to date by its change events; partial
// previews while images are made (never saved); and which sessions are busy,
// waiting for you, or just finished (the sidebar's dots).

import { create } from 'zustand'
import type { ChatChange, Message, PartialPreview, SessionActivity } from '@shared/chat'
import { api } from './api'

export interface ChatState {
  messages: Message[]
  queuePaused: boolean
  busy: boolean
}

interface Store {
  chats: Record<string, ChatState>
  /** Newest partial preview per reply item (`messageId:key`). */
  partials: Record<string, string>
  activity: Record<string, SessionActivity>
}

export const useChats = create<Store>(() => ({ chats: {}, partials: {}, activity: {} }))

const sortMessages = (list: Message[]): Message[] =>
  [...list].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))

export async function loadChat(sessionId: string): Promise<void> {
  const v = await api.openChat(sessionId)
  useChats.setState((s) => ({
    chats: {
      ...s.chats,
      [sessionId]: { messages: sortMessages(v.messages), queuePaused: v.queuePaused, busy: v.busy }
    }
  }))
  void api.markSeen(sessionId).catch(() => undefined)
}

export function applyChatChange(c: ChatChange): void {
  useChats.setState((s) => {
    const cur = s.chats[c.sessionId]
    if (!cur) return s
    const byId = new Map(cur.messages.map((m) => [m.id, m]))
    for (const m of c.messages) byId.set(m.id, m)
    for (const id of c.removed ?? []) byId.delete(id)
    // Partial previews end when their image is done (or failed).
    let partials = s.partials
    for (const m of c.messages)
      for (const it of m.items ?? [])
        if (it.type === 'image' && it.status !== 'pending') {
          const k = `${m.id}:${it.key}`
          if (k in partials) {
            partials = { ...partials }
            delete partials[k]
          }
        }
    return {
      partials,
      chats: {
        ...s.chats,
        [c.sessionId]: {
          messages: sortMessages([...byId.values()]),
          queuePaused: c.queuePaused ?? cur.queuePaused,
          busy: c.busy ?? cur.busy
        }
      }
    }
  })
}

export function applyPartial(p: PartialPreview): void {
  useChats.setState((s) => ({
    partials: { ...s.partials, [`${p.messageId}:${p.key}`]: p.dataUrl }
  }))
}

export async function loadActivity(): Promise<void> {
  const activity = await api.sessionActivity()
  useChats.setState({ activity })
}

/** The queued and waiting messages, in order. */
export function queueOf(messages: Message[]): Message[] {
  return messages
    .filter((m) => m.role === 'user' && (m.status === 'queued' || m.status === 'waiting'))
    .sort((a, b) => (a.queueOrder ?? 0) - (b.queueOrder ?? 0))
}

/** The conversation as shown (queued messages are under the composer instead). */
export function shownMessages(messages: Message[]): Message[] {
  return messages.filter(
    (m) => !(m.role === 'user' && (m.status === 'queued' || m.status === 'waiting'))
  )
}
