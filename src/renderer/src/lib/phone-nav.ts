// The phone app's own place (its tab bar and the gallery image open in it).
// Shared parts (an image card, Versions) use showInPhoneGallery on the phone,
// where the PC's gallery state (useApp's view, revealImage) isn't what's shown.

import { create } from 'zustand'
import { useApp } from './store'

export type PhoneTab = 'chats' | 'gallery' | 'settings'

export const usePhoneNav = create<{ tab: PhoneTab; image: string | null }>(() => ({
  tab: 'chats',
  image: null
}))

/** On the phone: leave the chat, go to the Gallery tab and open this image. */
export function showInPhoneGallery(id: string): void {
  useApp.getState().set({ view: 'home', sessionId: null })
  usePhoneNav.setState({ tab: 'gallery', image: id })
}
