// Image skills (Phase 14a): the Agent Skills format (a SKILL.md with YAML
// front matter, then Markdown instructions), checked the same way in the
// window (Settings → Skills) and in the main process. Skills are text only
// (CLAUDE.md hard rule 10): nothing here runs, fetches or changes a setting.
//
// Format checked 2026-12-01 against https://agentskills.io/specification:
// `name` 1–64 characters, lowercase letters, digits and hyphens, not starting
// or ending with a hyphen, no "--", the same as its folder; `description`
// 1–1,024 characters; optional `license`, `compatibility` (≤ 500) and
// `metadata` (a map of strings). The app allows ASCII letters and digits only
// in names (no look-alike characters), a body of at most 20,000 characters,
// and nothing but SKILL.md (no other files are read).

export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const SKILL_NAME_MAX = 64
export const SKILL_DESCRIPTION_MAX = 1024
export const SKILL_BODY_MAX = 20_000
/**
 * A whole SKILL.md in UTF-8 bytes (front matter and body): the one limit for
 * saving and for reading (a 20,000-character body in any script fits).
 */
export const SKILL_FILE_MAX = 72 * 1024

/** A SKILL.md's size in UTF-8 bytes (the same count on disk and when saved). */
export function skillFileBytes(text: string): number {
  return new TextEncoder().encode(text).length
}
/** Skills in use (auto-included, then pinned) that go in full; the rest are listed. */
export const SKILLS_IN_FULL = 4
/** load_skill calls per reply (a third gets a short "go ahead" answer). */
export const SKILL_LOADS_PER_REPLY = 2

export interface ParsedSkill {
  name: string
  description: string
  /** metadata.version, when given. */
  version?: string
  metadata: Record<string, string>
  /** The instructions (the Markdown after the front matter). */
  body: string
}

/** A skill as the app lists it. */
export interface SkillInfo {
  name: string
  description: string
  version?: string
  /** The body's first "# " heading (else the name): its card says "Read skill: {title}". */
  title: string
  body: string
  builtin: boolean
  enabled: boolean
  /** SHA-256 of its instructions (the body sent to the chat model; what was sent is recorded by it). */
  sha256: string
}

/** One of your skills whose file couldn't be used (shown in Settings → Skills, never sent). */
export interface SkillProblem {
  name: string
  problem: string
}

export interface SkillsList {
  skills: SkillInfo[]
  problems: SkillProblem[]
}

/** What you type in Settings → Skills (the app writes the SKILL.md). */
export interface SkillInput {
  name: string
  description: string
  version?: string
  body: string
}

/** Why a name can't be a skill's (null when it can). */
export function nameProblem(name: string): string | null {
  if (!name) return 'Give the skill a name.'
  if (name.length > SKILL_NAME_MAX) return `A name has at most ${SKILL_NAME_MAX} characters.`
  if (!SKILL_NAME.test(name))
    return 'A name uses only lowercase letters (a–z), digits and single hyphens between them, e.g. "my-card-style".'
  return null
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/

/** Why the parts of a skill can't be saved (null when they can). */
export function inputProblem(s: SkillInput): string | null {
  const n = nameProblem(s.name)
  if (n) return n
  const d = s.description.trim()
  if (!d) return 'Give the skill a description: what it’s for and when to use it.'
  if (d.length > SKILL_DESCRIPTION_MAX)
    return `A description has at most ${SKILL_DESCRIPTION_MAX.toLocaleString('en-US')} characters.`
  if (/[\r\n]/.test(d)) return 'Write the description on one line.'
  if (s.version !== undefined && (s.version.length > 20 || !/^[\w.-]*$/.test(s.version)))
    return 'A version is short: letters, digits, dots and hyphens (e.g. "1.0").'
  const b = s.body.trim()
  if (!b) return 'Write the skill’s instructions.'
  if (b.length > SKILL_BODY_MAX)
    return `The instructions have at most ${SKILL_BODY_MAX.toLocaleString('en-US')} characters (${b.length.toLocaleString('en-US')} now).`
  if (CONTROL.test(d) || CONTROL.test(b) || CONTROL.test(s.version ?? ''))
    return 'Skills are plain text: remove the control characters.'
  return null
}

/** A one-line YAML value (plain, "double-quoted" with JSON escapes, or 'single-quoted'). */
function scalar(raw: string): string | null {
  const v = raw.trim()
  if (!v) return ''
  if (v.startsWith('"')) {
    try {
      const out = JSON.parse(v) as unknown
      return typeof out === 'string' ? out : null
    } catch {
      return null
    }
  }
  if (v.startsWith("'")) {
    if (!v.endsWith("'") || v.length < 2) return null
    const inner = v.slice(1, -1)
    if (/'(?!')/.test(inner.replace(/''/g, ''))) return null
    return inner.replace(/''/g, "'")
  }
  // Block scalars, flow collections, anchors and tags aren't read (refused, never guessed).
  if (/^[|>[{&*!]/.test(v)) return null
  // A comment after a plain value.
  return v.replace(/\s+#.*$/, '')
}

/**
 * Read a SKILL.md. `folder` is the folder it's in (the name must match).
 * Never throws: a problem comes back in words.
 */
export function parseSkill(
  text: string,
  folder?: string
): { ok: true; skill: ParsedSkill } | { ok: false; problem: string } {
  const bad = (problem: string): { ok: false; problem: string } => ({ ok: false, problem })
  if (skillFileBytes(text) > SKILL_FILE_MAX)
    return bad('The SKILL.md is too large (72 KB at most).')
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (CONTROL.test(src)) return bad('A skill is plain text: the file has control characters.')
  if (!src.startsWith('---\n')) return bad('The SKILL.md must start with front matter (---).')
  const end = src.indexOf('\n---', 3)
  if (end < 0) return bad('The front matter isn’t closed (---).')
  const after = src.slice(end + 4)
  if (after && !after.startsWith('\n')) return bad('The front matter isn’t closed (---).')
  const head = src.slice(4, end).split('\n')
  const top: Record<string, string> = {}
  const metadata: Record<string, string> = {}
  let inMeta = false
  for (const line of head) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    const nested = /^\s+/.test(line)
    const m = /^\s*([A-Za-z][\w-]*):(?:\s+(.*))?$/.exec(line)
    if (!m) return bad(`The front matter has a line the app can’t read: “${line.trim()}”.`)
    const [, key, rest = ''] = m
    if (nested) {
      if (!inMeta) return bad(`The front matter has a line the app can’t read: “${line.trim()}”.`)
      const v = scalar(rest)
      if (v === null) return bad(`metadata.${key} can’t be read: write it on one line.`)
      metadata[key] = v
      continue
    }
    inMeta = key === 'metadata'
    if (inMeta) {
      if (rest.trim()) return bad('metadata is a list of “key: value” lines under it.')
      continue
    }
    const v = scalar(rest)
    if (v === null) return bad(`${key} can’t be read: write it on one line.`)
    if (key in top) return bad(`${key} is given twice.`)
    top[key] = v
  }
  const name = top.name ?? ''
  const description = (top.description ?? '').trim()
  const n = nameProblem(name)
  if (n) return bad(top.name === undefined ? 'The front matter has no name.' : n)
  if (folder !== undefined && folder !== name)
    return bad(`The name (${name}) isn’t the folder’s name (${folder}).`)
  if (!description) return bad('The front matter has no description.')
  if (description.length > SKILL_DESCRIPTION_MAX)
    return bad(
      `The description is over ${SKILL_DESCRIPTION_MAX.toLocaleString('en-US')} characters.`
    )
  if ((top.compatibility ?? '').length > 500) return bad('compatibility is over 500 characters.')
  const body = after.replace(/^\n/, '').trim()
  if (!body) return bad('The skill has no instructions after its front matter.')
  if (body.length > SKILL_BODY_MAX)
    return bad(`The instructions are over ${SKILL_BODY_MAX.toLocaleString('en-US')} characters.`)
  return {
    ok: true,
    skill: {
      name,
      description,
      ...(metadata.version ? { version: metadata.version } : {}),
      metadata,
      body
    }
  }
}

/** The SKILL.md the app writes for one of your skills. */
export function skillFile(s: SkillInput, author?: string): string {
  const meta = [
    ...(s.version ? [`  version: ${JSON.stringify(s.version)}`] : []),
    ...(author ? [`  author: ${JSON.stringify(author)}`] : [])
  ]
  return [
    '---',
    `name: ${s.name}`,
    `description: ${JSON.stringify(s.description.trim())}`,
    ...(meta.length ? ['metadata:', ...meta] : []),
    '---',
    s.body.trim(),
    ''
  ].join('\n')
}

/** The body's first "# " heading, else the name. */
export function skillTitle(name: string, body: string): string {
  const h = /^#\s+(.+)$/m.exec(body)
  return (h?.[1] ?? name).trim().slice(0, 80)
}

/** A name for a copy of `name` that isn't taken: `<name>-mine`, `-mine-2`… */
export function copyName(name: string, taken: (n: string) => boolean): string {
  const base = `${name.slice(0, SKILL_NAME_MAX - 8).replace(/-+$/, '')}-mine`
  if (!taken(base)) return base
  for (let i = 2; i < 100; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`
  return `${base}-${Date.now() % 1000}`
}

// ─── Which skills a request gets ──────────────────────────────────────

/** What the auto-include table looks at (your settings and the message's image attachments). */
export interface AutoInput {
  /** A masked or marked-up edit (the app forces edit_image, so the model can't read a skill first). */
  layered: boolean
  background?: string
  format?: string
  /** A code drawing (1.14.0): the chat model draws, so the image model's settings don't count. */
  draw?: boolean
  /** Images attached to the message (never document files, never a project's references). */
  images: number
}

/**
 * The skill for code drawings (1.14.0): auto-included for them, and never listed
 * in other chats (nothing there can use it, so their instructions stay as they were).
 */
export const CODE_ART = 'code-art'

/** The auto-include table (docs/phase-14-image-upgrade.md): kept in one place, easy to change. */
export const AUTO_SKILLS: { skill: string; rule: string; when: (i: AutoInput) => boolean }[] = [
  { skill: 'precise-edits', rule: 'A masked or marked-up edit', when: (i) => i.layered },
  {
    skill: 'transparent-cutouts',
    rule: 'Background: Transparent',
    when: (i) => i.background === 'transparent'
  },
  { skill: 'animated-gifs', rule: 'Format: GIF', when: (i) => i.format === 'gif' },
  { skill: 'logos-and-icons', rule: 'Format: SVG', when: (i) => i.format === 'svg' },
  { skill: 'multiple-references', rule: 'Two or more images attached', when: (i) => i.images >= 2 },
  { skill: CODE_ART, rule: 'Create: Code drawing', when: (i) => !!i.draw }
]

export interface SkillUse {
  name: string
  how: 'auto' | 'pinned'
  /** Auto-included: the rule that added it. */
  rule?: string
}

export interface SkillPick {
  /** In full in the instructions (auto-included first, then pinned; at most 4). */
  inUse: SkillUse[]
  /** Every other enabled skill, listed for load_skill (pinned ones past the limit included). */
  listed: string[]
  /** Pinned skills past the limit (listed instead). */
  overflow: string[]
  /** Pinned skills that are turned off or gone (ignored). */
  missing: string[]
}

/**
 * Which skills go in full and which are listed. `enabled` is every enabled
 * skill's name, in the order they're listed. Direct mode never calls this
 * (it adds nothing to your words).
 */
export function pickSkills(
  enabled: readonly string[],
  auto: AutoInput,
  pinned: readonly string[] = []
): SkillPick {
  const on = new Set(enabled)
  const inUse: SkillUse[] = []
  const seen = new Set<string>()
  for (const r of AUTO_SKILLS)
    if (on.has(r.skill) && !seen.has(r.skill) && r.when(auto)) {
      seen.add(r.skill)
      inUse.push({ name: r.skill, how: 'auto', rule: r.rule })
    }
  const missing: string[] = []
  const overflow: string[] = []
  for (const p of pinned) {
    if (seen.has(p)) continue
    if (!on.has(p)) {
      if (!missing.includes(p)) missing.push(p)
      continue
    }
    seen.add(p)
    if (inUse.length < SKILLS_IN_FULL) inUse.push({ name: p, how: 'pinned' })
    else overflow.push(p)
  }
  const full = new Set(inUse.map((u) => u.name))
  return {
    inUse: inUse.slice(0, SKILLS_IN_FULL),
    listed: enabled.filter((n) => !full.has(n) && (n !== CODE_ART || !!auto.draw)),
    overflow,
    missing
  }
}
