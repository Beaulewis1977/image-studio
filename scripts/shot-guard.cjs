/* global document -- pageText runs in the page */
// What must never show in a screenshot for the docs (scripts/screenshots.mjs):
// this PC's user name and folders, its time zone, real API keys, email
// addresses, a real tailnet's name, and the names on your own private list.
// It reads text (the page's HTML, the text as it's shown and what's in its
// fields), never pixels. Tested in tests/shot-guard.test.ts.

const { readFileSync } = require('node:fs')

/** Your list (git-ignored): one name a line, e.g. private projects; # starts a comment. */
const PRIVATE_LIST = 'scripts/private-names.local.txt'

/** OpenAI's keys (the fake server's are sk-fake-…) and Google's. */
const KEYS = [
  /\bsk-(?!fake-)[A-Za-z0-9_-]{12,}/i,
  /\bAIza[A-Za-z0-9_-]{20,}/i,
  /\bAQ\.[A-Za-z0-9_-]{20,}/
]
const EMAIL = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g
/** Domains kept for examples (RFC 2606). */
const SAMPLE_EMAIL = /(?:^|\.)example\.(?:com|org|net)$/i
const TAILNET = /([A-Za-z0-9-]+)\.ts\.net\b/gi
/** The tailnets in the sample data and the app's own placeholder. */
const SAMPLE_TAILNETS = new Set(['tail1234', 'your-tailnet'])

/** The names in your list's text. One or two letters would match anything: left out. */
function namesIn(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*/, '').trim())
    .filter((l) => l.length >= 3)
}

/** Your list's names, or null when there's no list (the caller warns). */
function privateNames(path) {
  try {
    return namesIn(readFileSync(path, 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

/**
 * What in `text` must not be shown, in words that don't repeat it, or null.
 * `pc`: this PC's { user, paths, zones, names }.
 */
function realData(text, pc) {
  const low = text.toLowerCase()
  const has = (list) => (list ?? []).some((s) => s && low.includes(s.toLowerCase()))
  if (has(pc.paths)) return 'a real path'
  if (has(pc.user ? [pc.user] : [])) return 'the user name'
  if (has(pc.zones)) return 'this PC’s time zone'
  if (KEYS.some((k) => k.test(text))) return 'something like a real API key'
  if ([...text.matchAll(EMAIL)].some((m) => !SAMPLE_EMAIL.test(m[1]))) return 'an email address'
  if ([...text.matchAll(TAILNET)].some((m) => !SAMPLE_TAILNETS.has(m[1].toLowerCase())))
    return 'a real tailnet name'
  if (has(pc.names)) return `a name on your private list (${PRIVATE_LIST})`
  return null
}

/**
 * A page's text to check (runs in the page): its HTML, and the text as it's
 * shown, where a name with &, < or quotes is as you'd write it (the HTML has
 * it escaped). A field's typed value and its placeholder aren't in the shown
 * text, so they're added.
 */
function pageText() {
  const fields = [...document.querySelectorAll('input, textarea')]
  return [
    document.documentElement.outerHTML,
    document.body.innerText,
    ...fields.flatMap((f) => [f.value, f.placeholder])
  ].join('\n')
}

module.exports = { PRIVATE_LIST, pageText, namesIn, privateNames, realData }
