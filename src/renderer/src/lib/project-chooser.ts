// The project chooser's state: "Move to project…" (a chat) and "Add to a
// project's images…" (an image) open it with chooseProject().

import { create } from 'zustand'

export interface Chooser {
  open: boolean
  title: string
  description?: string
  /** Offer "No project" (a chat can leave its project). */
  allowNone: boolean
  /** Shown as the current one (and not picked again). */
  current?: string | null
  onPick: (projectId: string | null) => void
}

export const useChooser = create<Chooser>(() => ({
  open: false,
  title: '',
  allowNone: false,
  onPick: () => undefined
}))

export function chooseProject(o: Omit<Chooser, 'open'>): void {
  useChooser.setState({ ...o, open: true })
}
