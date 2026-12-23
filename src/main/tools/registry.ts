// The tool registry: every tool the chat model can be offered, by name. The
// app's image tools are registered first (their order is the order they're
// offered in); later, add-ons register theirs the same way.

import { log } from '../core/logger'
import type { ToolDef } from '../providers/types'
import { approvalOf } from './approval'
import type { Approval, ApprovalOverrides, ToolPlugin, TurnInfo } from './types'

// A registry holds tools with different argument types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolPlugin<any>

export const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/

/**
 * Why a JSON Schema isn't usable in strict mode, or null when it is: the root
 * is an object (not a union, not another type), and every object lists all
 * its properties as required and allows no others (optional values are
 * nullable instead), all the way down.
 * https://developers.openai.com/api/docs/guides/function-calling (Strict mode)
 * https://developers.openai.com/api/docs/guides/structured-outputs ("Root
 * objects must not be anyOf and must be an object", checked 2026-11-19)
 */
export function strictProblem(schema: unknown, at = 'parameters'): string | null {
  if (!schema || typeof schema !== 'object') return `${at} isn’t a schema`
  const s = schema as Record<string, unknown>
  if (at === 'parameters' && (s.type !== 'object' || 'anyOf' in s))
    return `${at} must be an object schema at its root (type: "object", no anyOf)`
  const types = Array.isArray(s.type) ? s.type : [s.type]
  // A nullable field with a list of values must list null too: strict mode
  // then can't send null, and the model is made to pick a value (it picked
  // the first: convert_media got rotate 90°, crop 1:1 and a flip nobody asked
  // for; real-data re-check of PR #20).
  if (types.includes('null') && Array.isArray(s.enum) && !s.enum.includes(null))
    return `${at} is nullable but its enum has no null`
  if (types.includes('null') && 'const' in s && s.const !== null)
    return `${at} is nullable but its const isn’t null`
  // Every schema inside is checked the same way: unions and shared definitions too.
  if (s.anyOf !== undefined) {
    if (!Array.isArray(s.anyOf)) return `${at}.anyOf must be a list`
    for (const [i, sub] of s.anyOf.entries()) {
      const p = strictProblem(sub, `${at}.anyOf[${i}]`)
      if (p) return p
    }
  }
  for (const key of ['$defs', 'definitions'])
    if (s[key] !== undefined) {
      const defs = s[key]
      if (!defs || typeof defs !== 'object') return `${at}.${key} must be an object`
      for (const [k, sub] of Object.entries(defs as Record<string, unknown>)) {
        const p = strictProblem(sub, `${at}.${key}.${k}`)
        if (p) return p
      }
    }
  // An object needs to say so (properties without type: "object" aren't checked as one).
  if (
    (s.properties !== undefined || s.additionalProperties !== undefined) &&
    !types.includes('object')
  )
    return `${at} has properties but no type: "object"`
  if (types.includes('object')) {
    const props = (s.properties ?? {}) as Record<string, unknown>
    if (s.additionalProperties !== false) return `${at} must set additionalProperties: false`
    const req = Array.isArray(s.required) ? (s.required as unknown[]) : []
    for (const k of Object.keys(props)) {
      if (!req.includes(k)) return `${at}.${k} must be required (make it nullable instead)`
      const p = strictProblem(props[k], `${at}.${k}`)
      if (p) return p
    }
    for (const k of req)
      if (!(String(k) in props)) return `${at} requires ${String(k)}, not defined`
  }
  if (types.includes('array') && s.items !== undefined) return strictProblem(s.items, `${at}[]`)
  return null
}

export class ToolRegistry {
  private readonly byName = new Map<string, AnyTool>()

  constructor(
    tools: AnyTool[] = [],
    private readonly overrides: () => ApprovalOverrides = () => ({})
  ) {
    for (const t of tools) this.register(t)
  }

  /** Add a tool (a bad or taken name is refused). */
  register(t: AnyTool): void {
    if (!TOOL_NAME.test(t.name)) throw new Error(`Tool name “${t.name}” isn’t allowed`)
    if (this.byName.has(t.name)) throw new Error(`There’s already a tool called ${t.name}`)
    this.byName.set(t.name, t)
  }

  get(name: string): AnyTool | undefined {
    return this.byName.get(name)
  }

  all(): AnyTool[] {
    return [...this.byName.values()]
  }

  /**
   * The tools this turn offers: the app's image tools when images are made
   * with them (not with the provider's built-in tool), and every other tool
   * when the chat model can call tools at all. General mode (Phase 11)
   * offers only tools marked for it (none yet). A code drawing (1.14.0)
   * offers only the drawing tools: nothing that makes a paid image or video,
   * reads a file or goes on after the drawing.
   */
  offered(turn: TurnInfo): AnyTool[] {
    if (turn.draw)
      return this.all().filter(
        (t) => !!t.draws && !!turn.chatInfo?.chat?.functionTools && t.offered(turn)
      )
    const general = turn.send.mode === 'general'
    return this.all().filter((t) =>
      t.draws
        ? false
        : general
          ? !!t.general && !!turn.chatInfo?.chat?.functionTools && t.offered(turn)
          : t.imageTool && !t.videoTool
            ? turn.imagePath === 'tools' && t.offered(turn)
            : !!turn.chatInfo?.chat?.functionTools && t.offered(turn)
    )
  }

  /** The offered tools' definitions. One whose schema strict mode can't use is left out (and logged). */
  defs(turn: TurnInfo): ToolDef[] {
    const out: ToolDef[] = []
    for (const t of this.offered(turn)) {
      const parameters = t.parameters(turn)
      const p = strictProblem(parameters)
      if (p) {
        log.warn(`Tool ${t.name} left out: ${p}`)
        continue
      }
      out.push({
        name: t.name,
        description: t.description(turn),
        parameters,
        ...(t.longInput ? { longInput: true } : {})
      })
    }
    return out
  }

  approvalOf(t: AnyTool): Approval {
    return approvalOf(t, this.overrides())
  }
}
