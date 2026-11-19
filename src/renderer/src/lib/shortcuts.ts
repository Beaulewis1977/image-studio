import { MOD } from './utils'

/** The keyboard shortcuts sheet (?). Shortcuts for later phases are listed when they work. */
export const SHORTCUTS: { group: string; items: [string, string][] }[] = [
  {
    group: 'General',
    items: [
      [`${MOD}+K`, 'Command palette'],
      [`${MOD}+N`, 'New chat'],
      [`${MOD}+,`, 'Settings (when open: search them)'],
      [`${MOD}+B`, 'Show / hide the sidebar'],
      ['Alt+←', 'Back'],
      ['Alt+→', 'Forward'],
      ['?', 'Keyboard shortcuts']
    ]
  },
  {
    group: 'Settings',
    items: [
      [`${MOD}+F`, 'Search settings'],
      ['Esc', 'Clear the search'],
      ['↑+↓', 'Move through the settings menu'],
      ['Home+End', 'Top / bottom of the page']
    ]
  },
  {
    group: 'Chat',
    items: [
      [`${MOD}+Enter`, 'Send (queued while a reply works)'],
      [`${MOD}+V`, 'Paste an image into the message']
    ]
  },
  {
    group: 'Mask & markup editor',
    items: [
      ['B', 'Brush (or pen)'],
      ['E', 'Eraser'],
      ['R', 'Rectangle'],
      ['O', 'Ellipse'],
      ['[+]', 'Smaller / bigger'],
      ['I', 'Invert the mask'],
      ['P', 'Preview what changes'],
      [`${MOD}+Z`, 'Undo'],
      [`${MOD}+Shift+Z`, 'Redo'],
      ['+', 'Zoom in'],
      ['-', 'Zoom out'],
      ['0', 'Fit'],
      ['Space', 'Hold and drag to pan'],
      ['Enter', 'Add the shape (Alt+Enter erases)']
    ]
  },
  {
    group: 'Mouse',
    items: [
      ['Back button', 'Back'],
      ['Forward button', 'Forward']
    ]
  }
]
