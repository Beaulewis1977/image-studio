// "What was sent" (Phase 14a): the words the panel and Copy details use.

import { isCodeDrawing } from '@shared/chat'
import type { Asset } from '@shared/entities'
import type { SentRead, SentRef, SentSkill } from '@shared/sent'
import { formatBytes } from '@shared/format'
import { formatCost } from './cost'
import { PURPOSE_LABEL } from '@shared/edits'
import { optionValueLabel } from '@shared/options'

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
    // 8K is always "8K (upscaled by Google)" (1.10.0); a clip's 1080p and 4K too (1.10.1).
    rows.push([k, optionValueLabel(k, v)])
  }
  for (const [k, v] of Object.entries(a.options ?? {}))
    if (k === 'extras' && v && typeof v === 'object')
      for (const [ek, ev] of Object.entries(v as Record<string, unknown>)) add(ek, ev)
    else add(k, v)
  return rows
}

/** The prompt that went, and where it came from. */
export function sentPrompt(a: Asset): { text: string | null; from: string } {
  const s = a.sent
  if (s?.promptFrom === 'direct' && s.helper)
    return {
      text: a.prompt ?? null,
      from: `Your exact words (Direct): prompt written by ${s.helper.chatModel.model} (the prompt helper)${s.helper.edited ? ', changed by you' : ''}`
    }
  if (s?.promptFrom === 'direct')
    return { text: a.prompt ?? null, from: 'Your exact words (Direct)' }
  // A code drawing (1.14.0): your words went, and the SVG came back.
  if (s?.promptFrom === 'tool' && isCodeDrawing(a) && a.tool?.name !== 'animate_svg')
    return { text: a.prompt ?? null, from: 'Your words; the chat model drew it as SVG code' }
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

/**
 * What the AI read from your folders and you sent (Phase 12b), in words:
 * "Art › brief.md · 12,345 characters · step 1 · SHA-256 1a2b…". Never its content.
 */
export function readWords(r: SentRead): string {
  const where = [r.folder, ...r.names].join(' › ')
  const what =
    r.tool === 'list'
      ? 'its names'
      : r.tool === 'search'
        ? `a search for “${r.query ?? ''}”`
        : r.what === 'image'
          ? 'an image'
          : 'text'
  const size =
    r.bytes !== undefined
      ? formatBytes(r.bytes)
      : `${(r.chars ?? 0).toLocaleString('en-US')} characters`
  return `${where} · ${what}, ${size} · read in ${stepWord(r.step)} · SHA-256 ${r.sha256.slice(0, 12)}…`
}

/** Plain-text details (Copy details): never keys, never paths. */
export function sentDetails(a: Asset): string {
  const s = a.sent
  const p = sentPrompt(a)
  const uses = sentUses(a)
  const lines = [
    `Image: ${a.name}`,
    `Prompt (${p.from}): ${p.text ?? '—'}`,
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
            : []),
          ...(s.reply.reads?.length
            ? [`Read from your folders: ${s.reply.reads.map(readWords).join('; ')}`]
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
