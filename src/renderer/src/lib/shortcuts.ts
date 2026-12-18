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
    group: 'Files',
    items: [
      ['↑+↓', 'Move through a folder (← and → too in the grid)'],
      ['Enter', 'Open the selected folder'],
      ['Backspace', 'Up a folder (or Alt+↑)'],
      ['Esc', 'Clear the search']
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
    group: 'Renaming',
    items: [
      ['F2', 'Rename the chat or project focused in the sidebar'],
      ['F2', 'Rename the image focused in the gallery (the file too)'],
      ['Click the title', 'Rename the chat you’re in'],
      ['Right-click', 'A chat’s, project’s or image’s menu: Rename and more'],
      ['Shift+F10', 'The same menu for what has the focus'],
      ['Enter', 'Save the new name'],
      ['Esc', 'Keep the old name']
    ]
  },
  {
    group: 'Gallery',
    items: [
      [`${MOD}+F`, 'Search images'],
      ['↑+↓', 'Move through the images (← → too)'],
      ['Home+End', 'Start / end of the row (with Ctrl: first / last image)'],
      ['Space', 'Select or unselect'],
      ['Shift+↓', 'Select a range (any arrow)'],
      [`${MOD}+A`, 'Select all'],
      ['Enter', 'Open the image’s details'],
      ['F', 'Favorite'],
      ['F2', 'Rename (the file too)'],
      ['Delete', 'Move to the Trash (Undo in the message)'],
      ['E', 'Export the selection'],
      ['C', 'Compare 2–4 selected images'],
      ['1', 'Rate 1–5 stars (0 clears)'],
      [`${MOD}+=`, 'Bigger thumbnails'],
      [`${MOD}+-`, 'Smaller thumbnails'],
      ['Esc', 'Close, or clear the selection']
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
