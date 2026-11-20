// Moved here unchanged from src/main/tools/types.ts (Phase 4), so records
// shared with the window can name the tool that made them.

/** Where a tool comes from: built into the app, or which add-on brought it. */
export type ToolSource = { kind: 'app' } | { kind: 'mcp' | 'skill' | 'hosted'; addonId: string }
