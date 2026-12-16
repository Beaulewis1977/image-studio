// "What was sent" (Phase 14a): the words the panel and Copy details use.

import type { Asset } from '@shared/entities'
import type { SentRef, SentSkill } from '@shared/sent'
import { formatCost } from './cost'
import { PURPOSE_LABEL } from '@shared/edits'
import { sizeLabel, upscaleTitle } from '@shared/upscale'

export const NOT_RECORDED = 'Not recorded (made before 1.5.0)'

export const HOW: Record<SentSkill['how'], string> = {
  auto: 'Auto-included',
  pinned: 'Pinned',
  listed: 'Listed',
  loaded: 'Read'
}

/** Steps are counted from 1 for people. */
export const stepWord = (n: number | undefined): string => (n === undefined ? '' : `step ${n + 1}`)

/** The options an image went with, its extras too (image_size…), as name and value. */
export function sentSettings(a: Asset): [string, string][] {
  const rows: [string, string][] = []
  const add = (k: string, v: unknown): void => {
    if (v === undefined || v === null || typeof v === 'object') return
    // 8K is always "8K (upscaled by Google)" (1.10.0).
    rows.push([k, k === 'image_size' ? sizeLabel(String(v)) : String(v)])
  }
  for (const [k, v] of Object.entries(a.options ?? {}))
    if (k === 'extras' && v && typeof v === 'object')
      for (const [ek, ev] of Object.entries(v as Record<string, unknown>)) add(ek, ev)
    else add(k, v)
  return rows
}

/** An Upscale (1.10.0): no prompt went, only the image. */
export const isUpscale = (a: Asset): boolean => a.lineage?.kind === 'upscale'

/** The prompt that went, and where it came from. */
export function sentPrompt(a: Asset): { text: string | null; from: string } {
  const s = a.sent
  if (isUpscale(a)) {
    const extras = (a.options?.extras ?? {}) as Record<string, unknown>
    return { text: null, from: upscaleTitle(extras.image_size) }
  }
  if (s?.promptFrom === 'direct' && s.helper)
    return {
      text: a.prompt ?? null,
      from: `Your exact words (Direct): prompt written by ${s.helper.chatModel.model} (the prompt helper)${s.helper.edited ? ', changed by you' : ''}`
    }
  if (s?.promptFrom === 'direct')
    return { text: a.prompt ?? null, from: 'Your exact words (Direct)' }
  if (s?.promptFrom === 'tool')
    return { text: a.prompt ?? null, from: 'Written by the chat model (the app’s image tool)' }
  if (s?.promptFrom === 'native')
    return {
      text: a.revisedPrompt ?? null,
      from: a.revisedPrompt
        ? 'Written by the chat model (OpenAI’s image tool); the prompt OpenAI returned'
        : 'Written by the chat model (OpenAI’s image tool); OpenAI didn’t return it'
    }
  return { text: a.revisedPrompt ?? a.prompt ?? null, from: NOT_RECORDED }
}

/**
 * The uses and notes (Phase 14b) of the images the request sent, numbered as
 * they went (the "Images sent" order): an image it didn't send has none here.
 */
export function sentUses(a: Asset): SentRef[] {
  const refs = a.sent?.refs ?? []
  return (a.lineage?.inputIds ?? []).flatMap((id, i) => {
    const r = refs.find((x) => x.assetId === id)
    return r ? [{ ...r, n: i + 1 }] : []
  })
}

/** Plain-text details (Copy details): never keys, never paths. */
export function sentDetails(a: Asset): string {
  const s = a.sent
  const p = sentPrompt(a)
  const uses = sentUses(a)
  const lines = [
    `Image: ${a.name}`,
    isUpscale(a) ? p.from : `Prompt (${p.from}): ${p.text ?? '—'}`,
    ...(a.revisedPrompt && p.text !== a.revisedPrompt
      ? [`Revised prompt: ${a.revisedPrompt}`]
      : []),
    ...(a.imageRef ? [`Image model: ${a.imageRef.provider} · ${a.imageRef.model}`] : []),
    ...(a.chatRef ? [`Chat model: ${a.chatRef.provider} · ${a.chatRef.model}`] : []),
    ...(a.options
      ? [
          `Settings as sent: ${sentSettings(a)
            .map(([k, v]) => `${k} ${v}`)
            .join(', ')}`
        ]
      : []),
    ...(s?.preset ? [`Style preset: ${s.preset.name}`] : []),
    ...(s?.notes?.length ? [`Notes: ${s.notes.join(' · ')}`] : []),
    ...(a.lineage?.inputIds.length ? [`Images sent: ${a.lineage.inputIds.length}`] : []),
    ...(uses.length
      ? [
          `Image uses and notes: ${uses
            .map(
              (r) =>
                `Image ${r.n}${r.purpose ? ` (${PURPOSE_LABEL[r.purpose]})` : ''}${r.note ? `: ${r.note}` : ''}`
            )
            .join('; ')}`
        ]
      : []),
    ...(s?.reply
      ? [
          `Skills: ${
            [...s.reply.skills, ...(s.reply.loaded ?? [])]
              .map(
                (k) =>
                  `${k.name} (${HOW[k.how]}${k.rule ? `: ${k.rule}` : ''}${k.step !== undefined ? `, ${stepWord(k.step)}` : ''})`
              )
              .join(', ') || 'none'
          }`,
          ...(s.step !== undefined ? [`Image made in ${stepWord(s.step)}`] : []),
          ...(s.reply.files?.length
            ? [
                `Files: ${s.reply.files.map((f) => `${f.name} (${f.kind}, ${f.bytes} bytes)`).join(', ')}`
              ]
            : [])
        ]
      : []),
    ...(s?.name?.from && s.name.from !== 'fallback'
      ? [`File name: ${s.name.value} (${s.name.from === 'box' ? 'Name box' : 'chat model'})`]
      : []),
    ...(s?.estimate ? [`Estimate held: ${formatCost(s.estimate)}`] : []),
    ...(a.cost ? [`Cost: ${formatCost(a.cost)}`] : []),
    ...(s ? [] : [NOT_RECORDED])
  ]
  return lines.join('\n')
}
