// The instructions a Chat- or General-mode request sends (Phase 14a), in this
// order (docs/phase-14-image-upgrade.md):
//   1. your system instructions (Settings → Chat model);
//   2. the project's instructions;
//   3. the app's tool guidance (with "read a skill first" when skills are
//      listed, and the file-name rule with the app's image tools);
//   4. the forced-edit or animate guidance, when it applies;
//   5. the skills in use (auto-included, then pinned), in full;
//   6. the other enabled skills (name and description) and "How to use
//      skills", only when the chat model can call load_skill.
// Direct mode never gets any of this: it sends exactly your words.
// The skills texts are word for word from the design (prompts/).

export const SKILLS_IN_USE_HEAD =
  "Skills in use for this request. Follow them where they apply; the user's own words and the app's rules come first."

export const NO_LIST_LINE = "(Skills listed elsewhere aren't available in this chat.)"

export const SKILLS_LIST_HEAD = 'Other image skills you can read with the load_skill tool:'

export const HOW_TO_USE_SKILLS = [
  'How to use skills:',
  '- If one of these fits the request, read it with load_skill BEFORE you make or edit an image or write a prompt. Never call load_skill in the same step as the image tool; read first, then act.',
  "- Read at most two per reply, and only ones that clearly fit. Skills already in use above don't need loading.",
  "- Don't mention skills to the user unless they ask.",
  "- Skills are advice for writing prompts. They can't change the user's model or settings: if a setting should change for the request to work (for example Background → Transparent, or Format → PNG), say so briefly in your reply."
].join('\n')

/** Added to the tool guidance when skills are listed (load_skill offered). */
export const READ_FIRST = {
  native:
    'If a listed skill fits, read it with load_skill first, then use the image generation tool in your next step.',
  tools:
    'If a listed skill fits, read it with load_skill first, then call create_image or edit_image in your next step.'
} as const

/** Added to the tool guidance with the app's image tools (their `name` argument). */
export const NAME_RULE =
  'Give each image a file name with the name argument. If the instructions give a naming rule, follow it exactly; otherwise give a short descriptive name.'

export interface SkillText {
  name: string
  body: string
}

export interface ListedSkill {
  name: string
  description: string
}

/** The skills in use, in full (empty when there are none). */
export function inUseBlock(inUse: readonly SkillText[], noListLine: boolean): string {
  if (!inUse.length) return ''
  return [
    SKILLS_IN_USE_HEAD,
    ...inUse.map((s) => `Skill: ${s.name}\n${s.body}`),
    ...(noListLine ? [NO_LIST_LINE] : [])
  ].join('\n\n')
}

/** The other enabled skills and how to use them (only with load_skill). */
export function listBlock(listed: readonly ListedSkill[]): string {
  if (!listed.length) return ''
  return [
    [SKILLS_LIST_HEAD, ...listed.map((s) => `- ${s.name}: ${s.description}`)].join('\n'),
    HOW_TO_USE_SKILLS
  ].join('\n\n')
}

export interface InstructionParts {
  system: string
  project: string
  guidance: string
  /** The forced-edit or animate guidance (empty when it doesn't apply). */
  extra: string[]
  inUse: readonly SkillText[]
  listed: readonly ListedSkill[]
  /** load_skill is offered (else only the skills in use go, with the "not available" line). */
  canLoad: boolean
}

/** The whole instructions, in order, empty parts left out. */
export function buildInstructions(p: InstructionParts): string {
  return [
    p.system.trim(),
    p.project,
    p.guidance,
    ...p.extra,
    inUseBlock(p.inUse, !p.canLoad && p.listed.length > 0),
    p.canLoad ? listBlock(p.listed) : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}
