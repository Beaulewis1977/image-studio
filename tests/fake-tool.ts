// A test-only fake tool that isn't an image tool (Step 0, docs/future-addons.md):
// it proves a non-image tool runs through the chat's tool loop, gets a card,
// asks for approval when its setting says so, goes through the spending gate,
// never runs twice after a restart, and works next to OpenAI's built-in image
// tool. Like Phase 2's fake second provider, it's never in the app. It does no
// network and calls nothing real.

import type { Cost } from '../src/shared/providers/types'
import { appError } from '../src/shared/errors'
import { ProviderError } from '../src/main/providers/types'
import type { AnyTool } from '../src/main/tools/registry'
import type { Approval, ToolRisk } from '../src/main/tools/types'

export interface FakeToolOptions {
  risk?: ToolRisk
  approval?: Approval
  /** Its estimate in USD; null: the price isn't known. Default: free. */
  usd?: number | null
  /** Hold each run until `release()` (to stop the app while it runs). */
  hold?: boolean
  /** What it returns to the chat model (default "Noted: …"). */
  output?: string
  /**
   * Fail when it runs: 'maybe' (it may have been charged), 'no' (the provider
   * said: not charged), or 'stopped' (its own Stop, like a conversion's card).
   */
  fail?: 'maybe' | 'no' | 'stopped'
  /** Report an id for its work (as a plug-in may), before it holds or finishes. */
  reportJob?: boolean
}

export interface FakeTool {
  tool: AnyTool
  /** The text of every run (how many times it really ran). */
  runs: string[]
  /** A run has started (when holding). */
  started: Promise<void>
  release(): void
}

export const FAKE_TOOL = 'fake_note'

export function fakeTool(o: FakeToolOptions = {}): FakeTool {
  const runs: string[] = []
  let release!: () => void
  let started!: () => void
  const held = new Promise<void>((r) => (release = r))
  const begun = new Promise<void>((r) => (started = r))
  const usd = o.usd === undefined ? 0 : o.usd
  const estimate: Cost =
    usd === null
      ? { lines: [], usd: 0, unknown: true, estimated: true }
      : { lines: [], usd, unknown: false, estimated: true }
  const tool: AnyTool = {
    name: FAKE_TOOL,
    description: () => 'Write a short note (test only).',
    parameters: () => ({
      type: 'object',
      properties: { text: { type: 'string', description: 'The note.' } },
      required: ['text'],
      additionalProperties: false
    }),
    source: { kind: 'mcp', addonId: 'fake-addon' },
    risk: o.risk ?? 'change',
    approval: o.approval ?? 'never',
    card: { label: 'Fake note' },
    offered: () => true,
    async check(args) {
      const text = (args as { text?: unknown } | null)?.text
      if (typeof text !== 'string' || !text.trim())
        return { ok: false, status: 'failed', note: 'No text was given.', tell: 'Error: no text.' }
      return { ok: true, args: text.trim(), card: { summary: `Note: ${text.trim()}` } }
    },
    estimate: () => ({ estimate }),
    journal: () => ({ op: 'tool', provider: 'fake-addon', model: FAKE_TOOL }),
    async run(text: string, ctx) {
      runs.push(text)
      if (o.reportJob) await ctx.onJob({ provider: 'fake-addon', op: 'image', id: 'remote-1' })
      started()
      if (o.hold) await held
      if (o.fail === 'no')
        throw new ProviderError(appError('bad_request', 'Refused', 'Not accepted.'), 'no')
      if (o.fail === 'maybe') throw new Error('The connection dropped.')
      if (o.fail === 'stopped')
        throw new ProviderError(appError('cancelled', 'Stopped', 'the note was stopped.'), 'no')
      return { usage: [], finish: async () => ({ output: o.output ?? `Noted: ${text}` }) }
    }
  }
  return { tool, runs, started: begun, release }
}
