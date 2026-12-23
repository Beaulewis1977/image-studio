// The code drawing tools (1.14.0): the chat model draws pictures and
// animations as SVG code. Offered only when Create is "Code drawing (SVG)",
// and then nothing else is. Free tools: the chat model's own text tokens are
// the cost, counted at their worst case before each request.
//
// What it writes is treated like any SVG from outside: cleaned to the
// allow-list (svg-safe.ts), refused when it's too large or too heavy to draw
// (svg-show.ts), saved cleaned as a new image, and shown only as a picture.

import { DRAW_MAX_SVG_BYTES } from '@shared/chat'
import { cleanFileName } from '@shared/naming'
import type { Cost } from '@shared/providers/types'
import { SVG_LIMITS } from '../media/svg-limits'
import type { SvgVerdict } from '../media/svg-show'
import { checkWritten, writtenName, writtenSummary } from './media-tools'
import type { AnyTool } from './registry'
import type { RunCtx, ToolPlugin, ToolRun } from './types'

export const DRAW_SVG = 'draw_svg'

const FREE: Cost = { lines: [], usd: 0, unknown: false }

export interface DrawToolDeps {
  /** May this cleaned SVG be drawn live? Throws when it couldn't be tried. */
  checkSvg: (svg: string) => Promise<SvgVerdict>
}

/** The chat model's guidance for a code drawing (in the image tools' guidance's place). */
export const DRAW_GUIDANCE = [
  'You draw pictures and animations yourself in this chat, as SVG code; no image model is used. Images in this conversation are named img_1, img_2 … in order.',
  `When the user asks for a picture, an animation or a change to one, say in a short sentence what you’re drawing, then call ${DRAW_SVG}. The reply ends once the drawing is saved, so say everything before the call. Never put SVG code in your text. For anything else, just answer.`,
  `The SVG: an <svg> root with a viewBox; shapes, paths, text, gradients, patterns, masks, clip paths and filters. No scripts, event handlers, links, embedded pictures, outside fonts or HTML (the app removes them). To animate, use CSS @keyframes in a <style> element or SMIL (<animate>, <animateTransform>, <animateMotion>), as a seamless loop unless asked otherwise. At most ${DRAW_MAX_SVG_BYTES / 1024} KB and ${SVG_LIMITS.drawn.toLocaleString('en-US')} shapes, every <use> copy counted.`,
  'Put each part in a <g> with a short id (id="sun"), so it can be changed later.'
].join('\n')

interface Drawing {
  svg: string
  name: string
}

/** Save a drawing as a new image of this reply. */
function save(a: Drawing, ctx: RunCtx): ToolRun {
  return {
    usage: [],
    finish: async () => {
      const r = await ctx.saveResults(
        [
          {
            kind: 'bytes',
            image: { bytes: new TextEncoder().encode(a.svg), mime: 'image/svg+xml' }
          }
        ],
        {
          // The chat model drew it, from your words.
          ref: ctx.turn.send.chatModel,
          prompt: ctx.user?.text.trim().slice(0, 4_000) || a.name,
          ...(cleanFileName(a.name) ? { name: cleanFileName(a.name) } : {})
        }
      )
      return {
        output: r.ids.length ? `Saved “${a.name}” (shown in the chat).` : 'It couldn’t be saved.',
        unsaved: r.failed
      }
    }
  }
}

function drawSvg(d: DrawToolDeps): ToolPlugin<Drawing> {
  return {
    name: DRAW_SVG,
    source: { kind: 'app' },
    risk: 'change',
    // It only ever makes a new image, free; its text was counted before it was asked for.
    approval: 'never',
    card: { label: 'Code drawing', icon: 'sparkles' },
    draws: true,
    longInput: true,
    offered: (turn) => !!turn.draw,
    description: () =>
      'Save a drawing you wrote as SVG code: a still picture, or an animation with CSS or SMIL. Put the whole finished SVG in `svg`.',
    parameters: () => ({
      type: 'object',
      properties: {
        name: { type: 'string', description: 'A short name for the drawing.' },
        svg: { type: 'string', description: 'The complete SVG.' }
      },
      required: ['name', 'svg'],
      additionalProperties: false
    }),
    async check(raw) {
      const a = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      const safe = await checkWritten(d, a.svg, DRAW_MAX_SVG_BYTES)
      if ('problem' in safe)
        return { ok: false, status: 'failed', note: safe.problem, tell: safe.problem }
      const name = writtenName(a.name, 'Drawing')
      return {
        ok: true,
        args: { svg: safe.svg, name },
        card: { summary: writtenSummary(name, safe) }
      }
    },
    estimate: () => ({ estimate: FREE }),
    journal: (a) => ({ op: 'tool', provider: 'app', model: DRAW_SVG, prompt: a.name }),
    run: async (a, ctx) => save(a, ctx)
  }
}

export function drawTools(d: DrawToolDeps): AnyTool[] {
  return [drawSvg(d)]
}
