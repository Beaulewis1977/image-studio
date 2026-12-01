// load_skill (Phase 14a): the chat model reads one of the image skills listed
// in its instructions. Read-only and free: it returns an enabled skill's
// instructions from the app's skill store (never a path, a link or any other
// file), never asks, and isn't offered in General mode (Phase 11 offers no
// tools there). Texts from docs/phase-14-image-upgrade.md, word for word.
//
// Custom endpoints get tools without `strict` (compat), so the name is
// checked here, exactly: only a name in the store, enabled, and not in use.

import { SKILL_LOADS_PER_REPLY, SKILL_NAME, SKILL_NAME_MAX } from '@shared/skills'
import type { Cost } from '@shared/providers/types'
import type { SkillStore } from '../skills/store'
import type { AnyTool } from './registry'
import type { ToolPlugin } from './types'

export const LOAD_SKILL = 'load_skill'

const FREE: Cost = { lines: [], usd: 0, unknown: false }

export const LOAD_SKILL_DESCRIPTION =
  "Read one of the image skills listed in your instructions: expert advice for a kind of image (text, cutouts, edits, print…). Call it BEFORE making or editing an image or writing a prompt, never in the same step as the image tool. Returns the skill's instructions. Free; it changes nothing."

interface LoadArgs {
  name: string
}

/** The answer for a skill read with load_skill. */
export function skillAnswer(name: string, version: string | undefined, body: string): string {
  return `Skill "${name}" (version ${version ?? '1.0'}):\n${body}`
}

export function skillTools(store: SkillStore): AnyTool[] {
  const tool: ToolPlugin<LoadArgs> = {
    name: LOAD_SKILL,
    description: () => LOAD_SKILL_DESCRIPTION,
    parameters: () => ({
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'The skill\'s name exactly as listed (e.g. "exact-text").'
        }
      },
      required: ['name'],
      additionalProperties: false
    }),
    source: { kind: 'app' },
    risk: 'read',
    approval: 'never',
    card: { label: 'Read skill', icon: 'book-open' },
    // Only when other skills are listed (never in General mode, never for a
    // chat model without function tools: the registry checks that).
    offered: (turn) => turn.send.mode !== 'general' && !!turn.skills?.listed.length,
    async check(args, ctx) {
      const raw = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
      const name = typeof raw.name === 'string' ? raw.name : ''
      const listed = ctx.turn.skills?.listed ?? []
      const fine = name.length <= SKILL_NAME_MAX && SKILL_NAME.test(name)
      const skill = fine ? store.enabled(name) : undefined
      if (!skill || (!listed.includes(name) && !ctx.turn.skills?.inUse.includes(name))) {
        const tell = `No enabled skill named "${name.slice(0, 80)}". Available: ${listed.join(', ')}.`
        return {
          ok: false,
          status: 'failed',
          note: tell,
          tell,
          card: { summary: name.slice(0, 80) }
        }
      }
      return { ok: true, args: { name }, card: { summary: skill.title } }
    },
    estimate: () => ({ estimate: FREE }),
    journal: (a) => ({ op: 'tool', provider: 'app', model: LOAD_SKILL, prompt: a.name }),
    async run(a, ctx) {
      const output = ((): string => {
        if (ctx.turn.skills?.inUse.includes(a.name))
          return `Skill "${a.name}" is already in your instructions.`
        const reply = ctx.messagesNow().find((m) => m.id === ctx.messageId)
        const read = (reply?.items ?? []).filter(
          (i) =>
            i.type === 'tool' &&
            i.name === LOAD_SKILL &&
            i.status === 'done' &&
            i.key !== ctx.call.id
        ).length
        if (read >= SKILL_LOADS_PER_REPLY)
          return "You've already read two skills in this reply; go ahead with the request."
        const s = store.enabled(a.name)
        if (!s) return `No enabled skill named "${a.name}".`
        return skillAnswer(s.name, s.version, s.body)
      })()
      return { usage: [], finish: async () => ({ output }) }
    }
  }
  return [tool]
}
