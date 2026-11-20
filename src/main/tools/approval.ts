// When a tool call waits for your OK (docs/future-addons.md, Approvals). This
// is only about approval: the spending gate and the daily cap are checked for
// every call whatever this says (the tool runner does both).

import type { Approval, ApprovalOverrides, ToolPlugin, ToolRisk } from './types'

/** always: every call; changes: all but `read` tools; never: none. */
export function needsOk(approval: Approval, risk: ToolRisk): boolean {
  if (approval === 'always') return true
  if (approval === 'changes') return risk !== 'read'
  return false
}

/** A tool's approval setting: its own override, else its add-on's setting, else the tool's default. */
export function approvalOf(
  tool: Pick<ToolPlugin<never>, 'name' | 'source' | 'approval'>,
  o: ApprovalOverrides = {}
): Approval {
  // Only the settings' own entries (a tool or add-on called "constructor"
  // never picks up a built-in property), and only real approval values.
  const pick = (m: Record<string, Approval> | undefined, k: string): Approval | undefined => {
    const v = m && Object.hasOwn(m, k) ? m[k] : undefined
    return v === 'always' || v === 'changes' || v === 'never' ? v : undefined
  }
  const own = pick(o.tools, tool.name)
  if (own) return own
  const addon = tool.source.kind === 'app' ? undefined : pick(o.addons, tool.source.addonId)
  return addon ?? tool.approval
}
