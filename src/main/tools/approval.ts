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
  const own = o.tools?.[tool.name]
  if (own) return own
  const addon = tool.source.kind === 'app' ? undefined : o.addons?.[tool.source.addonId]
  return addon ?? tool.approval
}
