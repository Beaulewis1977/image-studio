// Phase 14a: image skills, load_skill, the instructions, file names and
// "What was sent". Everything runs against the fake servers in temp folders:
// no real API, no cost.

import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import {
  AUTO_SKILLS,
  copyName,
  inputProblem,
  parseSkill,
  pickSkills,
  skillFile,
  SKILL_BODY_MAX
} from '../src/shared/skills'
import { cleanFileName, givenName } from '../src/shared/naming'
import { BUILTIN_SKILL_FILES } from '../src/main/skills/builtin'
import { SkillStore } from '../src/main/skills/store'
import { sha256, TextStore } from '../src/main/skills/texts'
import {
  buildInstructions,
  HOW_TO_USE_SKILLS,
  NAME_RULE,
  NO_LIST_LINE,
  READ_FIRST,
  SKILLS_IN_USE_HEAD,
  SKILLS_LIST_HEAD
} from '../src/main/skills/instructions'
import { LOAD_SKILL_DESCRIPTION } from '../src/main/tools/skill-tools'
import { toolGuidance } from '../src/main/tools/image-tools'
import { BACKUP_ITEMS } from '../src/main/services/backup'
import { chatHarness, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'

type Json = Record<string, unknown>

let h: ChatHarness | undefined
const temps: string[] = []
afterEach(async () => {
  await h?.close()
  h = undefined
  for (const d of temps.splice(0)) await removeTemp(d)
})

async function temp(name: string): Promise<string> {
  const d = await makeTemp(name)
  temps.push(d)
  return d
}

function store(dataDir: string, off: string[] = []): SkillStore {
  return new SkillStore({
    dataDir,
    off: () => off,
    setOff: (next) => {
      off.splice(0, off.length, ...next)
    }
  })
}

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const toolCards = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const toolNames = (body: Json): string[] =>
  ((body.tools as Json[] | undefined) ?? []).map((t) =>
    t.type === 'function' ? String(t.name) : String(t.type)
  )
const instructionsOf = (body: Json): string => {
  const first = (body.input as Json[])[0]
  return first?.role === 'developer' ? String(first.content) : String(body.instructions ?? '')
}

async function chatWithSkills(name: string, off: string[] = []): Promise<SkillStore> {
  const dir = await temp(`${name}-skills`)
  const s = store(dir, off)
  await s.load()
  h = await chatHarness(name, {}, { skills: s })
  return s
}

// ─── The format ─────────────────────────────────────────────────────────

describe('SKILL.md', () => {
  it('the 12 built-in skills are valid, each named after its folder', () => {
    expect([...BUILTIN_SKILL_FILES.keys()]).toHaveLength(12)
    for (const [name, text] of BUILTIN_SKILL_FILES) {
      const r = parseSkill(text, name)
      expect(r.ok, name).toBe(true)
      if (r.ok) {
        expect(r.skill.version).toBe('1.0')
        expect(r.skill.body.length).toBeLessThanOrEqual(SKILL_BODY_MAX)
      }
    }
  })

  it('refuses what the standard or the app doesn’t allow, in words', () => {
    const ok = skillFile({ name: 'my-skill', description: 'Does a thing.', body: '# Hi\n\nText' })
    expect(parseSkill(ok, 'my-skill').ok).toBe(true)
    const problem = (t: string, folder?: string): string => {
      const r = parseSkill(t, folder)
      return r.ok ? '' : r.problem
    }
    expect(problem(ok, 'other')).toMatch(/isn’t the folder’s name/)
    expect(problem('# no front matter')).toMatch(/front matter/)
    expect(problem('---\nname: x\n')).toMatch(/isn’t closed/)
    for (const bad of ['My-Skill', '-x', 'x-', 'a--b', 'é-x', 'a'.repeat(65)])
      expect(problem(`---\nname: ${bad}\ndescription: d\n---\nbody`), bad).not.toBe('')
    expect(problem('---\nname: a\n---\nbody')).toMatch(/no description/)
    expect(problem(`---\nname: a\ndescription: ${'d'.repeat(1025)}\n---\nbody`)).toMatch(
      /over 1,024/
    )
    expect(problem('---\nname: a\ndescription: >\n  folded\n---\nbody')).toMatch(/one line/)
    expect(problem('---\nname: a\ndescription: d\n---\n')).toMatch(/no instructions/)
    expect(problem(`---\nname: a\ndescription: d\n---\n${'x'.repeat(SKILL_BODY_MAX + 1)}`)).toMatch(
      /over 20,000/
    )
    expect(problem('---\nname: a\ndescription: d\n---\nbad \u0001 byte')).toMatch(/control/)
  })

  it('reads quoted values and metadata, and writes what it reads', () => {
    const t = skillFile(
      { name: 'q', description: 'Says "hi": twice', version: '2.1', body: 'Body' },
      'You'
    )
    const r = parseSkill(t, 'q')
    expect(r.ok && r.skill).toMatchObject({
      description: 'Says "hi": twice',
      version: '2.1',
      metadata: { author: 'You' }
    })
    expect(inputProblem({ name: 'q', description: 'one\ntwo', body: 'b' })).toMatch(/one line/)
  })

  it('a copy’s name is never taken', () => {
    const taken = new Set(['exact-text-mine'])
    expect(copyName('exact-text', (n) => taken.has(n))).toBe('exact-text-mine-2')
  })
})

// ─── Which skills a request gets ────────────────────────────────────────

describe('the auto-include table and the limit of 4', () => {
  const all = [...BUILTIN_SKILL_FILES.keys()]
  const none = { layered: false, images: 0 }

  it('follows the table, from your settings and the message’s images only', () => {
    expect(AUTO_SKILLS.map((r) => r.skill)).toEqual([
      'precise-edits',
      'transparent-cutouts',
      'animated-gifs',
      'logos-and-icons',
      'multiple-references'
    ])
    const names = (i: Parameters<typeof pickSkills>[1]): string[] =>
      pickSkills(all, i).inUse.map((u) => u.name)
    expect(names(none)).toEqual([])
    expect(names({ ...none, layered: true })).toEqual(['precise-edits'])
    expect(names({ ...none, background: 'transparent' })).toEqual(['transparent-cutouts'])
    expect(names({ ...none, format: 'gif' })).toEqual(['animated-gifs'])
    expect(names({ ...none, format: 'svg' })).toEqual(['logos-and-icons'])
    expect(names({ ...none, images: 1 })).toEqual([])
    expect(names({ ...none, images: 2 })).toEqual(['multiple-references'])
  })

  it('a turned-off skill is never used, listed or auto-included', () => {
    const on = all.filter((n) => n !== 'transparent-cutouts')
    const p = pickSkills(on, { ...none, background: 'transparent' }, ['transparent-cutouts'])
    expect(p.inUse).toEqual([])
    expect(p.listed).not.toContain('transparent-cutouts')
    expect(p.missing).toEqual(['transparent-cutouts'])
  })

  it('auto first, at most 4 in full; extra pinned ones are listed; in use is never listed', () => {
    const p = pickSkills(all, { layered: true, background: 'transparent', images: 2 }, [
      'exact-text',
      'print-and-merch',
      'precise-edits'
    ])
    expect(p.inUse.map((u) => `${u.how}:${u.name}`)).toEqual([
      'auto:precise-edits',
      'auto:transparent-cutouts',
      'auto:multiple-references',
      'pinned:exact-text'
    ])
    expect(p.overflow).toEqual(['print-and-merch'])
    expect(p.listed).toContain('print-and-merch')
    for (const u of p.inUse) expect(p.listed).not.toContain(u.name)
  })
})

// ─── The texts ──────────────────────────────────────────────────────────

describe('the instructions', () => {
  it('in order, with the design’s texts word for word', () => {
    const text = buildInstructions({
      system: 'SYSTEM',
      project: 'Project instructions:\nPROJECT',
      guidance: toolGuidance('native', undefined, true, false, true),
      extra: ['FORCED'],
      inUse: [{ name: 'exact-text', body: 'BODY' }],
      listed: [{ name: 'print-and-merch', description: 'DESC' }],
      canLoad: true
    })
    const at = (s: string): number => text.indexOf(s)
    expect(at('SYSTEM')).toBe(0)
    expect(at('PROJECT')).toBeGreaterThan(at('SYSTEM'))
    expect(at(READ_FIRST.native)).toBeGreaterThan(at('PROJECT'))
    expect(at('FORCED')).toBeGreaterThan(at(READ_FIRST.native))
    expect(at(SKILLS_IN_USE_HEAD)).toBeGreaterThan(at('FORCED'))
    expect(text).toContain('Skill: exact-text\nBODY')
    expect(at(SKILLS_LIST_HEAD)).toBeGreaterThan(at('BODY'))
    expect(text).toContain('- print-and-merch: DESC')
    expect(text.endsWith(HOW_TO_USE_SKILLS)).toBe(true)
    expect(text).not.toContain(NO_LIST_LINE)
    expect(SKILLS_IN_USE_HEAD).toBe(
      "Skills in use for this request. Follow them where they apply; the user's own words and the app's rules come first."
    )
    expect(LOAD_SKILL_DESCRIPTION).toContain('never in the same step as the image tool')
  })

  it('without load_skill: only the skills in use, and the "not available" line', () => {
    const text = buildInstructions({
      system: '',
      project: '',
      guidance: 'G',
      extra: [],
      inUse: [{ name: 'exact-text', body: 'BODY' }],
      listed: [{ name: 'print-and-merch', description: 'DESC' }],
      canLoad: false
    })
    expect(text).toContain(NO_LIST_LINE)
    expect(text).not.toContain(SKILLS_LIST_HEAD)
    expect(text).not.toContain('print-and-merch')
  })

  it('the "read first" sentence only with the native and tools paths, never in General mode', () => {
    expect(toolGuidance('native', undefined, true, false, true)).toContain(READ_FIRST.native)
    expect(toolGuidance('tools', undefined, true, false, true)).toContain(READ_FIRST.tools)
    expect(toolGuidance('tools', undefined, true, false, false)).not.toContain(READ_FIRST.tools)
    expect(toolGuidance('tools', undefined, true)).toContain(NAME_RULE)
    expect(toolGuidance('native', undefined, true)).not.toContain(NAME_RULE)
    expect(toolGuidance('none', undefined, true, true, true)).not.toMatch(/load_skill/)
  })
})

// ─── File names ─────────────────────────────────────────────────────────

describe('file names from the chat model and the Name box', () => {
  it('made safe: no folders, no "..", no extension, not reserved, at most 60 characters', () => {
    expect(cleanFileName('cards/046_grays_monitor.png')).toBe('046_grays_monitor')
    expect(cleanFileName('..\\..\\Windows\\evil')).toBe('evil')
    expect(cleanFileName('..')).toBe('')
    expect(cleanFileName('../')).toBe('')
    expect(cleanFileName('CON')).toBe('_CON')
    expect(cleanFileName('a:b*c?')).toBe('a b c')
    expect(cleanFileName('x'.repeat(80))).toHaveLength(60)
    expect(cleanFileName(42)).toBe('')
    expect(cleanFileName('  ')).toBe('')
  })

  it('the Name box wins; several images are numbered', () => {
    expect(givenName('box', 'model', 1, 1)).toEqual({ value: 'box', from: 'box' })
    expect(givenName('', 'model', 2, 3)).toEqual({ value: 'model_2', from: 'model' })
    expect(givenName(undefined, undefined, 1, 1)).toBeNull()
  })
})

// ─── Your skills on disk ────────────────────────────────────────────────

describe('the skill store', () => {
  it('saves yours atomically; a built-in’s name and bad input are refused, nothing half-saved', async () => {
    const dir = await temp('skills-store')
    const off: string[] = []
    const s = store(dir, off)
    await s.load()
    await expect(
      s.save({ name: 'exact-text', description: 'd', body: 'b' }, 'new')
    ).rejects.toThrow(/built-in/)
    await expect(s.save({ name: 'Bad Name', description: 'd', body: 'b' }, 'new')).rejects.toThrow()
    expect(await readdir(dir).catch(() => [])).toEqual([])
    const saved = await s.save(
      { name: 'my-cards', description: 'Card art.', version: '1.1', body: '# Cards\n\nDo it.' },
      'new'
    )
    expect(saved).toMatchObject({ builtin: false, enabled: true, title: 'Cards', version: '1.1' })
    const text = await readFile(join(dir, 'skills', 'my-cards', 'SKILL.md'), 'utf8')
    expect(parseSkill(text, 'my-cards').ok).toBe(true)
    await expect(s.save({ name: 'my-cards', description: 'd', body: 'b' }, 'new')).rejects.toThrow(
      /already/
    )
    // Read again from disk (a new start).
    const again = store(dir, off)
    await again.load()
    expect(again.get('my-cards')?.body).toBe('# Cards\n\nDo it.')
  })

  it('a broken file is listed with its problem and never used', async () => {
    const dir = await temp('skills-broken')
    await mkdir(join(dir, 'skills', 'broken'), { recursive: true })
    await writeFile(join(dir, 'skills', 'broken', 'SKILL.md'), '---\nname: other\n---\nx')
    await mkdir(join(dir, 'skills', 'exact-text'), { recursive: true })
    await writeFile(
      join(dir, 'skills', 'exact-text', 'SKILL.md'),
      skillFile({ name: 'exact-text', description: 'd', body: 'b' })
    )
    const s = store(dir)
    await s.load()
    expect(
      s
        .list()
        .problems.map((p) => p.name)
        .sort()
    ).toEqual(['broken', 'exact-text'])
    expect(s.get('broken')).toBeUndefined()
    expect(s.get('exact-text')?.builtin).toBe(true)
  })

  it('a link in place of a skill folder is never followed', async () => {
    const dir = await temp('skills-link')
    const outside = await temp('skills-outside')
    await writeFile(
      join(outside, 'SKILL.md'),
      skillFile({ name: 'sneaky', description: 'd', body: 'secret' })
    )
    await mkdir(join(dir, 'skills'), { recursive: true })
    const linked = await symlink(outside, join(dir, 'skills', 'sneaky'), 'junction').then(
      () => true,
      () => false
    )
    if (!linked) return
    const s = store(dir)
    await s.load()
    expect(s.get('sneaky')).toBeUndefined()
  })

  it('duplicate makes yours and turns a built-in off; on/off is saved in Settings', async () => {
    const dir = await temp('skills-dup')
    const off: string[] = []
    const s = store(dir, off)
    await s.load()
    const copy = await s.duplicate('exact-text')
    expect(copy.name).toBe('exact-text-mine')
    expect(off).toEqual(['exact-text'])
    expect(s.enabledNames()).not.toContain('exact-text')
    expect(s.enabledNames()).toContain('exact-text-mine')
    s.setEnabled('exact-text', true)
    expect(off).toEqual([])
  })

  it('Trash: the record keeps the whole text; restore brings it back (a copy if the name is taken)', async () => {
    const dir = await temp('skills-trash')
    const s = store(dir)
    await s.load()
    await s.save({ name: 'gone', description: 'd', body: 'Old text' }, 'new')
    const rec = s.record('gone')
    expect(() => s.record('exact-text')).toThrow(/can’t be deleted/)
    await s.remove('gone')
    expect(s.get('gone')).toBeUndefined()
    expect(await readdir(join(dir, 'skills'))).toEqual([])
    await s.save({ name: 'gone', description: 'd', body: 'New one' }, 'new')
    expect(await s.restore(rec)).toBe('gone-mine')
    expect(s.get('gone-mine')?.body).toBe('Old text')
  })

  it('the text store keeps each text once, and only gives back what matches its SHA', async () => {
    const dir = await temp('texts')
    const t = new TextStore(dir)
    const sha = await t.put('hello')
    expect(sha).toBe(sha256('hello'))
    expect(await t.put('hello')).toBe(sha)
    expect(await readdir(join(dir, 'texts'))).toEqual([`${sha}.txt`])
    expect(await t.get(sha)).toBe('hello')
    expect(await t.get('../settings')).toBeNull()
    await writeFile(join(dir, 'texts', `${sha}.txt`), 'changed')
    expect(await t.get(sha)).toBeNull()
  })

  it('backups hold your skills and the sent texts (never keys)', () => {
    expect(BACKUP_ITEMS).toContain('skills')
    expect(BACKUP_ITEMS).toContain('texts')
    expect(BACKUP_ITEMS).not.toContain('secrets.json')
  })
})

// ─── In a chat (the fake OpenAI server) ─────────────────────────────────

describe('skills in a chat', () => {
  it('built-in image tool: the skill is read in step 1, the image made in step 2; max_tool_calls stays 1', async () => {
    await chatWithSkills('skills-native')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a sticker of a frog skill:transparent-cutouts'))
    const a = reply(await h!.idle(s.id))
    const bodies = posts(h!)
    expect(bodies).toHaveLength(2)
    for (const b of bodies) {
      expect(b.max_tool_calls).toBe(1)
      expect(toolNames(b)).toEqual(expect.arrayContaining(['image_generation', 'load_skill']))
    }
    const ins = instructionsOf(bodies[0])
    expect(ins).toContain(READ_FIRST.native)
    expect(ins).toContain('- transparent-cutouts: ')
    expect(toolCards(a).find((t) => t.name === 'load_skill')).toMatchObject({
      status: 'done',
      summary: 'Transparent cutouts'
    })
    const img = images(a).find((i) => i.status === 'done')!
    const asset = h!.db.assets.get(img.assetId!)!
    expect(asset.sent).toMatchObject({ mode: 'chat', promptFrom: 'native', step: 1 })
    expect(asset.sent?.reply?.loaded).toEqual([
      expect.objectContaining({ name: 'transparent-cutouts', how: 'loaded', step: 0 })
    ])
    // The instructions and the skill's text are kept by their SHA.
    expect(await h!.chat.texts.get(asset.sent!.reply!.instructions)).toBe(ins)
    expect(await h!.chat.texts.get(asset.sent!.reply!.loaded![0].sha256)).toMatch(
      /^# Transparent cutouts/
    )
  })

  it('built-in image tool, read in the same step: recorded as the image’s own step', async () => {
    await chatWithSkills('skills-native-same')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Make a frog samestep skill:exact-text'))
    const a = reply(await h!.idle(s.id))
    const asset = h!.db.assets.get(images(a)[0].assetId!)!
    expect(asset.sent?.step).toBe(0)
    expect(asset.sent?.reply?.loaded?.[0]).toMatchObject({ name: 'exact-text', step: 0 })
  })

  it('the app’s image tools: an image call in the same step as load_skill is refused (free) and made next step', async () => {
    await chatWithSkills('skills-tools-same')
    const p = h!.chat.createProject('Cards', { defaults: { appImageTools: true } })
    const s = h!.chat.createSession(p.id)
    await h!.chat.send(
      s.id,
      h!.draft('Make a frog samestep skill:exact-text', { appImageTools: true })
    )
    const a = reply(await h!.idle(s.id))
    const bodies = posts(h!)
    expect(toolNames(bodies[0])).not.toContain('image_generation')
    const cards = toolCards(a)
    expect(cards.find((t) => t.name === 'create_image' && t.status === 'refused')?.note).toMatch(
      /next step/
    )
    expect(cards.find((t) => t.name === 'create_image' && t.status === 'done')).toBeTruthy()
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
  })

  it('Direct mode sends exactly your words, with skills pinned and auto-included', async () => {
    await chatWithSkills('skills-direct')
    const s = h!.chat.createSession()
    const text = 'A frog sticker, exact words  with   spaces skill:exact-text'
    await h!.chat.send(
      s.id,
      h!.draft(text, {
        mode: 'direct',
        skills: ['exact-text', 'print-and-merch'],
        image: { ...h!.draft('x').image, background: 'transparent' }
      })
    )
    const a = reply(await h!.idle(s.id))
    const gen = h!.fake.responses.bodies.find((b) => b.path === '/v1/images/generations')!
    expect(gen.body.prompt).toBe(text)
    expect(posts(h!)).toHaveLength(0)
    const asset = h!.db.assets.get(images(a)[0].assetId!)!
    expect(asset.sent).toMatchObject({ mode: 'direct', promptFrom: 'direct' })
    expect(asset.sent?.reply).toBeUndefined()
  })

  it('General mode: the skills in use only, no list and no load_skill', async () => {
    await chatWithSkills('skills-general')
    const s = h!.chat.createSession()
    await h!.chat.send(
      s.id,
      h!.draft('Tell me about posters skill:exact-text', {
        mode: 'general',
        skills: ['exact-text']
      })
    )
    await h!.idle(s.id)
    const b = posts(h!)[0]
    expect(toolNames(b)).toEqual([])
    const ins = instructionsOf(b)
    expect(ins).toContain('Skill: exact-text\n# Exact text')
    expect(ins).toContain(NO_LIST_LINE)
    expect(ins).not.toContain(SKILLS_LIST_HEAD)
  })

  it('a turned-off skill can’t be read; the estimate counts the skills sent', async () => {
    await chatWithSkills('skills-off', ['transparent-cutouts'])
    const s = h!.chat.createSession()
    const without = await h!.chat.estimate(s.id, h!.draft('Make a frog'))
    const withPins = await h!.chat.estimate(
      s.id,
      h!.draft('Make a frog', { skills: ['exact-text', 'print-and-merch', 'precise-edits'] })
    )
    expect(withPins.cost.usd).toBeGreaterThan(without.cost.usd)
    await h!.chat.send(s.id, h!.draft('Make a sticker of a frog skill:transparent-cutouts'))
    const a = reply(await h!.idle(s.id))
    const card = toolCards(a).find((t) => t.name === 'load_skill')!
    expect(card.status).toBe('failed')
    expect(card.note).toMatch(/No enabled skill named "transparent-cutouts"/)
    expect(instructionsOf(posts(h!)[0])).not.toContain('transparent-cutouts')
  })

  it('file names: the project pattern, the chat model’s name, and the Name box winning; never overwriting', async () => {
    await chatWithSkills('skills-names')
    const p = h!.chat.createProject('Cards', {
      defaults: { appImageTools: true, namePattern: '{title}' }
    })
    const s = h!.chat.createSession(p.id)
    await h!.chat.send(
      s.id,
      h!.draft('Make a frog', { appImageTools: true, fileName: 'frog card' })
    )
    await h!.chat.send(
      s.id,
      h!.draft('Make a frog', { appImageTools: true, fileName: 'frog card' })
    )
    const ms = await h!.idle(s.id)
    const assets = ms
      .filter((m) => m.role === 'assistant')
      .flatMap((m) => images(m))
      .map((i) => h!.db.assets.get(i.assetId!)!)
    expect(assets.map((x) => x.name)).toEqual(['frog card', 'frog card'])
    expect(assets[0].sent?.name).toEqual({ value: 'frog card', from: 'box' })
    const files = await readdir(h!.library)
    expect(files.filter((f) => f.startsWith('frog card') && f.endsWith('.png')).sort()).toEqual([
      'frog card (2).png',
      'frog card.png'
    ])
    // The chat model's name (made safe) when the Name box is empty.
    await h!.chat.send(
      s.id,
      h!.draft('Make a toad name:../cards/toad_art.png', { appImageTools: true })
    )
    const after = await h!.idle(s.id)
    const toad = h!.db.assets.get(images(reply(after))[0].assetId!)!
    expect(toad.name).toBe('toad_art')
    expect(toad.sent?.name).toEqual({ value: 'toad_art', from: 'model' })
    expect(await readdir(h!.library)).toContain('toad_art.png')
    // The prompt is never changed by a name.
    const fnCall = ms.find((m) => m.role === 'user')!
    expect(fnCall.text).toBe('Make a frog')
  })
})

describe('deleting your skill', () => {
  it('goes to the Trash (its whole text kept) and comes back on restore', async () => {
    const { Database } = await import('../src/main/services/db')
    const { TrashService } = await import('../src/main/services/trash')
    const dir = await temp('skills-trash-service')
    const data = join(dir, 'data')
    const library = join(dir, 'library')
    await mkdir(library, { recursive: true })
    const db = new Database(data, [data, library])
    await db.load()
    const s = store(data)
    await s.load()
    await s.save({ name: 'card-style', description: 'Cards.', body: '# Cards\n\nKeep it.' }, 'new')
    const trash = new TrashService({
      path: join(data, 'trash.json'),
      roots: () => [data, library],
      db,
      libraryDir: () => library,
      skills: {
        record: (n) => s.record(n),
        remove: (n) => s.remove(n),
        restore: (r) => s.restore(r)
      }
    })
    await trash.load()
    await expect(trash.trash('skill', 'exact-text')).rejects.toThrow(/can’t be deleted/)
    const item = await trash.trash('skill', 'card-style')
    expect(item.label).toBe('Skill “card-style”')
    expect(s.get('card-style')).toBeUndefined()
    expect(trash.list()[0].entries[0]).toMatchObject({ kind: 'skill' })
    await trash.restore([item.id])
    expect(s.get('card-style')?.body).toBe('# Cards\n\nKeep it.')
    expect(trash.list()).toEqual([])
  })
})
