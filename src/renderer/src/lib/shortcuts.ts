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
    group: 'Mouse',
    items: [
      ['Back button', 'Back'],
      ['Forward button', 'Forward']
    ]
  }
]
