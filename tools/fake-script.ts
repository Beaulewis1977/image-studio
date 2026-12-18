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
