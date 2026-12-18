// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// Fixtures mode keeps its data inside the checkout (`.fixtures-data/`), so
// every path the app shows there would start with the real checkout's path,
// user name included (C:\Users\<you>\…). In fixtures mode, what the main
// process sends to the window shows those paths as the sample PC's instead:
//
//   <root>\appdata  →  C:\Users\alex\AppData\Roaming\ImageStudio
//   <root>\library  →  C:\Users\alex\Pictures\Image Studio
//   <checkout>      →  C:\Users\alex\code\image-studio
//
// Display only: files are still read and written at their real paths. Each
// path is also matched with forward slashes and with JSON's doubled backslashes.

import { join } from 'node:path'

export interface DisplayRule {
  from: string
  to: string
}

export const SAMPLE_HOME = 'C:\\Users\\alex'
export const SAMPLE_DATA_DIR = 'C:\\Users\\alex\\AppData\\Roaming\\ImageStudio'
export const SAMPLE_LIBRARY = 'C:\\Users\\alex\\Pictures\\Image Studio'
export const SAMPLE_CHECKOUT = 'C:\\Users\\alex\\code\\image-studio'

export function fixturesDisplayRules(root: string, appRoot: string, home?: string): DisplayRule[] {
  const rules = [
    { from: join(root, 'appdata'), to: SAMPLE_DATA_DIR },
    { from: join(root, 'library'), to: SAMPLE_LIBRARY },
    // Batch jobs' main folder (Phase 15).
    { from: join(root, 'batch'), to: `${SAMPLE_HOME}\\Documents\\Recipe batches` },
    // File access's sample folders (Phase 12a).
    { from: join(root, 'files', 'Art'), to: `${SAMPLE_HOME}\\Pictures\\Art` },
    { from: join(root, 'files', 'Notes'), to: `${SAMPLE_HOME}\\Documents\\Notes` },
    { from: appRoot, to: SAMPLE_CHECKOUT }
  ]
  if (home) rules.push({ from: home, to: SAMPLE_HOME })
  return rules
}

const back = (s: string): string => s.replace(/\//g, '\\')
const fwd = (s: string): string => s.replace(/\\/g, '/')
const doubled = (s: string): string => back(s).replace(/\\/g, '\\\\')
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function variants(rule: DisplayRule): [string, string][] {
  const from = rule.from.replace(/[\\/]+$/, '')
  const out: [string, string][] = [
    [back(from), back(rule.to)],
    [fwd(from), fwd(rule.to)],
    [doubled(from), doubled(rule.to)]
  ]
  return out.filter(([f]) => f.length > 3)
}

/** Masks the rules' paths in a string. Longer paths first, case-insensitive. */
export function createPathMasker(rules: readonly DisplayRule[]): (s: string) => string {
  const table = new Map<string, string>()
  for (const r of rules)
    for (const [f, t] of variants(r)) if (!table.has(f.toLowerCase())) table.set(f.toLowerCase(), t)
  const keys = [...table.keys()].sort((a, b) => b.length - a.length)
  if (!keys.length) return (s) => s
  // Not followed by more of a file or folder name (…\appdata2 stays).
  const re = new RegExp(`(?:${keys.map(escapeRe).join('|')})(?![A-Za-z0-9_.-])`, 'gi')
  return (s) => s.replace(re, (m) => table.get(m.toLowerCase()) ?? m)
}

function isPlainObject(v: object): boolean {
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** A copy of `value` with every string masked (arrays and plain objects only). */
export function maskDeep<T>(value: T, mask: (s: string) => string): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return mask(v)
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object' && isPlainObject(v)) {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v)) out[k] = walk(x)
      return out
    }
    return v
  }
  return walk(value) as T
}

export function createFixturesDisplay(rules: readonly DisplayRule[]): <T>(value: T) => T {
  const mask = createPathMasker(rules)
  return (value) => maskDeep(value, mask)
}
