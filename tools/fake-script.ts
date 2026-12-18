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
