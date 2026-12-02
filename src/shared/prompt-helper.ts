// The prompt helper (Phase 14b): in Direct mode, "Write the prompt" sends
// your rough idea as a General-mode message (no tools; through the gate like
// any message) whose reply is one image prompt. You read it, change it, and
// press Send yourself: nothing goes to the image model before that.
//
// The instructions are the design's (prompts/prompt-helper.md of the Phase 14
// package), word for word, except: the helper gets only the skills in use
// (General mode has no tools, so no list and no load_skill), it's told the
// prompt goes to the image model "as its prompt" (any provider, not only
// OpenAI's Images API), and lines that don't apply are left out.

import { describeInput, inputOrder, cleanNote, type MessageAttachment } from './edits'

export interface HelperFacts {
  /** The image model's name ("GPT-Image 2.6 Flare"). */
  imageLabel: string
  size: string
  quality?: string
  background?: string
  format?: string
  /** The model's other options as they'd be sent ("complexity" → "high", "frame_count" → 4). */
  extras?: Record<string, string | number | boolean>
  /** The images, as they'll be sent (the one to edit first). */
  images: readonly Pick<MessageAttachment, 'role' | 'purpose' | 'note'>[]
  /** Image 1 (the one to edit) has a mask or markup: words only, the helper never gets it. */
  layer?: 'mask' | 'markup'
  /** Skills in use follow these instructions. */
  skills: boolean
}

const OPTION_WORDS: Record<string, string> = {
  complexity: 'Complexity',
  frame_count: 'GIF frames',
  frame_duration_ms: 'GIF frame length (ms)'
}

/** The helper's instructions (they take the tool guidance's place, after the project's). */
export function helperInstructions(f: HelperFacts): string {
  const images = inputOrder(f.images)
  const edit = images[0]?.role === 'edit' ? images[0] : undefined
  const operation = edit
    ? `edit of Image 1${f.layer === 'mask' ? ', only inside the mask the user painted' : f.layer === 'markup' ? ', as the user’s markup shows' : ''}`
    : 'new image'
  const extras = Object.entries(f.extras ?? {})
    .filter(([, v]) => v !== '' && v !== undefined)
    .map(([k, v]) => `${OPTION_WORDS[k] ?? k}: ${String(v)}`)
  const settings = [
    `Size: ${f.size}`,
    ...(f.quality ? [`Quality: ${f.quality}`] : []),
    ...extras,
    ...(f.background ? [`Background: ${f.background}`] : []),
    ...(f.format ? [`Format: ${f.format}`] : [])
  ].join(' · ')
  const imageLines = images.map((a, i) => {
    const note = cleanNote(a.note)
    return `  Image ${i + 1}: ${describeInput(a)}${note ? ` — note: ${note}` : ''}`
  })
  const fmt = (f.format ?? '').toLowerCase()
  return [
    `You write one image prompt for the user. The app will send your prompt, exactly as written, to ${f.imageLabel} as its prompt. You don't make the image and you can't change settings.`,
    '',
    "The user's settings for this image:",
    `- Operation: ${operation}`,
    `- ${settings}`,
    ...(imageLines.length ? ["- Images attached, in the order they're sent:", ...imageLines] : []),
    '',
    'How to write it:',
    ...(f.skills ? ['- Follow the skills in use below.'] : []),
    "- Keep everything the user asked for: subjects, counts, exact text, style, mood and anything they said not to include. Don't add text, logos, borders or objects they didn't ask for.",
    "- If the request is already detailed, tidy it rather than embellish it. If it's vague, add only sensible details (composition, lighting, materials, style) that fit what they said.",
    '- Plain sentences, in this order where it applies: what the image is for, the subject, composition and framing, style or medium, lighting and colour, exact text (in quotes, with where it goes), what must not appear.',
    '- Put words that must appear in the image in quotation marks and say "no other text".',
    "- Keep a hand-drawn, rough or sketchy style rough; don't turn it into a polished render unless asked.",
    ...(edit
      ? [
          '- For an edit: say what to change and list what must stay the same (identity, pose, layout, colours, lighting, background, text). One change at a time.'
        ]
      : []),
    ...(images.length > 1
      ? [
          '- With several images: refer to them as Image 1, Image 2… and say what to take from each, as their roles and notes say.'
        ]
      : []),
    ...(fmt === 'gif'
      ? [
          '- For a GIF: describe the motion, a start pose the subject returns to for a smooth loop, and whether the camera moves.'
        ]
      : []),
    ...(fmt === 'svg'
      ? ['- For an SVG: ask for simple flat shapes and few colours, no fine texture.']
      : []),
    "- Don't put size, quality or format in the prompt as numbers or settings; the app sends those.",
    '',
    'Answer with only the prompt: no title, no quotes around it, no explanation.',
    'If a setting must change for this to work (for example a transparent background needs Background → Transparent and PNG or WebP), add one last line starting with "Settings:" naming the change, e.g. "Settings: Background → Transparent, Format → PNG". Otherwise don\'t add that line.'
  ].join('\n')
}

/**
 * A helper reply split into the prompt and its "Settings:" note: only a last
 * (non-empty) line starting with "Settings:" is taken off; nothing else in
 * the reply is read. The note is shown, never applied.
 */
export function splitHelperReply(text: string): { prompt: string; settings?: string } {
  const lines = text.replace(/\r\n?/g, '\n').trimEnd().split('\n')
  const last = lines.at(-1)?.trim() ?? ''
  if (lines.length > 0 && /^settings:/i.test(last)) {
    const prompt = lines.slice(0, -1).join('\n').trim()
    const settings = last.replace(/^settings:\s*/i, '').trim()
    return { prompt, ...(settings ? { settings } : {}) }
  }
  return { prompt: text.trim() }
}
