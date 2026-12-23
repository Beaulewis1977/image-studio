// Tests only (Phase 12b): scripted tool calls for the fake servers. A user
// message with lines like
//
//   fcall@0 list_folder {"folder":"Art","path":null}
//   fcall@1 read_file {"folder":"Art","path":"notes.md","from":null}
//
// makes the fake call that tool with those arguments in that step of the
// reply (0: its first request; each later step comes after the tool results),
// when the request offers it. Several lines for one step: several calls in
// it. Never in the app: only the fakes read these lines.

export type Json = Record<string, unknown>

export interface ScriptedCall {
  name: string
  args: Json
}

const LINE = /^fcall@(\d+) ([a-z][a-z0-9_]*) (\{.*\})\s*$/gm

/** The calls scripted for `step` that the request offers. */
export function scriptedCalls(
  prompt: string,
  step: number,
  offered: readonly string[]
): ScriptedCall[] {
  const out: ScriptedCall[] = []
  for (const m of prompt.matchAll(LINE)) {
    if (Number(m[1]) !== step || !offered.includes(m[2])) continue
    try {
      out.push({ name: m[2], args: JSON.parse(m[3]) as Json })
    } catch {
      // A line that isn't JSON: skipped.
    }
  }
  return out
}

/**
 * Tests only (Phase 12b, round 1 of the review): a request holding this text
 * anywhere (say, in a file the AI read) is refused with an error whose
 * message quotes it, as a provider's error might quote what it got.
 */
export const ECHO_ERROR = 'FAKE-ECHO-ERROR'

/** The text around ECHO_ERROR in a request, if it's there (for the fake's error message). */
export function echoed(v: unknown, depth = 0): string | undefined {
  if (typeof v === 'string') {
    const i = v.indexOf(ECHO_ERROR)
    return i < 0 ? undefined : v.slice(Math.max(0, i - 40), i + 200)
  }
  if (!v || typeof v !== 'object' || depth > 16) return undefined
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const t = echoed(x, depth + 1)
    if (t) return t
  }
  return undefined
}

/** The message has scripted calls (the fake then answers only by its script). */
export function isScripted(prompt: string): boolean {
  return /^fcall@\d+ /m.test(prompt)
}

/**
 * The reply's step, from the items after the user's message: the runs of
 * tool results in it (`isResult` says which items are results).
 */
export function stepOf(items: readonly unknown[], isResult: (it: Json) => boolean): number {
  let runs = 0
  let inRun = false
  for (const it of items) {
    const r = isResult((it ?? {}) as Json)
    if (r && !inRun) runs++
    inRun = r
  }
  return runs
}

const BEACH =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><defs><linearGradient id="sky-fill" x2="0" y2="1"><stop offset="0" stop-color="#5bb4e8"/><stop offset="1" stop-color="#ffe3b0"/></linearGradient></defs><rect id="sky" width="800" height="600" fill="url(#sky-fill)"/><g id="sun" transform="translate(600 150)"><circle r="50" fill="#ffd34d"/></g><path id="sea" d="M0 340Q200 320 400 340T800 340V460H0Z" fill="#2b8fb8"/><path id="sand" d="M0 440Q260 410 520 450T800 440V600H0Z" fill="#f3d79b"/><g id="palm" transform="translate(170 460)"><path d="M0 0Q-20-120 25-230" fill="none" stroke="#8a5a33" stroke-width="18" stroke-linecap="round"/><path d="M25-230Q-60-280-120-220Q-50-240 25-230Q60-300 130-260Q70-260 25-230Q90-220 110-150Q60-200 25-230Q0-190-60-140Q-30-210 25-230" fill="#3d9a5b"/></g></svg>'

/** Fixtures mode: what the fakes draw for a code drawing (1.14.0): a beach, then its sun bigger or smaller. */
export function sampleDrawing(request: string, offered: readonly string[]): ScriptedCall[] {
  if (!offered.includes('draw_svg')) return []
  const r = /<circle r=\\*"(\d+)\\*" fill=\\*"#ffd34d/.exec(request)?.[1]
  return offered.includes('edit_svg') && r
    ? [
        {
          name: 'edit_svg',
          args: {
            name: 'Sunny beach',
            edits: [
              {
                find: `<circle r="${r}" fill="#ffd34d"`,
                replace: `<circle r="${Number(r) > 80 ? 40 : Number(r) + 25}" fill="#ffd34d"`
              }
            ]
          }
        }
      ]
    : [{ name: 'draw_svg', args: { name: 'Sunny beach', new_version: false, svg: BEACH } }]
}
