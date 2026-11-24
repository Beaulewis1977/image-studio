// Spellcheck stays off in every window, and Chromium has nowhere to download
// its dictionaries from: by default it fetches them from Google's servers,
// which hard rule 3 doesn't allow. The address is a closed port on this PC.

import type { Session } from 'electron'

export const NO_DICTIONARIES_URL = 'http://127.0.0.1:9/'

type SpellcheckSession = Pick<
  Session,
  'setSpellCheckerEnabled' | 'setSpellCheckerDictionaryDownloadURL'
>

export function noSpellcheck(ses: SpellcheckSession): void {
  ses.setSpellCheckerEnabled(false)
  ses.setSpellCheckerDictionaryDownloadURL(NO_DICTIONARIES_URL)
}
