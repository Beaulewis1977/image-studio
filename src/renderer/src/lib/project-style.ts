// A project's look: its color (as a dot or icon tint) and its icon. Shared by
// the sidebar, the project page and the chat header.

import {
  BookOpen,
  Briefcase,
  Camera,
  Folder,
  Heart,
  Image,
  Palette,
  ShoppingBag,
  Sparkles,
  Star,
  type LucideIcon
} from 'lucide-react'

export const PROJECT_BG: Record<string, string> = {
  violet: 'bg-proj-violet',
  amber: 'bg-proj-amber',
  sky: 'bg-proj-sky',
  rose: 'bg-proj-rose',
  emerald: 'bg-proj-emerald',
  slate: 'bg-proj-slate'
}

export const PROJECT_TEXT: Record<string, string> = {
  violet: 'text-proj-violet',
  amber: 'text-proj-amber',
  sky: 'text-proj-sky',
  rose: 'text-proj-rose',
  emerald: 'text-proj-emerald',
  slate: 'text-proj-slate'
}

export const PROJECT_COLOR_NAMES = Object.keys(PROJECT_BG)

/** The icons a project can have (lucide names). */
export const PROJECT_ICONS: Record<string, LucideIcon> = {
  folder: Folder,
  palette: Palette,
  'book-open': BookOpen,
  'shopping-bag': ShoppingBag,
  camera: Camera,
  image: Image,
  sparkles: Sparkles,
  star: Star,
  heart: Heart,
  briefcase: Briefcase
}
