// The app's log (%APPDATA%\ImageStudio\logs\main.log). Every line is passed
// through redact() first: API keys and Authorization headers never reach the
// log, even if an error message carries one.

import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { redactKeys } from '@shared/errors'

const MAX_BYTES = 2 * 1024 * 1024

let file: string | undefined
let queue: Promise<void> = Promise.resolve()
/** Known secrets (the saved keys): redacted wherever they appear. */
const secrets = new Set<string>()

export function redact(text: string): string {
  let out = text
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join('[redacted]')
  return hideHome(redactKeys(out))
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Characters a short (8.3) name may hold. */
const SHORT_CHARS = "A-Za-z0-9!#$%&'()@^_`{}~-"
const VALID_SHORT = new RegExp(`^[${SHORT_CHARS}]{1,8}(\\.[${SHORT_CHARS}]{1,3})?$`)

/**
 * The short (8.3) alias Windows may give a folder, as a pattern: `Jane Doe`
 * is also `JANEDO~1` (or `JA1B2C~5` once ~1 to ~4 are taken), and
 * `john.smith` is `JOHN~1.SMI`. Only the first two characters are certain,
 * so it matches any alias starting with them (a little more than needed,
 * never less). None for a name that's already a valid short one.
 */
function shortAlias(p: string): string | null {
  if (VALID_SHORT.test(p) || /^[A-Za-z]:$/.test(p)) return null
  const dot = p.lastIndexOf('.')
  const base = (dot > 0 ? p.slice(0, dot) : p)
    .replace(/[\s.]/g, '')
    .replace(new RegExp(`[^${SHORT_CHARS}]`, 'g'), '_')
  if (!base) return null
  return `${escapeRe(base.slice(0, 2))}[^\\\\/\\s~.]{0,4}~\\d{1,6}(?:\\.[^\\\\/\\s.]{1,3})?`
}

/**
 * Your home folder (it holds your Windows user name) shows as `~` in the
 * log, so a log can be shared in a bug report: with \ or /, in any case,
 * percent-encoded as in a file: URL (`C:/Users/Jane%20Doe`), and as
 * Windows' short alias (`C:\Users\JANEDO~1`, as in CI's `RUNNER~1`). Only
 * the whole folder: `C:\Users\Jane2` stays as it is for a home of
 * `C:\Users\Jane`.
 */
export function hideHome(text: string, home: string = homedir()): string {
  const h = home.replace(/[\\/]+$/, '')
  if (h.length < 4) return text
  // Each folder name as written, encoded (a space is %20, `:` may be %3A),
  // or as its short alias.
  const part = (p: string): string => {
    const forms = [...new Set([p, encodeURI(p), encodeURIComponent(p)])].map(escapeRe)
    const alias = shortAlias(p)
    return `(?:${[...forms, ...(alias ? [alias] : [])].join('|')})`
  }
  const slash = '(?:[\\\\/]|%5c|%2f)'
  const pattern = h.split(/[\\/]/).map(part).join(slash)
  // Not followed by more of a name: a letter, digit, _ or -, a . with more
  // name after it (a full stop ending a sentence is fine), or an encoded
  // character other than a slash.
  const end = '(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_-]|%(?!5c|2f)[0-9a-f]{2})'
  return text.replace(new RegExp(pattern + end, 'giu'), '~')
}

/** A key the app holds: never written to the log, in any form. */
export function registerSecret(value: string): void {
  if (value) secrets.add(value)
}

export function forgetSecret(value: string): void {
  secrets.delete(value)
}

/** Where the log goes (undefined: nowhere, only the console). */
export function setLogDir(dir: string | undefined): void {
  file = dir ? join(dir, 'main.log') : undefined
}

function write(level: string, msg: string): void {
  const line = `${new Date().toISOString()} ${level} ${redact(msg)}\n`
  if (level !== 'debug') {
    const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
    out(line.trimEnd())
  }
  const target = file
  if (!target) return
  queue = queue
    .then(async () => {
      await mkdir(join(target, '..'), { recursive: true })
      const size = await stat(target).then(
        (s) => s.size,
        () => 0
      )
      // One previous log is kept (main.log.1); older ones are replaced.
      if (size > MAX_BYTES) await rename(target, `${target}.1`).catch(() => undefined)
      await appendFile(target, line, 'utf8')
    })
    .catch(() => undefined)
}

function fmt(args: unknown[]): string {
  return args
    .map((a) =>
      a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : JSON.stringify(a)
    )
    .join(' ')
}

export const log = {
  info: (...a: unknown[]): void => write('info', fmt(a)),
  warn: (...a: unknown[]): void => write('warn', fmt(a)),
  error: (...a: unknown[]): void => write('error', fmt(a)),
  debug: (...a: unknown[]): void => write('debug', fmt(a)),
  /** Wait for the lines written so far (for tests and quitting). */
  flush: (): Promise<void> => queue
}
